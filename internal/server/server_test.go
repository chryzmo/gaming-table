package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chryzmo/gaming-table/internal/httpapi"
)

type fakeDB struct{ err error }

func (f fakeDB) PingContext(context.Context) error { return f.err }

func newTestHandler(t *testing.T, db Pinger, webDir string) (http.Handler, *bytes.Buffer) {
	t.Helper()
	var logs bytes.Buffer
	h, err := New(Options{Logger: slog.New(slog.NewJSONHandler(&logs, nil)), DB: db, WebDir: webDir})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return h, &logs
}

func do(h http.Handler, method, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
	return rec
}

func TestHealth(t *testing.T) {
	t.Run("ok", func(t *testing.T) {
		h, _ := newTestHandler(t, fakeDB{}, "")
		rec := do(h, http.MethodGet, "/api/health")
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d", rec.Code)
		}
		var body HealthResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Status != "ok" {
			t.Fatalf("body = %q (%v)", rec.Body.String(), err)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
			t.Errorf("content-type = %q", ct)
		}
	})
	t.Run("database down", func(t *testing.T) {
		h, logs := newTestHandler(t, fakeDB{err: errors.New("boom")}, "")
		rec := do(h, http.MethodGet, "/api/health")
		if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"unavailable"`) {
			t.Fatalf("got %d %q", rec.Code, rec.Body.String())
		}
		if strings.Contains(rec.Body.String(), "boom") {
			t.Error("internal error detail leaked to client")
		}
		if !strings.Contains(logs.String(), "boom") {
			t.Error("internal error not logged")
		}
	})
}

func TestUnknownAPIRouteIsJSON404(t *testing.T) {
	h, _ := newTestHandler(t, fakeDB{}, writeWebDir(t))
	for _, target := range []string{"/api/nope", "/api/", "/api/health/extra"} {
		rec := do(h, http.MethodGet, target)
		var body httpapi.ErrorResponse
		if rec.Code != http.StatusNotFound || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body.Error.Code != "not_found" {
			t.Errorf("%s: got %d %q", target, rec.Code, rec.Body.String())
		}
	}
}

func TestSecurityHeadersOnEveryResponse(t *testing.T) {
	h, _ := newTestHandler(t, fakeDB{}, writeWebDir(t))
	for _, target := range []string{"/", "/api/health", "/api/missing", "/missing.js"} {
		rec := do(h, http.MethodGet, target)
		for k, want := range map[string]string{
			"X-Content-Type-Options": "nosniff",
			"X-Frame-Options":        "DENY",
			"Referrer-Policy":        "no-referrer",
		} {
			if got := rec.Header().Get(k); got != want {
				t.Errorf("%s: %s = %q, want %q", target, k, got, want)
			}
		}
		if !strings.Contains(rec.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Errorf("%s: missing CSP", target)
		}
	}
}

func TestAccessLogOmitsQueryString(t *testing.T) {
	h, logs := newTestHandler(t, fakeDB{}, "")
	do(h, http.MethodGet, "/api/health?secret=hunter2")
	if !strings.Contains(logs.String(), `"path":"/api/health"`) {
		t.Errorf("request not logged: %s", logs.String())
	}
	if strings.Contains(logs.String(), "hunter2") {
		t.Error("query string leaked into logs")
	}
}

func TestPanicRecovery(t *testing.T) {
	var logs bytes.Buffer
	h := recoverPanics(slog.New(slog.NewJSONHandler(&logs, nil)), http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("kaboom")
	}))
	rec := do(h, http.MethodGet, "/")
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "kaboom") {
		t.Fatalf("got %d %q", rec.Code, rec.Body.String())
	}
	if !strings.Contains(logs.String(), "kaboom") {
		t.Error("panic not logged")
	}
}

func writeWebDir(t *testing.T) string {
	t.Helper()
	// Not t.TempDir: the handler keeps the directory open for its lifetime
	// (os.Root), and Windows refuses to delete an open directory, which
	// t.TempDir reports as a failure. Removal is best effort instead.
	dir, err := os.MkdirTemp("", "gt-web-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	files := map[string]string{
		"index.html":        "<!doctype html><title>app</title>",
		"assets/app-abc.js": "console.log(1)",
		"favicon.svg":       "<svg/>",
	}
	for name, body := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestStaticServing(t *testing.T) {
	dir := writeWebDir(t)
	// A secret next to the web directory must never be reachable.
	if err := os.WriteFile(filepath.Join(filepath.Dir(dir), "secret.txt"), []byte("top secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	h, _ := newTestHandler(t, fakeDB{}, dir)

	cases := []struct {
		target, wantBody, wantCache string
		wantStatus                  int
	}{
		{"/", "<title>app</title>", "no-cache", 200},
		{"/index.html", "<title>app</title>", "no-cache", 200},
		{"/campaigns/123", "<title>app</title>", "no-cache", 200}, // SPA route
		{"/assets", "<title>app</title>", "no-cache", 200},        // directory: no listing
		{"/assets/app-abc.js", "console.log(1)", "public, max-age=31536000, immutable", 200},
		{"/favicon.svg", "<svg/>", "no-cache", 200},
		{"/missing.js", "", "", 404},
		{"/secret.txt", "", "", 404},
		// Unclean paths are redirected by ServeMux to their cleaned form
		// (which then 404s) or rejected; they must never succeed.
		{"/../secret.txt", "", "", -1},
		{"/assets/../../secret.txt", "", "", -1},
		{"/%2e%2e/secret.txt", "", "", -1},
		{"/..%2fsecret.txt", "", "", -1},
	}
	for _, c := range cases {
		rec := do(h, http.MethodGet, c.target)
		if c.wantStatus == -1 {
			if rec.Code == http.StatusOK || strings.Contains(rec.Body.String(), "top secret") {
				t.Errorf("%s: status = %d, body %q", c.target, rec.Code, rec.Body.String())
			}
			continue
		}
		if rec.Code != c.wantStatus {
			t.Errorf("%s: status = %d, want %d", c.target, rec.Code, c.wantStatus)
			continue
		}
		body, _ := io.ReadAll(rec.Body)
		if strings.Contains(string(body), "top secret") {
			t.Fatalf("%s: traversal leaked a file outside the web root", c.target)
		}
		if c.wantBody != "" && !strings.Contains(string(body), c.wantBody) {
			t.Errorf("%s: body = %q", c.target, body)
		}
		if c.wantCache != "" && rec.Header().Get("Cache-Control") != c.wantCache {
			t.Errorf("%s: Cache-Control = %q", c.target, rec.Header().Get("Cache-Control"))
		}
	}

	if rec := do(h, http.MethodPost, "/"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /: status = %d", rec.Code)
	}
	if rec := do(h, http.MethodHead, "/"); rec.Code != http.StatusOK || rec.Body.Len() != 0 {
		t.Errorf("HEAD /: status = %d, body length %d", rec.Code, rec.Body.Len())
	}
}

func TestStaticSymlinkEscapeBlocked(t *testing.T) {
	dir := writeWebDir(t)
	outside := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(outside, []byte("top secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link.txt")); err != nil {
		t.Skipf("symlinks unsupported: %v", err)
	}
	h, _ := newTestHandler(t, fakeDB{}, dir)
	rec := do(h, http.MethodGet, "/link.txt")
	if strings.Contains(rec.Body.String(), "top secret") {
		t.Fatal("symlink escaped the web root")
	}
}

func TestNewRejectsBadWebDir(t *testing.T) {
	logger := slog.New(slog.DiscardHandler)
	for name, dir := range map[string]string{
		"missing":       filepath.Join(t.TempDir(), "nope"),
		"no index.html": t.TempDir(),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := New(Options{Logger: logger, DB: fakeDB{}, WebDir: dir}); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestNoWebDirServesAPIOnly(t *testing.T) {
	h, _ := newTestHandler(t, fakeDB{}, "")
	if rec := do(h, http.MethodGet, "/"); rec.Code != http.StatusNotFound {
		t.Errorf("status = %d", rec.Code)
	}
}

func TestCrossOriginMutationsRejected(t *testing.T) {
	h, _ := newTestHandler(t, fakeDB{}, "")
	for name, hdr := range map[string][2]string{
		"sec-fetch-site": {"Sec-Fetch-Site", "cross-site"},
		"origin":         {"Origin", "https://evil.example"},
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "http://table.example/api/anything", nil)
			req.Header.Set(hdr[0], hdr[1])
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			var body httpapi.ErrorResponse
			if rec.Code != http.StatusForbidden || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body.Error.Code != "cross_origin" {
				t.Fatalf("got %d %q", rec.Code, rec.Body.String())
			}
		})
	}
	// Same-origin requests pass through (here to the JSON 404 catch-all).
	req := httptest.NewRequest(http.MethodPost, "http://table.example/api/anything", nil)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.Header.Set("Origin", "http://table.example")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("same-origin request: got %d", rec.Code)
	}
}

func TestCSPAllowsLiveKitOnlyWhenConfigured(t *testing.T) {
	h, _ := newTestHandler(t, fakeDB{}, "")
	if csp := do(h, http.MethodGet, "/api/health").Header().Get("Content-Security-Policy"); !strings.Contains(csp, "connect-src 'self';") {
		t.Fatalf("without media: %s", csp)
	}
	withMedia, err := New(Options{Logger: slog.New(slog.DiscardHandler), DB: fakeDB{}, MediaURL: "wss://livekit.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	csp := do(withMedia, http.MethodGet, "/api/health").Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "connect-src 'self' wss://livekit.example.com https://livekit.example.com;") ||
		!strings.Contains(csp, "media-src 'self' blob:") {
		t.Fatalf("with media: %s", csp)
	}
}
