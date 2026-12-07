package main

import (
	"bytes"
	"context"
	"log/slog"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chryzmo/gaming-table/internal/config"
)

func TestHealthURL(t *testing.T) {
	for addr, want := range map[string]string{
		":8080":          "http://127.0.0.1:8080/api/health",
		"0.0.0.0:80":     "http://127.0.0.1:80/api/health",
		"[::]:9000":      "http://127.0.0.1:9000/api/health",
		"127.0.0.1:4173": "http://127.0.0.1:4173/api/health",
		"[::1]:8080":     "http://[::1]:8080/api/health",
	} {
		got, err := healthURL(addr)
		if err != nil || got != want {
			t.Errorf("healthURL(%q) = %q, %v; want %q", addr, got, err, want)
		}
	}
	if _, err := healthURL("no-port"); err == nil {
		t.Error("expected error for address without port")
	}
}

func TestRunCommands(t *testing.T) {
	env := func(string) string { return "" }
	var out, errOut bytes.Buffer
	cio := cliIO{stdin: strings.NewReader(""), stdout: &out, stderr: &errOut}
	if code := run(t.Context(), []string{"version"}, env, cio); code != 0 || strings.TrimSpace(out.String()) != version {
		t.Errorf("version: code %d, out %q", code, out.String())
	}
	if code := run(t.Context(), nil, env, cio); code != 2 {
		t.Errorf("no args: code %d", code)
	}
	if code := run(t.Context(), []string{"bogus"}, env, cio); code != 2 {
		t.Errorf("unknown command: code %d", code)
	}
	bad := func(k string) string {
		if k == "GT_LOG_LEVEL" {
			return "loud"
		}
		return ""
	}
	if code := run(t.Context(), []string{"serve"}, bad, cio); code != 2 {
		t.Errorf("invalid config: code %d", code)
	}
}

// TestServeLifecycle starts the real server on a loopback port, checks the
// healthcheck command against it, and verifies graceful shutdown.
func TestServeLifecycle(t *testing.T) {
	cfg := config.Config{Addr: "127.0.0.1:0", DataDir: filepath.Join(t.TempDir(), "data"), LogFormat: "json"}
	var logs bytes.Buffer
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	ready := make(chan net.Addr, 1)
	done := make(chan error, 1)
	go func() { done <- serve(ctx, cfg, slog.New(slog.NewJSONHandler(&logs, nil)), ready) }()

	var addr net.Addr
	select {
	case addr = <-ready:
	case err := <-done:
		t.Fatalf("serve exited early: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("server did not start")
	}
	if err := healthcheck(t.Context(), addr.String()); err != nil {
		t.Fatalf("healthcheck: %v", err)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("serve returned %v", err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("server did not shut down")
	}
	if err := healthcheck(t.Context(), addr.String()); err == nil {
		t.Error("healthcheck succeeded after shutdown")
	}
}

func TestServeFailsOnUnusableWebDir(t *testing.T) {
	cfg := config.Config{Addr: "127.0.0.1:0", DataDir: t.TempDir(), WebDir: filepath.Join(t.TempDir(), "missing")}
	err := serve(t.Context(), cfg, slog.New(slog.DiscardHandler), nil)
	if err == nil || !strings.Contains(err.Error(), "GT_WEB_DIR") {
		t.Fatalf("expected GT_WEB_DIR error, got %v", err)
	}
}
