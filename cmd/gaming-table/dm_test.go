package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/http/cookiejar"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/chryzmo/gaming-table/internal/config"
)

type cliResult struct {
	code           int
	stdout, stderr string
}

func runCLI(t *testing.T, dataDir, stdin string, args ...string) cliResult {
	t.Helper()
	var out, errOut bytes.Buffer
	env := func(k string) string {
		if k == "GT_DATA_DIR" {
			return dataDir
		}
		return ""
	}
	code := run(t.Context(), args, env, cliIO{stdin: strings.NewReader(stdin), stdout: &out, stderr: &errOut})
	return cliResult{code, out.String(), errOut.String()}
}

const cliPassword = "correct horse battery"

func TestDMCommands(t *testing.T) {
	dir := t.TempDir()

	if r := runCLI(t, dir, cliPassword+"\n", "dm", "create", "Alice", "--password-stdin"); r.code != 0 || !strings.Contains(r.stdout, `"alice"`) {
		t.Fatalf("create: %+v", r)
	}
	if r := runCLI(t, dir, cliPassword+"\r\n", "dm", "create", "--password-stdin", "bob"); r.code != 0 {
		t.Fatalf("create (flag first, CRLF): %+v", r)
	}
	if r := runCLI(t, dir, cliPassword+"\n", "dm", "create", "alice", "--password-stdin"); r.code != 1 || !strings.Contains(r.stderr, "already exists") {
		t.Fatalf("duplicate: %+v", r)
	}
	if r := runCLI(t, dir, "short\n", "dm", "create", "carol", "--password-stdin"); r.code != 1 || !strings.Contains(r.stderr, "at least 12") {
		t.Fatalf("short password: %+v", r)
	}
	if r := runCLI(t, dir, "", "dm", "create", "carol"); r.code != 1 || !strings.Contains(r.stderr, "not a terminal") {
		t.Fatalf("no terminal: %+v", r)
	}
	if r := runCLI(t, dir, "", "dm", "disable", "alice"); r.code != 0 {
		t.Fatalf("disable: %+v", r)
	}
	r := runCLI(t, dir, "", "dm", "list")
	if r.code != 0 || !regexpMatch(`alice\s+disabled`, r.stdout) || !regexpMatch(`bob\s+enabled`, r.stdout) {
		t.Fatalf("list: %+v", r)
	}
	if strings.Contains(r.stdout, "argon2") {
		t.Fatal("list prints password hashes")
	}
	if r := runCLI(t, dir, "", "dm", "enable", "ALICE"); r.code != 0 {
		t.Fatalf("enable: %+v", r)
	}
	if r := runCLI(t, dir, "another long password\n", "dm", "reset-password", "alice", "--password-stdin"); r.code != 0 {
		t.Fatalf("reset-password: %+v", r)
	}
	if r := runCLI(t, dir, "", "dm", "disable", "nobody"); r.code != 1 || !strings.Contains(r.stderr, "not found") {
		t.Fatalf("unknown account: %+v", r)
	}
	for _, args := range [][]string{{"dm"}, {"dm", "frobnicate"}, {"dm", "create"}, {"dm", "list", "extra"}, {"dm", "disable", "--force"}} {
		if r := runCLI(t, dir, "", args...); r.code != 2 {
			t.Errorf("%v: code %d", args, r.code)
		}
	}
	if r := runCLI(t, dir, "", "dm", "help"); r.code != 0 || !strings.Contains(r.stdout, "reset-password") {
		t.Errorf("help: %+v", r)
	}
}

func regexpMatch(pattern, s string) bool {
	return regexp.MustCompile(pattern).MatchString(s)
}

// TestCLIAccountSignsInToRunningServer exercises the whole path: an account
// created through the CLI signs in over HTTP, and disabling it through the
// CLI while the server runs revokes the browser session immediately.
func TestCLIAccountSignsInToRunningServer(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if r := runCLI(t, dir, cliPassword+"\n", "dm", "create", "alice", "--password-stdin"); r.code != 0 {
		t.Fatalf("create: %+v", r)
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ready := make(chan net.Addr, 1)
	done := make(chan error, 1)
	cfg := config.Config{Addr: "127.0.0.1:0", DataDir: dir}
	go func() { done <- serve(ctx, cfg, slog.New(slog.DiscardHandler), ready) }()
	var addr net.Addr
	select {
	case addr = <-ready:
	case err := <-done:
		t.Fatalf("serve: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("server did not start")
	}
	base := "http://" + addr.String()
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar}

	body, _ := json.Marshal(map[string]string{"username": "alice", "password": cliPassword})
	resp, err := client.Post(base+"/api/auth/login", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("login: %s", resp.Status)
	}
	signedIn := func() bool {
		resp, err := client.Get(base + "/api/auth/session")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		var body struct {
			DM *struct{ Username string } `json:"dm"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		return body.DM != nil && body.DM.Username == "alice"
	}
	if !signedIn() {
		t.Fatal("not signed in after login")
	}
	if r := runCLI(t, dir, "", "dm", "disable", "alice"); r.code != 0 {
		t.Fatalf("disable: %+v", r)
	}
	if signedIn() {
		t.Fatal("still signed in after CLI disable")
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
