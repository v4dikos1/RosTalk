package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestExecuteVersionPrintsBuildIdentity(t *testing.T) {
	var stdout, stderr bytes.Buffer

	if err := execute([]string{"version"}, &stdout, &stderr); err != nil {
		t.Fatalf("execute(version) returned %v, stderr: %s", err, stderr.String())
	}
	if !strings.HasPrefix(stdout.String(), "rostalk-server ") {
		t.Fatalf("unexpected version output %q", stdout.String())
	}
}

func TestExecuteRequiresSubcommand(t *testing.T) {
	var stdout, stderr bytes.Buffer

	err := execute(nil, &stdout, &stderr)
	if err == nil {
		t.Fatal("expected an error for an empty command line")
	}
	if !strings.Contains(stderr.String(), "Usage:") {
		t.Fatalf("usage text was not printed, got %q", stderr.String())
	}
}

func TestExecuteRejectsUnknownSubcommand(t *testing.T) {
	var stdout, stderr bytes.Buffer

	if err := execute([]string{"frobnicate"}, &stdout, &stderr); err == nil {
		t.Fatal("expected an error for an unknown subcommand")
	}
}

func TestParseRunConfigDefaults(t *testing.T) {
	t.Setenv("ROSTALK_DATA", "")
	t.Setenv("ROSTALK_LISTEN", "")
	t.Setenv("ROSTALK_PUBLIC_HOST", "")
	t.Setenv("ROSTALK_DOMAIN", "")
	t.Setenv("ROSTALK_ADVERTISE_IP", "")
	t.Setenv("ROSTALK_LOOPBACK", "")
	t.Setenv("ROSTALK_LOGIN_MODE", "")
	t.Setenv("ROSTALK_SERVER_PASSWORD", "")
	t.Setenv("ROSTALK_GIF_API_KEY", "")
	var stderr bytes.Buffer

	cfg, err := parseRunConfig(nil, &stderr)
	if err != nil {
		t.Fatalf("parseRunConfig(nil) returned %v, stderr: %s", err, stderr.String())
	}
	if cfg.listen != ":7443" {
		t.Errorf("listen = %q, want :7443", cfg.listen)
	}
	if cfg.enableLoopbackCandidate {
		t.Error("enable_loopback_candidate must default to false (ADR 0001)")
	}
	if cfg.loginMode != "" || cfg.serverPassword != "" {
		t.Errorf("login overrides must be off by default: %+v", cfg)
	}
}

func TestParseRunConfigAcceptsPasswordLogin(t *testing.T) {
	var stderr bytes.Buffer

	cfg, err := parseRunConfig([]string{
		"--data=/data",
		"--login-mode=password",
		"--server-password=secret",
	}, &stderr)
	if err != nil {
		t.Fatalf("parseRunConfig returned %v, stderr: %s", err, stderr.String())
	}
	if cfg.loginMode != "password" || cfg.serverPassword != "secret" {
		t.Fatalf("unexpected login config %+v", cfg)
	}
}

func TestParseRunConfigRejectsBadLoginSettings(t *testing.T) {
	cases := map[string][]string{
		"unknown mode":              {"--login-mode", "sometimes"},
		"password without mode":     {"--server-password", "secret"},
		"password with invite mode": {"--login-mode", "invite", "--server-password", "secret"},
	}

	for name, args := range cases {
		t.Run(name, func(t *testing.T) {
			var stderr bytes.Buffer
			if _, err := parseRunConfig(args, &stderr); err == nil {
				t.Fatalf("expected an error for %v", args)
			}
			if strings.Contains(stderr.String(), "secret") {
				t.Fatal("the password must never be echoed in an error")
			}
		})
	}
}

func TestParseRunConfigComposeFlags(t *testing.T) {
	var stderr bytes.Buffer

	cfg, err := parseRunConfig([]string{
		"--data=/data",
		"--advertise-ip=192.168.1.10",
		"--enable-loopback-candidate=false",
	}, &stderr)
	if err != nil {
		t.Fatalf("parseRunConfig returned %v, stderr: %s", err, stderr.String())
	}
	if cfg.dataDir != "/data" || cfg.advertiseIP != "192.168.1.10" {
		t.Fatalf("unexpected config %+v", cfg)
	}
}

func TestParseRunConfigRejectsInvalidInput(t *testing.T) {
	cases := map[string][]string{
		"bad listen address": {"--listen", "7443"},
		"bad advertise ip":   {"--advertise-ip", "localhost"},
		"extra arguments":    {"extra"},
	}

	for name, args := range cases {
		t.Run(name, func(t *testing.T) {
			var stderr bytes.Buffer
			if _, err := parseRunConfig(args, &stderr); err == nil {
				t.Fatalf("expected an error for %v", args)
			}
		})
	}
}

func TestParseRunConfigReadsEnvironment(t *testing.T) {
	t.Setenv("ROSTALK_DATA", "/srv/rostalk")
	t.Setenv("ROSTALK_LISTEN", "127.0.0.1:8443")
	t.Setenv("ROSTALK_PUBLIC_HOST", "rostalk.example.test")
	t.Setenv("ROSTALK_LOOPBACK", "true")

	var stderr bytes.Buffer
	cfg, err := parseRunConfig(nil, &stderr)
	if err != nil {
		t.Fatalf("parseRunConfig: %v", err)
	}
	if cfg.dataDir != "/srv/rostalk" || cfg.listen != "127.0.0.1:8443" {
		t.Fatalf("environment was not applied: %+v", cfg)
	}
	if cfg.publicHost != "rostalk.example.test" || !cfg.enableLoopbackCandidate {
		t.Fatalf("environment was not applied: %+v", cfg)
	}

	// Flags win over the environment.
	cfg, err = parseRunConfig([]string{"--listen=:9000"}, &stderr)
	if err != nil {
		t.Fatalf("parseRunConfig with a flag: %v", err)
	}
	if cfg.listen != ":9000" {
		t.Fatalf("flag did not override the environment: %q", cfg.listen)
	}
}

func TestParseRunConfigRejectsBadEnvironmentBool(t *testing.T) {
	t.Setenv("ROSTALK_LOOPBACK", "sometimes")
	var stderr bytes.Buffer
	if _, err := parseRunConfig(nil, &stderr); err == nil {
		t.Fatal("expected an error for a non-boolean ROSTALK_LOOPBACK")
	}
}

func TestParseRunConfigNATMode(t *testing.T) {
	var stderr bytes.Buffer
	cfg, err := parseRunConfig([]string{"--nat=auto"}, &stderr)
	if err != nil || cfg.natMode != "auto" {
		t.Fatalf("--nat=auto: %+v, %v", cfg, err)
	}
	t.Setenv("ROSTALK_NAT", "pmp")
	cfg, err = parseRunConfig(nil, &stderr)
	if err != nil || cfg.natMode != "pmp" {
		t.Fatalf("ROSTALK_NAT=pmp: %+v, %v", cfg, err)
	}
	if _, err := parseRunConfig([]string{"--nat=carrier-pigeon"}, &stderr); err == nil {
		t.Fatal("an unknown --nat mode was accepted")
	}
}

func TestParseRunConfigGifAPIKey(t *testing.T) {
	const secret = "klipy-secret-0123456789"
	t.Setenv("ROSTALK_GIF_API_KEY", secret)
	var stderr bytes.Buffer

	cfg, err := parseRunConfig(nil, &stderr)
	if err != nil {
		t.Fatalf("parseRunConfig: %v", err)
	}
	if cfg.gifAPIKey != secret {
		t.Fatalf("gifAPIKey = %q, want the environment value", cfg.gifAPIKey)
	}

	// The key has no flag: arguments are visible in ps.
	if _, err := parseRunConfig([]string{"--gif-api-key=" + secret}, &stderr); err == nil {
		t.Fatal("a --gif-api-key flag was accepted")
	}
	if strings.Contains(stderr.String(), secret) {
		t.Fatal("the key was echoed in a flag error")
	}

	// Help and doctor name the variable but never print its value.
	var stdout bytes.Buffer
	if err := execute([]string{"help"}, &stdout, &stderr); err != nil {
		t.Fatalf("help: %v", err)
	}
	if !strings.Contains(stdout.String(), "ROSTALK_GIF_API_KEY") {
		t.Fatal("help does not document ROSTALK_GIF_API_KEY")
	}
	if strings.Contains(stdout.String(), secret) {
		t.Fatal("help printed the key")
	}
	stdout.Reset()
	_ = runDoctor([]string{"--data", t.TempDir(), "--offline"}, &stdout, &stderr)
	if strings.Contains(stdout.String(), secret) || strings.Contains(stderr.String(), secret) {
		t.Fatal("doctor printed the key")
	}
}

func TestCountedUsesSingularForOne(t *testing.T) {
	if got := counted(1, "problem", "problems"); got != "1 problem" {
		t.Fatalf("counted(1) = %q", got)
	}
	if got := counted(0, "problem", "problems"); got != "0 problems" {
		t.Fatalf("counted(0) = %q", got)
	}
	if got := counted(2, "problem", "problems"); got != "2 problems" {
		t.Fatalf("counted(2) = %q", got)
	}
}

func TestDoctorSummaryUsesPluralForms(t *testing.T) {
	var stdout, stderr bytes.Buffer
	// Offline keeps the command deterministic: no STUN, router or public probes.
	_ = runDoctor([]string{"--data", t.TempDir(), "--offline"}, &stdout, &stderr)
	out := stdout.String()
	for _, wrong := range []string{"1 problems", "1 warnings", "1 notes"} {
		if strings.Contains(out, wrong) {
			t.Fatalf("doctor printed %q in:\n%s", wrong, out)
		}
	}
	if !strings.Contains(out, " ok, ") {
		t.Fatalf("doctor summary line is missing in:\n%s", out)
	}
}

func TestParseRunConfigNewYear(t *testing.T) {
	t.Setenv("ROSTALK_NEW_YEAR_DISABLED", "")
	t.Setenv("ROSTALK_NEW_YEAR_TZ", "")
	t.Setenv("ROSTALK_NEW_YEAR_UNLIMITED_PLACEMENTS", "")
	var stderr bytes.Buffer
	cfg, err := parseRunConfig(nil, &stderr)
	if err != nil || cfg.newYearDisabled || cfg.newYearTZ != "" || cfg.newYearUnlimitedPlacements {
		t.Fatalf("defaults: %+v, %v", cfg, err)
	}
	t.Setenv("ROSTALK_NEW_YEAR_DISABLED", "true")
	t.Setenv("ROSTALK_NEW_YEAR_TZ", "Europe/Moscow")
	t.Setenv("ROSTALK_NEW_YEAR_UNLIMITED_PLACEMENTS", "true")
	cfg, err = parseRunConfig(nil, &stderr)
	if err != nil || !cfg.newYearDisabled || cfg.newYearTZ != "Europe/Moscow" || !cfg.newYearUnlimitedPlacements {
		t.Fatalf("environment: %+v, %v", cfg, err)
	}
	cfg, err = parseRunConfig([]string{"--new-year-disabled=false", "--new-year-tz=UTC", "--new-year-unlimited-placements=false"}, &stderr)
	if err != nil || cfg.newYearDisabled || cfg.newYearTZ != "UTC" || cfg.newYearUnlimitedPlacements {
		t.Fatalf("flags: %+v, %v", cfg, err)
	}
	t.Setenv("ROSTALK_NEW_YEAR_DISABLED", "maybe")
	if _, err := parseRunConfig(nil, &stderr); err == nil {
		t.Fatal("a non-boolean ROSTALK_NEW_YEAR_DISABLED was accepted")
	}
	t.Setenv("ROSTALK_NEW_YEAR_DISABLED", "false")
	t.Setenv("ROSTALK_NEW_YEAR_UNLIMITED_PLACEMENTS", "maybe")
	if _, err := parseRunConfig(nil, &stderr); err == nil {
		t.Fatal("a non-boolean ROSTALK_NEW_YEAR_UNLIMITED_PLACEMENTS was accepted")
	}
}
