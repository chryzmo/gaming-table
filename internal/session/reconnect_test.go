package session

import (
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/chryzmo/gaming-table/internal/tabletop"
)

// A player whose connection drops without a close frame (network lost) is
// removed, and on reconnecting receives everything that changed meanwhile,
// filtered as usual: no hidden tokens and no one else's secret rolls.
func TestPlayerRecoversStateAfterAnAbruptDisconnect(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "Curse of the Mists")
	sid := e.createScene(alice, cid, e.upload(alice, "Crypt", 400, 300), "Crypt")
	portrait := e.upload(alice, "Portrait", 8, 8)
	wolf := e.createToken(alice, cid, sid, `{"label":"Wolf","color":"gray","x":150,"y":150,"size":20}`)
	bat := e.createToken(alice, cid, sid, `{"label":"Lurking Bat","color":"gray","x":300,"y":250,"size":20}`)
	secret := e.invite(alice, cid)
	grogCookie, grogID := e.join(secret, "Grog")
	pikeCookie, _ := e.join(secret, "Pike")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	dm.share(sid, "share")
	dm.command(CmdStartSession, "start")
	dm.setVisibility(sid, `{"x":100,"y":100,"width":100,"height":100}`, "v1")
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("grog in", func(s State) bool { return s.You.Admitted && s.Scene != nil })
	pike := e.mustDial(cid, pikeCookie)
	pike.waitFor("pike in", func(s State) bool { return s.You.Admitted })
	grog.roll("1d20", AudiencePublic, "r1")
	dm.waitFor("both here", func(s State) bool { return names(s.Participants) == "Grog,Pike" })

	// The network vanishes: no close frame.
	_ = grog.conn.CloseNow()
	dm.waitFor("grog gone", func(s State) bool { return names(s.Participants) == "Pike" && s.Session.Live })

	// While Grog is away the table moves on.
	dm.move(wolf, 160, 170, "m1")
	dm.setVisibility(sid, `{"x":100,"y":100,"width":150,"height":100}`, "v2")
	dm.present(portrait, "present")
	pike.roll("1d8", AudiencePublic, "r2")
	pike.roll("1d4", AudiencePrivate, "r3")
	dm.roll("2d6", AudienceDM, "r4")

	grog = e.mustDial(cid, grogCookie)
	s := grog.waitFor("grog back", func(State) bool { return true })
	if !s.You.Admitted || s.You.GuestID != grogID || !s.Session.Live || s.DMConnected == nil || !*s.DMConnected {
		t.Fatalf("after reconnecting: %+v", s)
	}
	if sharedID(s) != sid || *s.Scene.Visibility != (tabletop.Rect{X: 100, Y: 100, Width: 150, Height: 100}) {
		t.Fatalf("scene after reconnecting: %+v", s.Scene)
	}
	if w := findToken(s, wolf); w == nil || w.X != 160 || w.Y != 170 || tokenIDs(s) != wolf {
		t.Fatalf("tokens after reconnecting: %q %+v", tokenIDs(s), w)
	}
	if presentedID(s) != portrait {
		t.Fatalf("presentation after reconnecting: %+v", s.Presentation)
	}
	if got := rollExprs(s); got != "Grog:1d20,Pike:1d8" {
		t.Fatalf("rolls after reconnecting: %q", got)
	}
	if raw := strings.Join(grog.raw, ""); strings.Contains(raw, bat) || strings.Contains(raw, "Lurking Bat") || strings.Contains(raw, "1d4") || strings.Contains(raw, "2d6") {
		t.Fatalf("hidden state reached the reconnected player: %s", raw)
	}
	dm.waitFor("grog listed again", func(s State) bool { return names(s.Participants) == "Grog,Pike" })

	// The reconnected connection works.
	if r := grog.move(wolf, 170, 170, "m2"); r["type"] != MsgResult {
		t.Fatalf("move after reconnecting: %v", r)
	}
	dm.waitFor("grog's move", func(s State) bool { w := findToken(s, wolf); return w != nil && w.X == 170 })
}

// The DM losing the network does not end the session; players keep playing
// and the DM's return restores everything, including rolls made meanwhile.
func TestDMRecoversStateAfterAnAbruptDisconnect(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	sid := e.createScene(alice, cid, e.upload(alice, "Crypt", 400, 300), "Crypt")
	portrait := e.upload(alice, "Portrait", 8, 8)
	wolf := e.createToken(alice, cid, sid, `{"label":"Wolf","color":"gray","x":150,"y":150,"size":20}`)
	grogCookie, _ := e.join(e.invite(alice, cid), "Grog")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	dm.share(sid, "share")
	dm.present(portrait, "present")
	dm.command(CmdStartSession, "start")
	dm.roll("1d100", AudienceDM, "secret")
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("grog in", func(s State) bool { return s.You.Admitted })

	_ = dm.conn.CloseNow()
	grog.waitFor("dm gone", func(s State) bool { return s.DMConnected != nil && !*s.DMConnected && s.Session.Live })
	if r := grog.move(wolf, 120, 130, "m1"); r["type"] != MsgResult {
		t.Fatalf("move while the DM is away: %v", r)
	}
	if r := grog.roll("1d20", AudienceDM, "r1"); r["type"] != MsgResult {
		t.Fatalf("roll while the DM is away: %v", r)
	}

	dm = e.mustDial(cid, alice)
	s := dm.waitFor("dm back", func(State) bool { return true })
	if !s.Session.Live || sharedID(s) != sid || presentedID(s) != portrait || names(s.Participants) != "Grog" {
		t.Fatalf("dm after reconnecting: %+v", s)
	}
	if w := findToken(s, wolf); w == nil || w.X != 120 || w.Y != 130 {
		t.Fatalf("token after reconnecting: %+v", w)
	}
	if got := rollExprs(s); !strings.HasSuffix(got, ":1d100,Grog:1d20") || strings.Count(got, ",") != 1 {
		t.Fatalf("rolls after reconnecting: %q", got)
	}
	grog.waitFor("dm back", func(s State) bool { return s.DMConnected != nil && *s.DMConnected })
}

// A connection whose peer silently vanished (no close frame, no TCP reset)
// is found by unanswered pings and closed at once, so the participant is not
// listed for long; the same browser can then reconnect.
func TestUnansweredPingsRemoveAParticipant(t *testing.T) {
	e := newEnvWith(t, nil, func(h *Handler) {
		h.pingInterval, h.pongTimeout = 100*time.Millisecond, 300*time.Millisecond
	})
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	grogCookie, _ := e.join(e.invite(alice, cid), "Grog")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	dm.command(CmdStartSession, "start")
	_ = dm.conn.Close(websocket.StatusNormalClosure, "")
	e.waitEmpty(cid)

	// A client that stops reading never answers pings, like a browser whose
	// network is gone.
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("grog in", func(s State) bool { return s.You.Admitted })
	start := time.Now()
	e.waitEmpty(cid)
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("dead connection removed after %v", took)
	}

	grog = e.mustDial(cid, grogCookie)
	if s := grog.waitFor("grog back", func(State) bool { return true }); !s.You.Admitted || !s.Session.Live {
		t.Fatalf("after reconnecting: %+v", s)
	}
}
