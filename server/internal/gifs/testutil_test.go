package gifs

import (
	"crypto/x509"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"
)

func testConfig(t *testing.T, server *httptest.Server, mutate func(*Config)) Config {
	t.Helper()
	parsed, err := url.Parse(server.URL)
	if err != nil {
		t.Fatalf("parse test server URL: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(server.Certificate())
	cfg := Config{
		DataDir:              t.TempDir(),
		EnvKey:               testKeyValue,
		Version:              "test",
		CustomerSecret:       []byte("test-customer-secret"),
		BaseURL:              server.URL,
		AllowedHosts:         []string{parsed.Hostname()},
		RootCAs:              pool,
		Logger:               discardLogger(),
		PageTTL:              time.Minute,
		MediaTTL:             time.Minute,
		MediaTableTTL:        time.Hour,
		Timeouts:             Timeouts{Headers: 2 * time.Second, APIBody: 2 * time.Second, MediaBody: 2 * time.Second},
		AllowPrivate:         true,
		AllowNonStandardPort: true,
	}
	if mutate != nil {
		mutate(&cfg)
	}
	return cfg
}

func newTestService(t *testing.T, server *httptest.Server, mutate func(*Config)) *Service {
	t.Helper()
	service, err := New(testConfig(t, server, mutate))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return service
}

func newTestClient(t *testing.T, server *httptest.Server, mutate func(*Config)) *client {
	t.Helper()
	provider, err := newClient(testConfig(t, server, mutate))
	if err != nil {
		t.Fatalf("newClient: %v", err)
	}
	return provider
}

type recorder struct {
	mu      sync.Mutex
	paths   []string
	queries []url.Values
}

func (r *recorder) record(request *http.Request) {
	query := request.URL.Query()
	r.mu.Lock()
	r.paths = append(r.paths, request.URL.Path)
	r.queries = append(r.queries, query)
	r.mu.Unlock()
}

func (r *recorder) count(path string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	total := 0
	for _, recorded := range r.paths {
		if recorded == path {
			total++
		}
	}
	return total
}

func (r *recorder) lastQuery() url.Values {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.queries) == 0 {
		return nil
	}
	return r.queries[len(r.queries)-1]
}

func recordedServer(t *testing.T, record *recorder, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	return httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		record.record(request)
		handler(writer, request)
	}))
}

var (
	gifBytes  = append([]byte("GIF89a"), make([]byte, 32)...)
	webpBytes = append([]byte("RIFF\x00\x00\x00\x00WEBP"), make([]byte, 24)...)
)

func serveJSON(writer http.ResponseWriter) {
	writer.Header().Set("Content-Type", "application/json")
}

func writeBody(t *testing.T, writer io.Writer, body []byte) {
	t.Helper()
	if _, err := writer.Write(body); err != nil {
		t.Errorf("write response: %v", err)
	}
}
