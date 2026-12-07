package main

import (
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

// TestCrossDMIsolationFullStack runs against the real server with two DM
// accounts created through the CLI. Bob must not be able to observe or change
// Alice's campaign by any API route, even knowing its ID.
func TestCrossDMIsolationFullStack(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	for _, u := range []string{"alice", "bob"} {
		if r := runCLI(t, dir, cliPassword+"\n", "dm", "create", u, "--password-stdin"); r.code != 0 {
			t.Fatalf("create %s: %+v", u, r)
		}
	}
	base, _ := startServer(t, dir)
	alice := signedInClient(t, base, "alice")
	bob := signedInClient(t, base, "bob")

	call := func(c *http.Client, method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequestWithContext(t.Context(), method, base+path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	status, body := call(alice, "POST", "/api/campaigns", `{"name":"Alice's secret campaign"}`)
	if status != 201 {
		t.Fatalf("create: %d %s", status, body)
	}
	var c struct{ ID string }
	if err := json.Unmarshal([]byte(body), &c); err != nil || c.ID == "" {
		t.Fatalf("decode campaign: %v %s", err, body)
	}

	if _, list := call(bob, "GET", "/api/campaigns", ""); strings.Contains(list, c.ID) || strings.Contains(list, "secret") {
		t.Fatalf("bob's list includes alice's campaign: %s", list)
	}
	_, notFound := call(bob, "GET", "/api/campaigns/doesnotexist", "")
	for _, rt := range [][3]string{
		{"GET", "/api/campaigns/" + c.ID, ""},
		{"PATCH", "/api/campaigns/" + c.ID, `{"name":"pwned"}`},
		{"DELETE", "/api/campaigns/" + c.ID, ""},
	} {
		if status, body := call(bob, rt[0], rt[1], rt[2]); status != 404 || body != notFound {
			t.Errorf("bob %s %s: %d %s", rt[0], rt[1], status, body)
		}
	}
	// Signed-out requests are refused outright.
	if status, _ := call(&http.Client{}, "GET", "/api/campaigns/"+c.ID, ""); status != 401 {
		t.Errorf("anonymous get: %d", status)
	}
	if status, body := call(alice, "GET", "/api/campaigns/"+c.ID, ""); status != 200 || !strings.Contains(body, "Alice's secret campaign") {
		t.Fatalf("alice's campaign changed: %d %s", status, body)
	}
}
