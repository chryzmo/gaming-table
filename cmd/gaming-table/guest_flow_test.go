package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"path/filepath"
	"strings"
	"testing"
)

// TestGuestFlowFullStack exercises invitations end to end against the real
// server with real cookie jars: join, revoke, removal.
func TestGuestFlowFullStack(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if r := runCLI(t, dir, cliPassword+"\n", "dm", "create", "alice", "--password-stdin"); r.code != 0 {
		t.Fatalf("create dm: %+v", r)
	}
	base, _ := startServer(t, dir)
	dm := signedInClient(t, base, "alice")

	call := func(c *http.Client, method, path, body string, out any) int {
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
		if out != nil {
			if err := json.Unmarshal(b, out); err != nil {
				t.Fatalf("%s %s: decode %q: %v", method, path, b, err)
			}
		}
		return resp.StatusCode
	}
	newBrowser := func() *http.Client {
		jar, _ := cookiejar.New(nil)
		return &http.Client{Jar: jar}
	}
	type session struct {
		Guest *struct {
			ID          string
			DisplayName string
		}
	}
	inGame := func(c *http.Client, campaignID string) bool {
		var s session
		call(c, "GET", "/api/play/"+campaignID+"/session", "", &s)
		return s.Guest != nil
	}

	var camp struct{ ID string }
	if code := call(dm, "POST", "/api/campaigns", `{"name":"Full stack"}`, &camp); code != 201 {
		t.Fatalf("create campaign: %d", code)
	}
	var inv struct{ Secret string }
	if code := call(dm, "POST", "/api/campaigns/"+camp.ID+"/invitation", "", &inv); code != 201 {
		t.Fatalf("create invitation: %d", code)
	}

	player := newBrowser()
	if inGame(player, camp.ID) {
		t.Fatal("in game before joining")
	}
	var joined session
	if code := call(player, "POST", "/api/join", `{"secret":"`+inv.Secret+`","displayName":"Grog"}`, &joined); code != 201 {
		t.Fatalf("join: %d", code)
	}
	if !inGame(player, camp.ID) {
		t.Fatal("not in game after joining")
	}

	if code := call(dm, "DELETE", "/api/campaigns/"+camp.ID+"/invitation", "", nil); code != 204 {
		t.Fatalf("revoke: %d", code)
	}
	if code := call(newBrowser(), "POST", "/api/join", `{"secret":"`+inv.Secret+`","displayName":"Late"}`, nil); code != 404 {
		t.Fatalf("newcomer joined with revoked link: %d", code)
	}
	if !inGame(player, camp.ID) {
		t.Fatal("existing player lost access after revoke")
	}

	if code := call(dm, "DELETE", "/api/campaigns/"+camp.ID+"/guests/"+joined.Guest.ID, "", nil); code != 204 {
		t.Fatalf("remove guest: %d", code)
	}
	if inGame(player, camp.ID) {
		t.Fatal("removed player still in game")
	}
}
