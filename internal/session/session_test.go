package session

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/chryzmo/gaming-table/internal/asset"
	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/guest"
	"github.com/chryzmo/gaming-table/internal/media"
	"github.com/chryzmo/gaming-table/internal/server"
	"github.com/chryzmo/gaming-table/internal/storage"
	"github.com/chryzmo/gaming-table/internal/tabletop"
)

const password = "correct horse battery"

type env struct {
	t   *testing.T
	url string
	hub *Hub
}

func newEnv(t *testing.T) *env { return newEnvWithMedia(t, nil) }

func newEnvWithMedia(t *testing.T, lk *media.Client) *env { return newEnvWith(t, lk, nil) }

// newEnvWith lets a test adjust the WebSocket handler before serving.
func newEnvWith(t *testing.T, lk *media.Client, tune func(*Handler)) *env {
	t.Helper()
	db, err := storage.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.DiscardHandler)
	authStore := auth.NewStore(db)
	for _, u := range []string{"alice", "bob"} {
		if _, err := authStore.CreateAccount(t.Context(), u, password); err != nil {
			t.Fatal(err)
		}
	}
	authH := auth.NewHandler(authStore, logger, false)
	campStore := campaign.NewStore(db)
	campH := campaign.NewHandler(campStore, logger, authH.RequireDM)
	guestH := guest.NewHandler(guest.NewStore(db), logger, authH.RequireDM, false)
	hub := NewHub(logger)
	if lk != nil {
		hub.UseMedia(lk)
	}
	liveH := NewHandler(hub, logger, authH, campStore, guestH)
	if tune != nil {
		tune(liveH)
	}
	campH.OnDeleted(hub.CampaignDeleted)
	guestH.OnRemoved(hub.GuestRemoved)
	assetStore, err := asset.NewStore(db, t.TempDir(), asset.Limits{MaxUploadBytes: 1 << 20, QuotaBytes: 10 << 20})
	if err != nil {
		t.Fatal(err)
	}
	sceneStore := tabletop.NewStore(db)
	sceneH := tabletop.NewHandler(sceneStore, logger, authH.RequireDM)
	liveH.UseScenes(sceneStore)
	sceneH.OnDeleted(hub.SceneDeleted)
	sceneH.OnChanged(hub.SceneUpdated)
	assetH := asset.NewHandler(assetStore, logger, authH.RequireDM)
	hub.UseAssets(assetStore)
	assetH.OnDeleted(hub.AssetDeleted)
	handler, err := server.New(server.Options{Logger: logger, DB: db, APIs: []server.API{
		authH, campH, guestH, liveH, NewMediaHandler(liveH, lk),
		assetH, sceneH, NewFileHandler(liveH, assetStore),
	}})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(handler)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		hub.Shutdown(ctx)
		ts.Close()
		_ = db.Close()
	})
	return &env{t: t, url: ts.URL, hub: hub}
}

// call makes a REST request with a Cookie header and returns status, body and
// the Set-Cookie values.
func (e *env) call(method, path, cookie, body string) (int, []byte, []*http.Cookie) {
	e.t.Helper()
	req, _ := http.NewRequestWithContext(e.t.Context(), method, e.url+path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b, resp.Cookies()
}

func (e *env) signIn(user string) string {
	e.t.Helper()
	code, _, cookies := e.call("POST", "/api/auth/login", "", fmt.Sprintf(`{"username":%q,"password":%q}`, user, password))
	if code != 200 {
		e.t.Fatalf("login %s: %d", user, code)
	}
	return cookies[0].Name + "=" + cookies[0].Value
}

func (e *env) createCampaign(dm, name string) string {
	e.t.Helper()
	code, b, _ := e.call("POST", "/api/campaigns", dm, fmt.Sprintf(`{"name":%q}`, name))
	if code != 201 {
		e.t.Fatalf("create campaign: %d", code)
	}
	var c struct{ ID string }
	_ = json.Unmarshal(b, &c)
	return c.ID
}

func (e *env) invite(dm, campaignID string) string {
	e.t.Helper()
	code, b, _ := e.call("POST", "/api/campaigns/"+campaignID+"/invitation", dm, "")
	if code != 201 {
		e.t.Fatalf("invite: %d", code)
	}
	var r struct{ Secret string }
	_ = json.Unmarshal(b, &r)
	return r.Secret
}

// join returns the guest's cookie and ID.
func (e *env) join(secret, name string) (string, string) {
	e.t.Helper()
	code, b, cookies := e.call("POST", "/api/join", "", fmt.Sprintf(`{"secret":%q,"displayName":%q}`, secret, name))
	if code != 201 {
		e.t.Fatalf("join: %d %s", code, b)
	}
	var r struct{ Guest struct{ ID string } }
	_ = json.Unmarshal(b, &r)
	return cookies[0].Name + "=" + cookies[0].Value, r.Guest.ID
}

type ws struct {
	t    *testing.T
	conn *websocket.Conn
	last State
	raw  []string
}

func (e *env) dial(campaignID, cookie, origin string) (*ws, *http.Response, error) {
	h := http.Header{}
	if cookie != "" {
		h.Set("Cookie", cookie)
	}
	if origin == "" {
		origin = e.url
	}
	h.Set("Origin", origin)
	ctx, cancel := context.WithTimeout(e.t.Context(), 5*time.Second)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.url, "http")+"/api/campaigns/"+campaignID+"/live",
		&websocket.DialOptions{HTTPHeader: h})
	if err != nil {
		return nil, resp, err
	}
	e.t.Cleanup(func() { _ = conn.CloseNow() })
	return &ws{t: e.t, conn: conn}, resp, nil
}

func (e *env) mustDial(campaignID, cookie string) *ws {
	e.t.Helper()
	c, resp, err := e.dial(campaignID, cookie, "")
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		e.t.Fatalf("dial: %v (status %d)", err, status)
	}
	return c
}

// next reads one message.
func (c *ws) next() (map[string]any, error) {
	ctx, cancel := context.WithTimeout(c.t.Context(), 5*time.Second)
	defer cancel()
	_, b, err := c.conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	c.raw = append(c.raw, string(b))
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		c.t.Fatalf("invalid JSON from server: %s", b)
	}
	if m["type"] == MsgSnapshot {
		var s SnapshotMessage
		_ = json.Unmarshal(b, &s)
		c.last = s.State
	}
	return m, nil
}

// waitFor reads until a snapshot satisfies ok.
func (c *ws) waitFor(what string, ok func(State) bool) State {
	c.t.Helper()
	for {
		m, err := c.next()
		if err != nil {
			c.t.Fatalf("waiting for %s: %v (messages: %v)", what, err, c.raw)
		}
		if m["type"] == MsgSnapshot && ok(c.last) {
			return c.last
		}
	}
}

// reply reads until the result or error for requestID.
func (c *ws) reply(requestID string) map[string]any {
	c.t.Helper()
	for {
		m, err := c.next()
		if err != nil {
			c.t.Fatalf("waiting for reply %s: %v", requestID, err)
		}
		if (m["type"] == MsgResult || m["type"] == MsgError) && m["requestId"] == requestID {
			return m
		}
		if m["type"] == MsgError && m["requestId"] == "" && requestID == "" {
			return m
		}
	}
}

func (c *ws) send(s string) {
	c.t.Helper()
	if err := c.conn.Write(c.t.Context(), websocket.MessageText, []byte(s)); err != nil {
		c.t.Fatal(err)
	}
}

func (c *ws) command(typ, requestID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"type":%q,"requestId":%q}`, typ, requestID))
	return c.reply(requestID)
}

// closedWith reads until the connection closes and returns the close code.
func (c *ws) closedWith() websocket.StatusCode {
	c.t.Helper()
	for {
		if _, err := c.next(); err != nil {
			return websocket.CloseStatus(err)
		}
	}
}

func names(ps []Participant) string {
	var out []string
	for _, p := range ps {
		out = append(out, p.DisplayName)
	}
	return strings.Join(out, ",")
}

func TestWaitingRoomAdmissionAndPresence(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "Curse of the Mists")
	secret := e.invite(alice, cid)
	grogCookie, grogID := e.join(secret, "Grog")

	dm := e.mustDial(cid, alice)
	if s := dm.waitFor("dm snapshot", func(State) bool { return true }); s.You.Role != RoleDM || !s.You.Admitted || s.Session.Live {
		t.Fatalf("dm initial: %+v", s)
	}

	grog := e.mustDial(cid, grogCookie)
	s := grog.waitFor("guest snapshot", func(State) bool { return true })
	if s.You.Role != RoleGuest || s.You.GuestID != grogID || s.You.DisplayName != "Grog" || s.You.Admitted || s.Session.Live {
		t.Fatalf("waiting guest: %+v", s)
	}
	if s.DMConnected != nil || len(s.Participants) != 0 {
		t.Fatalf("waiting guest received campaign data: %+v", s)
	}
	dm.waitFor("dm sees Grog waiting", func(s State) bool { return names(s.Participants) == "Grog" && !s.Session.Live })

	// Another guest waiting: Grog must not learn about them before admission.
	pikeCookie, _ := e.join(secret, "Pike")
	pike := e.mustDial(cid, pikeCookie)
	pike.waitFor("pike waiting", func(s State) bool { return !s.You.Admitted })
	dm.waitFor("dm sees both", func(s State) bool { return names(s.Participants) == "Grog,Pike" })

	// D19: starting admits everyone waiting.
	if r := dm.command(CmdStartSession, "start-1"); r["type"] != MsgResult {
		t.Fatalf("start: %v", r)
	}
	for _, g := range []*ws{grog, pike} {
		s := g.waitFor("admitted", func(s State) bool { return s.You.Admitted })
		if !s.Session.Live || s.Session.StartedAt == nil || s.DMConnected == nil || !*s.DMConnected || names(s.Participants) != "Grog,Pike" {
			t.Fatalf("admitted guest: %+v", s)
		}
	}
	for _, raw := range grog.raw {
		if strings.Contains(raw, "Pike") && !strings.Contains(raw, `"admitted":true`) {
			t.Fatalf("waiting guest learned about another guest: %s", raw)
		}
	}
	if !e.hub.Live(cid) {
		t.Fatal("hub not live")
	}

	// D19: arriving while live means direct admission.
	vexCookie, _ := e.join(secret, "Vex")
	vex := e.mustDial(cid, vexCookie)
	if s := vex.waitFor("vex", func(State) bool { return true }); !s.You.Admitted {
		t.Fatalf("late arrival not admitted directly: %+v", s)
	}

	// A temporary DM disconnection does not end the session.
	_ = dm.conn.Close(websocket.StatusNormalClosure, "")
	grog.waitFor("dm gone", func(s State) bool { return s.DMConnected != nil && !*s.DMConnected && s.Session.Live })
	dm = e.mustDial(cid, alice)
	if s := dm.waitFor("dm back", func(State) bool { return true }); !s.Session.Live {
		t.Fatal("session ended when DM disconnected")
	}
	grog.waitFor("dm back", func(s State) bool { return s.DMConnected != nil && *s.DMConnected })

	// Ending returns guests to the waiting room.
	if r := dm.command(CmdEndSession, "end-1"); r["type"] != MsgResult {
		t.Fatalf("end: %v", r)
	}
	s = grog.waitFor("back to waiting", func(s State) bool { return !s.Session.Live })
	if s.You.Admitted || len(s.Participants) != 0 || s.DMConnected != nil {
		t.Fatalf("after end: %+v", s)
	}

	// The same guest in two tabs is listed once; closing one tab keeps them.
	grog2 := e.mustDial(cid, grogCookie)
	grog2.waitFor("second tab", func(State) bool { return true })
	dm.waitFor("dedup", func(s State) bool { return names(s.Participants) == "Grog,Pike,Vex" })
}

func TestRevisionsIncrease(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	dm := e.mustDial(cid, alice)
	var last uint64
	read := func() {
		for {
			m, err := dm.next()
			if err != nil {
				t.Fatal(err)
			}
			if m["type"] == MsgSnapshot {
				rev := uint64(m["rev"].(float64))
				if rev < last || m["protocol"] != float64(ProtocolVersion) {
					t.Fatalf("rev %d after %d, protocol %v", rev, last, m["protocol"])
				}
				last = rev
				return
			}
		}
	}
	read()
	first := last
	dm.send(`{"type":"startSession","requestId":"a"}`)
	read()
	if last <= first {
		t.Fatalf("rev did not increase: %d -> %d", first, last)
	}
	dm.reply("a")
	dm.send(`{"type":"getSnapshot","requestId":"b"}`)
	read()
	if r := dm.reply("b"); r["type"] != MsgResult {
		t.Fatalf("getSnapshot: %v", r)
	}
}

func TestHandshakeAuthorization(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	a := e.createCampaign(alice, "A")
	b := e.createCampaign(alice, "B")
	guestA, _ := e.join(e.invite(alice, a), "Grog")
	valueA := strings.SplitN(guestA, "=", 2)[1]

	for name, tc := range map[string]struct{ campaign, cookie string }{
		"anonymous":                  {a, ""},
		"other DM":                   {a, bob},
		"guest of another campaign":  {b, guestA},
		"credential under B's name":  {b, "gt_g_" + b + "=" + valueA},
		"unknown campaign":           {"aaaaaaaaaaaaaaaaaaaaaaaaaa", alice},
		"garbage credential":         {a, "gt_g_" + a + "=nope"},
		"DM cookie of signed-out DM": {a, "gt_dm=forged"},
	} {
		t.Run(name, func(t *testing.T) {
			_, resp, err := e.dial(tc.campaign, tc.cookie, "")
			if err == nil || resp == nil || resp.StatusCode != http.StatusNotFound {
				t.Fatalf("expected 404, got %v %v", resp, err)
			}
		})
	}
	t.Run("cross-origin", func(t *testing.T) {
		_, resp, err := e.dial(a, alice, "https://evil.example")
		if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403, got %v %v", resp, err)
		}
	})
	t.Run("plain GET", func(t *testing.T) {
		if code, _, _ := e.call("GET", "/api/campaigns/"+a+"/live", alice, ""); code == http.StatusOK || code == http.StatusSwitchingProtocols {
			t.Fatalf("non-upgrade request got %d", code)
		}
	})
	// Bob's campaign is not reachable by Alice's guest, and vice versa.
	bc := e.createCampaign(bob, "Bob's")
	if _, resp, _ := e.dial(bc, guestA, ""); resp == nil || resp.StatusCode != 404 {
		t.Fatal("guest reached another DM's campaign")
	}
	if _, resp, _ := e.dial(bc, alice, ""); resp == nil || resp.StatusCode != 404 {
		t.Fatal("alice reached bob's campaign")
	}
}

func TestGuestCannotControlSession(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	cookie, _ := e.join(e.invite(alice, cid), "Grog")
	g := e.mustDial(cid, cookie)
	for _, cmd := range []string{CmdStartSession, CmdEndSession} {
		if r := g.command(cmd, "x1"); r["type"] != MsgError || r["code"] != "forbidden" {
			t.Fatalf("%s: %v", cmd, r)
		}
	}
	if e.hub.Live(cid) {
		t.Fatal("guest started the session")
	}
}

func TestRemovalAndDeletionDisconnect(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	secret := e.invite(alice, cid)
	grogCookie, grogID := e.join(secret, "Grog")
	pikeCookie, _ := e.join(secret, "Pike")
	dm := e.mustDial(cid, alice)
	grog := e.mustDial(cid, grogCookie)
	grogTab2 := e.mustDial(cid, grogCookie)
	pike := e.mustDial(cid, pikeCookie)
	dm.waitFor("both", func(s State) bool { return names(s.Participants) == "Grog,Pike" })
	dm.command(CmdStartSession, "s")

	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid+"/guests/"+grogID, alice, ""); code != 204 {
		t.Fatalf("remove: %d", code)
	}
	for _, c := range []*ws{grog, grogTab2} {
		if code := c.closedWith(); code != CloseRemoved {
			t.Fatalf("removed guest closed with %d", code)
		}
	}
	dm.waitFor("grog gone", func(s State) bool { return names(s.Participants) == "Pike" })
	if _, resp, _ := e.dial(cid, grogCookie, ""); resp == nil || resp.StatusCode != 404 {
		t.Fatal("removed guest reconnected")
	}

	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid, alice, ""); code != 204 {
		t.Fatalf("delete: %d", code)
	}
	for _, c := range []*ws{dm, pike} {
		if code := c.closedWith(); code != CloseCampaignDeleted {
			t.Fatalf("closed with %d after deletion", code)
		}
	}
	if e.hub.Live(cid) {
		t.Fatal("deleted campaign still live")
	}
}

func TestAuthorizationRecheckedOnCommands(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	dm := e.mustDial(cid, alice)
	dm.waitFor("initial", func(State) bool { return true })
	if code, _, _ := e.call("POST", "/api/auth/logout", alice, ""); code != 204 {
		t.Fatalf("logout: %d", code)
	}
	if r := dm.command(CmdStartSession, "late"); r["type"] != MsgError || r["code"] != "unauthorized" {
		t.Fatalf("command after sign-out: %v", r)
	}
	if code := dm.closedWith(); code != CloseUnauthorized {
		t.Fatalf("closed with %d", code)
	}
	if e.hub.Live(cid) {
		t.Fatal("signed-out DM started the session")
	}
}

func TestMalformedMessagesAndLimits(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	dm := e.mustDial(cid, alice)
	for _, msg := range []string{
		`not json`,
		`{"type":"startSession"}`,
		`{"type":"startSession","requestId":"has space"}`,
		`{"type":"startSession","requestId":"a","extra":1}`,
		`{"type":"getSnapshot","requestId":"a"} {}`,
	} {
		dm.send(msg)
		if r := dm.reply(""); r["code"] != "invalid_message" {
			t.Fatalf("%s: %v", msg, r)
		}
	}
	if r := dm.command("teleport", "t1"); r["code"] != "unknown_type" {
		t.Fatalf("unknown type: %v", r)
	}
	if e.hub.Live(cid) {
		t.Fatal("malformed message changed state")
	}

	t.Run("oversized message", func(t *testing.T) {
		c := e.mustDial(cid, alice)
		c.send(`{"type":"getSnapshot","requestId":"` + strings.Repeat("a", MaxMessageBytes) + `"}`)
		if code := c.closedWith(); code != websocket.StatusMessageTooBig {
			t.Fatalf("closed with %d", code)
		}
	})
	t.Run("message flood", func(t *testing.T) {
		c := e.mustDial(cid, alice)
		for i := range maxMessagesPerWindow + 1 {
			if err := c.conn.Write(t.Context(), websocket.MessageText, fmt.Appendf(nil, `{"type":"getSnapshot","requestId":"r%d"}`, i)); err != nil {
				break
			}
		}
		if code := c.closedWith(); code != websocket.StatusPolicyViolation {
			t.Fatalf("closed with %d", code)
		}
	})
}

func TestConnectionLimit(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	for range MaxConnectionsPerCampaign {
		e.mustDial(cid, alice)
	}
	c := e.mustDial(cid, alice)
	if code := c.closedWith(); code != websocket.StatusTryAgainLater {
		t.Fatalf("closed with %d", code)
	}
}

func TestShutdownEndsSessionsAndClosesConnections(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	dm := e.mustDial(cid, alice)
	dm.command(CmdStartSession, "s")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() { e.hub.Shutdown(ctx); close(done) }()
	if code := dm.closedWith(); code != websocket.StatusGoingAway {
		t.Fatalf("closed with %d", code)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown did not finish")
	}
	if e.hub.Live(cid) {
		t.Fatal("session survived shutdown")
	}
	// New connections during shutdown are closed at once.
	if c, _, err := e.dial(cid, alice, ""); err == nil {
		if code := c.closedWith(); code != websocket.StatusTryAgainLater {
			t.Fatalf("connection during shutdown closed with %d", code)
		}
	}
}

func TestSlowConsumerIsClosedNotWaitedFor(t *testing.T) {
	h := NewHub(slog.New(slog.DiscardHandler))
	slow := newClient("c", RoleGuest, "", "g", "Slow")
	if err := h.join(slow); err != nil {
		t.Fatal(err)
	}
	// Nobody drains slow.send; state changes must never block the hub.
	dm := newClient("c", RoleDM, "dm", "", "")
	for range sendQueueLength + 1 {
		_ = h.join(dm)
		h.leave(dm)
	}
	select {
	case <-slow.done:
		if slow.closeCode != websocket.StatusTryAgainLater {
			t.Fatalf("closed with %d", slow.closeCode)
		}
	default:
		t.Fatal("slow consumer not closed")
	}
}
