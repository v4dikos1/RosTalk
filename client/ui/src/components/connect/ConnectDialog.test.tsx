import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CoreState, ServerProbeView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { ConnectDialog } from "./ConnectDialog";

const { connectMock, probeMock } = vi.hoisted(() => ({
  connectMock: vi.fn(),
  probeMock: vi.fn(),
}));

vi.mock("@/core", () => ({
  coreApi: {
    connect: connectMock,
    probeServer: probeMock,
  },
}));

const fingerprint =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function disconnectedState(profileNickname = ""): CoreState {
  return {
    ...structuredClone(fixtureState),
    connection: "disconnected",
    server: null,
    roles: [],
    channels: [],
    users: [],
    selfUserId: 0,
    nickname: "",
    profile: { nickname: profileNickname },
    permissions: null,
    servers: [],
    activeServerId: null,
    error: null,
  };
}

function probe(overrides: Partial<ServerProbeView> = {}): ServerProbeView {
  return {
    host: "192.168.0.13:7443",
    hostname: "192.168.0.13",
    port: 7443,
    mode: "pinned",
    fingerprint,
    knownName: null,
    knownFingerprint: null,
    certificateChanged: false,
    ...overrides,
  };
}

function renderDialog(profileNickname = "") {
  useCoreStore.setState({
    state: disconnectedState(profileNickname),
    hydrated: true,
    pending: [],
    actionError: null,
  });
  useAppStore.setState({ connectOpen: true, connectLink: null });
  useSettingsStore.setState({
    settings: { ...structuredClone(fixtureSettings), nickname: profileNickname },
    loaded: true,
    error: null,
  });
  return render(<ConnectDialog />);
}

describe("ConnectDialog", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("en");
    connectMock.mockResolvedValue(structuredClone(fixtureState));
  });

  it("switches between the invite-link and the direct-address modes", async () => {
    const user = userEvent.setup();
    renderDialog("alice");

    expect(screen.getByTestId("connect-link")).toBeInTheDocument();
    expect(screen.queryByTestId("connect-host")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("connect-mode-direct"));

    expect(screen.queryByTestId("connect-link")).not.toBeInTheDocument();
    expect(screen.getByTestId("connect-host")).toBeInTheDocument();
    expect(screen.getByTestId("connect-password")).toBeInTheDocument();
    // A saved profile nickname is used without asking again.
    expect(screen.queryByTestId("connect-nickname")).not.toBeInTheDocument();
    expect(screen.getByText("Nickname from the profile: alice")).toBeInTheDocument();
  });

  it("keeps connect disabled while a required field is empty", async () => {
    const user = userEvent.setup();
    renderDialog();

    // No nickname and no link yet.
    expect(screen.getByTestId("connect-submit")).toBeDisabled();

    await user.type(screen.getByTestId("connect-nickname"), "alice");
    expect(screen.getByTestId("connect-submit")).toBeDisabled();

    await user.type(
      screen.getByTestId("connect-link"),
      `rostalk://join?host=10.0.0.1:7443&fp=${fingerprint}`,
    );
    expect(screen.getByTestId("connect-submit")).toBeEnabled();

    // The direct mode additionally needs a confirmed certificate.
    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "192.168.0.13");
    expect(screen.getByTestId("connect-submit")).toBeDisabled();
  });

  it("explains why the direct login is disabled and offers the probe", async () => {
    const user = userEvent.setup();
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    expect(screen.getByTestId("connect-reason")).toHaveTextContent(
      "Enter the server address.",
    );

    await user.type(screen.getByTestId("connect-host"), "192.168.0.13:7443");
    expect(screen.getByTestId("connect-reason")).toHaveTextContent(
      "Check the server certificate first.",
    );
    expect(screen.getByTestId("connect-probe")).toBeInTheDocument();
  });

  it("sends an invite link without probing", async () => {
    const user = userEvent.setup();
    renderDialog("alice");
    const link = `rostalk://join?host=10.0.0.1:7443&fp=${fingerprint}&invite=tok`;

    await user.type(screen.getByTestId("connect-link"), link);
    await user.click(screen.getByTestId("connect-submit"));

    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    expect(connectMock.mock.calls[0]?.[0]).toMatchObject({
      target: { mode: "link", link },
      nickname: "alice",
    });
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("probes on blur, shows the certificate and connects with the confirmed fingerprint", async () => {
    const user = userEvent.setup();
    probeMock.mockResolvedValue(probe());
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "192.168.0.13:7443");
    // Leaving the address field is enough: no hidden extra click.
    await user.click(screen.getByTestId("connect-password"));

    await waitFor(() =>
      expect(screen.getByTestId("connect-fingerprint")).toHaveTextContent(
        fingerprint,
      ),
    );
    expect(probeMock).toHaveBeenCalledWith("192.168.0.13:7443");
    // First contact with an IP host must be confirmed before connecting.
    expect(screen.getByTestId("connect-submit")).toBeDisabled();
    await user.click(screen.getByTestId("connect-trust"));
    await user.type(screen.getByTestId("connect-password"), "server-secret");

    await user.click(screen.getByTestId("connect-submit"));
    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    expect(connectMock.mock.calls[0]?.[0]).toMatchObject({
      target: {
        mode: "direct",
        host: "192.168.0.13:7443",
        fingerprint,
      },
      nickname: "alice",
      password: "server-secret",
      acceptNewCertificate: false,
    });
  });

  it("blocks a changed certificate until the user confirms it", async () => {
    const user = userEvent.setup();
    probeMock.mockResolvedValue(
      probe({
        fingerprint: "11".repeat(32),
        knownFingerprint: "22".repeat(32),
        certificateChanged: true,
        knownName: "RosTalk",
      }),
    );
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "192.168.0.13:7443");
    await user.click(screen.getByTestId("connect-password"));

    await waitFor(() =>
      expect(screen.getByText("The certificate changed")).toBeInTheDocument(),
    );
    // Nothing is sent while the change is unconfirmed.
    expect(screen.getByTestId("connect-submit")).toBeDisabled();

    await user.click(screen.getByTestId("connect-trust"));
    expect(screen.getByTestId("connect-submit")).toBeEnabled();

    await user.click(screen.getByTestId("connect-submit"));
    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    expect(connectMock.mock.calls[0]?.[0]).toMatchObject({
      target: { mode: "direct", fingerprint: "11".repeat(32) },
      acceptNewCertificate: true,
    });
  });

  it("lets a manually typed fingerprint win over the automatic probe", async () => {
    const user = userEvent.setup();
    probeMock.mockResolvedValue(probe());
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "192.168.0.13:7443");
    await user.click(screen.getByTestId("connect-advanced"));
    await user.type(
      screen.getByTestId("connect-fingerprint-input"),
      fingerprint.toUpperCase(),
    );

    expect(screen.getByTestId("connect-submit")).toBeEnabled();
    await user.click(screen.getByTestId("connect-submit"));

    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    expect(connectMock.mock.calls[0]?.[0]).toMatchObject({
      target: {
        mode: "direct",
        host: "192.168.0.13:7443",
        fingerprint: fingerprint.toUpperCase(),
      },
      // A fingerprint typed from the server console is a confirmation.
      acceptNewCertificate: true,
    });
  });

  it("rejects a malformed manual fingerprint", async () => {
    const user = userEvent.setup();
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "192.168.0.13:7443");
    await user.click(screen.getByTestId("connect-advanced"));
    await user.type(screen.getByTestId("connect-fingerprint-input"), "abc");

    expect(
      screen.getAllByText(
        "A fingerprint is 64 hexadecimal characters (SHA-256).",
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId("connect-submit")).toBeDisabled();
  });

  it("shows a fingerprint error instead of connecting", async () => {
    const user = userEvent.setup();
    probeMock.mockRejectedValue({
      code: "invalidFingerprint",
      message: "not a digest",
      retryable: false,
      actionUrl: null,
      serverCode: null,
    });
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "192.168.0.13:7443");
    await user.click(screen.getByTestId("connect-password"));

    await waitFor(() =>
      expect(screen.getByTestId("connect-error")).toHaveTextContent(
        "invalid certificate fingerprint",
      ),
    );
    expect(screen.queryByTestId("connect-certificate")).not.toBeInTheDocument();
    expect(screen.getByTestId("connect-submit")).toBeDisabled();
    expect(connectMock).not.toHaveBeenCalled();
  });

  it("previews the destination and hides the invite code", async () => {
    const user = userEvent.setup();
    renderDialog("alice");
    const token = "secret-invite-token-9f3a";
    await user.type(
      screen.getByTestId("connect-link"),
      `rostalk://join?host=192.168.1.20:7443&fp=${fingerprint}&invite=${token}`,
    );

    const preview = screen.getByTestId("connect-preview");
    expect(preview).toHaveTextContent("192.168.1.20:7443");
    expect(screen.getByTestId("connect-preview-fingerprint")).toHaveTextContent(
      "01234567…89abcdef",
    );
    expect(screen.getByTestId("connect-preview-invite")).toHaveTextContent(
      "Invite code hidden",
    );
    expect(preview).toHaveTextContent(
      "The address and fingerprint are used as written",
    );
    expect(preview).not.toHaveTextContent(token);
    expect(screen.getByTestId("connect-submit")).toBeEnabled();
  });

  it("warns about a loopback destination in the preview without rewriting it", async () => {
    const user = userEvent.setup();
    renderDialog("alice");
    await user.type(
      screen.getByTestId("connect-link"),
      `rostalk://join?host=localhost:7443&fp=${fingerprint}`,
    );

    expect(screen.getByTestId("connect-preview-host")).toHaveTextContent(
      "localhost:7443",
    );
    expect(screen.getByTestId("connect-preview-loopback")).toHaveTextContent(
      "sound and video use the local network address",
    );
    expect(screen.getByTestId("connect-preview")).toHaveTextContent(
      "No invite code in the link",
    );
    expect(screen.getByTestId("connect-preview")).not.toHaveTextContent("saved server");
  });

  it.each([
    "host=other.example",
    `%66p=${"cd".repeat(32)}`,
    "invite=",
    "password&pass%77ord",
  ])("clears the preview and blocks a duplicate field (%s)", (repeat) => {
    renderDialog("alice");
    const input = screen.getByTestId("connect-link");
    const link = `rostalk://join?host=voice.example&fp=${fingerprint}&invite=first`;
    fireEvent.change(input, { target: { value: link } });
    expect(screen.getByTestId("connect-preview")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: `${link}&${repeat}` } });
    expect(screen.queryByTestId("connect-preview")).not.toBeInTheDocument();
    expect(screen.getByTestId("connect-link-error")).toBeInTheDocument();
    expect(screen.getByTestId("connect-submit")).toBeDisabled();
    fireEvent.submit(input.closest("form")!);
    expect(connectMock).not.toHaveBeenCalled();
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed invite link inline before sending it", async () => {
    const user = userEvent.setup();
    renderDialog("alice");
    const input = screen.getByTestId("connect-link");

    for (const [bad, message] of [
      ["https://example.com", "This is not a RosTalk invite link."],
      [`rostalk://join?fp=${fingerprint}`, "The link has no server address."],
      [
        "rostalk://join?host=10.0.0.1:7443&fp=abcd",
        "The link has no valid certificate fingerprint.",
      ],
    ] as const) {
      await user.clear(input);
      await user.type(input, bad);
      expect(screen.queryByTestId("connect-preview")).not.toBeInTheDocument();
      expect(screen.getByTestId("connect-submit")).toBeDisabled();
      expect(screen.getByTestId("connect-link-error")).toHaveTextContent(message);
      fireEvent.submit(input.closest("form")!);
      expect(connectMock).not.toHaveBeenCalled();
    }
    await user.click(screen.getByTestId("connect-submit"));
    expect(connectMock).not.toHaveBeenCalled();
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("ignores a stale probe result after the address changes", async () => {
    const user = userEvent.setup();
    const pending = deferred<ServerProbeView>();
    probeMock.mockReturnValueOnce(pending.promise);
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    const host = screen.getByTestId("connect-host");
    await user.type(host, "10.0.0.1:7443");
    await user.click(screen.getByTestId("connect-password"));
    expect(probeMock).toHaveBeenCalledWith("10.0.0.1:7443");

    await user.clear(host);
    await user.type(host, "10.0.0.2:7443");
    await act(async () => {
      pending.resolve(
        probe({
          host: "10.0.0.1:7443",
          hostname: "10.0.0.1",
          fingerprint: "11".repeat(32),
        }),
      );
      await pending.promise;
    });

    expect(screen.queryByTestId("connect-certificate")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connect-fingerprint")).not.toBeInTheDocument();
    expect(screen.getByTestId("connect-submit")).toBeDisabled();
  });

  it("clears a probe error when the address changes", async () => {
    const user = userEvent.setup();
    probeMock.mockRejectedValueOnce({
      code: "invalidFingerprint",
      message: "not a digest",
      retryable: false,
      actionUrl: null,
      serverCode: null,
    });
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    const host = screen.getByTestId("connect-host");
    await user.type(host, "10.0.0.1:7443");
    await user.click(screen.getByTestId("connect-password"));
    await waitFor(() =>
      expect(screen.getByTestId("connect-error")).toBeInTheDocument(),
    );

    await user.clear(host);
    await user.type(host, "10.0.0.2:7443");
    expect(screen.queryByTestId("connect-error")).not.toBeInTheDocument();
  });

  it("does not let a pending direct probe block or fail a link join", async () => {
    const user = userEvent.setup();
    const pending = deferred<ServerProbeView>();
    probeMock.mockReturnValueOnce(pending.promise);
    renderDialog("alice");

    await user.click(screen.getByTestId("connect-mode-direct"));
    await user.type(screen.getByTestId("connect-host"), "10.0.0.1:7443");
    await user.click(screen.getByTestId("connect-password"));

    await user.click(screen.getByTestId("connect-mode-link"));
    await user.type(
      screen.getByTestId("connect-link"),
      `rostalk://join?host=10.0.0.1:7443&fp=${fingerprint}`,
    );
    expect(screen.getByTestId("connect-submit")).toBeEnabled();

    await act(async () => {
      pending.reject({
        code: "invalidFingerprint",
        message: "not a digest",
        retryable: false,
        actionUrl: null,
        serverCode: null,
      });
      await pending.promise.catch(() => {});
    });
    expect(screen.queryByTestId("connect-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("connect-submit")).toBeEnabled();
  });
});
