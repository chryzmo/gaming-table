package session

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/chryzmo/gaming-table/internal/dice"
	"github.com/chryzmo/gaming-table/internal/ratelimit"
)

func (c *ws) roll(expression, audience, requestID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"type":%q,"requestId":%q,"expression":%q,"audience":%q}`, CmdRoll, requestID, expression, audience))
	return c.reply(requestID)
}

// rollTotals lists the expressions of the rolls c may see, oldest first.
func rollExprs(s State) string {
	var out []string
	for _, r := range s.Rolls {
		out = append(out, r.Roller.DisplayName+":"+r.Expression)
	}
	return strings.Join(out, ",")
}

// until returns the last snapshot if it satisfies ok, or waits for one:
// a command's own snapshot arrives before its reply.
func (c *ws) until(what string, ok func(State) bool) State {
	c.t.Helper()
	if ok(c.last) {
		return c.last
	}
	return c.waitFor(what, ok)
}

// lastRev returns the rev of the last snapshot c received.
func (c *ws) lastRev() uint64 {
	c.t.Helper()
	for i := len(c.raw) - 1; i >= 0; i-- {
		var m SnapshotMessage
		if json.Unmarshal([]byte(c.raw[i]), &m) == nil && m.Type == MsgSnapshot {
			return m.Rev
		}
	}
	c.t.Fatal("no snapshot yet")
	return 0
}

func TestDiceAudiences(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	secret := e.invite(alice, cid)
	grogCookie, _ := e.join(secret, "Grog")
	pikeCookie, _ := e.join(secret, "Pike")
	dm := e.mustDial(cid, alice)
	grog := e.mustDial(cid, grogCookie)
	pike := e.mustDial(cid, pikeCookie)
	pike2 := e.mustDial(cid, pikeCookie)
	for _, c := range []*ws{grog, pike, pike2} {
		c.waitFor("waiting", func(s State) bool { return !s.You.Admitted && s.Rolls != nil && len(s.Rolls) == 0 })
	}

	// Not before the session starts.
	dm.waitFor("dm", func(State) bool { return true })
	if r := dm.roll("d20", AudiencePublic, "early"); r["code"] != "not_live" {
		t.Fatalf("roll before start: %v", r)
	}
	if r := grog.roll("d20", AudiencePublic, "early"); r["code"] != "not_live" {
		t.Fatalf("guest roll before start: %v", r)
	}
	dm.command(CmdStartSession, "start")
	for _, c := range []*ws{grog, pike, pike2} {
		c.waitFor("live", func(s State) bool { return s.Session.Live })
	}

	// Invalid rolls are refused with a reason.
	for _, c := range []struct{ msg, code string }{
		{`{"type":"roll","requestId":"x","expression":"d20","audience":"everyone"}`, "invalid_message"},
		{`{"type":"roll","requestId":"x","expression":"d20"}`, "invalid_message"},
		{`{"type":"roll","requestId":"x","audience":"public"}`, "invalid_message"},
		{`{"type":"roll","requestId":"x","expression":"1001d6","audience":"public"}`, "invalid_expression"},
		{`{"type":"roll","requestId":"x","expression":"d20; drop table","audience":"public"}`, "invalid_expression"},
		{`{"type":"getSnapshot","requestId":"x","expression":"d20","audience":"public"}`, "invalid_message"},
		{`{"type":"roll","requestId":"x","expression":"d20","audience":"public","sceneId":"s"}`, "invalid_message"},
	} {
		grog.send(c.msg)
		if r := grog.reply("x"); r["code"] != c.code {
			t.Fatalf("%s: %v", c.msg, r)
		}
	}

	// Public: everyone admitted.
	grog.roll("2d20kh1+5", AudiencePublic, "r1")
	for _, c := range []*ws{dm, grog, pike, pike2} {
		s := c.until("public roll", func(s State) bool { return len(s.Rolls) == 1 })
		r := s.Rolls[0]
		if r.Expression != "2d20kh1 + 5" || r.Roller != (Roller{Role: RoleGuest, GuestID: r.Roller.GuestID, DisplayName: "Grog"}) ||
			r.Total < 6 || r.Total > 25 || len(r.Terms) != 2 || len(r.Terms[0].Dice) != 2 || r.Audience != AudiencePublic {
			t.Fatalf("public roll: %+v", r)
		}
	}
	pikeRev := pike.lastRev()

	// Roller and DM: Grog and the DM; Pike learns nothing, not even that a
	// roll happened.
	grog.roll("d6", AudienceDM, "r2")
	grog.until("grog's dm roll", func(s State) bool { return rollExprs(s) == "Grog:2d20kh1 + 5,Grog:1d6" })
	dm.until("dm sees it", func(s State) bool { return rollExprs(s) == "Grog:2d20kh1 + 5,Grog:1d6" })

	// Private: only the roller, not the DM.
	grog.roll("d8", AudiencePrivate, "r3")
	grog.until("grog's private roll", func(s State) bool { return strings.HasSuffix(rollExprs(s), "Grog:1d8") })

	// A guest's private roll reaches all their tabs.
	pike.roll("d10", AudiencePrivate, "r4")
	pike2.until("other tab", func(s State) bool { return rollExprs(s) == "Grog:2d20kh1 + 5,Pike:1d10" })

	// The DM's rolls: "dm" and private both stay with the DM.
	dm.roll("d12", AudienceDM, "r5")
	dm.roll("d4", AudiencePrivate, "r6")
	dm.roll("d100", AudiencePublic, "r7")
	want := map[*ws]string{
		dm:    ":1d12,:1d4,:1d100",
		grog:  "Grog:2d20kh1 + 5,Grog:1d6,Grog:1d8,:1d100",
		pike:  "Grog:2d20kh1 + 5,Pike:1d10,:1d100",
		pike2: "Grog:2d20kh1 + 5,Pike:1d10,:1d100",
	}
	dmState := dm.until("dm's view", func(s State) bool { return strings.HasSuffix(rollExprs(s), ":1d100") })
	if got := rollExprs(dmState); got != "Grog:2d20kh1 + 5,Grog:1d6"+","+want[dm] {
		t.Fatalf("dm's history: %s", got)
	}
	for _, c := range []*ws{grog, pike, pike2} {
		if got := rollExprs(c.until("history", func(s State) bool { return strings.HasSuffix(rollExprs(s), ":1d100") })); got != want[c] {
			t.Fatalf("history: %s, want %s", got, want[c])
		}
	}
	// Pike received exactly two snapshots since the first roll: their own
	// private roll and the DM's public one.
	if rev := pike.lastRev(); rev != pikeRev+2 {
		t.Fatalf("pike's rev %d after %d: other people's hidden rolls reached them", rev, pikeRev)
	}
	for _, raw := range pike.raw {
		if strings.Contains(raw, `"1d6"`) || strings.Contains(raw, `"1d8"`) || strings.Contains(raw, `"1d12"`) || strings.Contains(raw, `"1d4"`) {
			t.Fatalf("pike received a roll meant for others: %s", raw)
		}
	}

	// Reconnecting recovers one's own history.
	grogWants := want[grog]
	_ = grog.conn.Close(websocket.StatusNormalClosure, "")
	grog = e.mustDial(cid, grogCookie)
	if got := rollExprs(grog.waitFor("reconnected", func(State) bool { return true })); got != grogWants {
		t.Fatalf("after reconnecting: %s", got)
	}

	// Ending the session clears the history.
	dm.command(CmdEndSession, "end")
	grog.until("ended", func(s State) bool { return !s.Session.Live && len(s.Rolls) == 0 })
	dm.command(CmdStartSession, "again")
	if s := dm.until("new session", func(s State) bool { return s.Session.Live }); len(s.Rolls) != 0 {
		t.Fatalf("new session has old rolls: %s", rollExprs(s))
	}
}

func TestDiceLimitsAndRemoval(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	secret := e.invite(alice, cid)
	grogCookie, grogID := e.join(secret, "Grog")
	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	dm.command(CmdStartSession, "start")
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("live", func(s State) bool { return s.Session.Live })

	// Each participant may roll maxRollsPerWindow times a window, across
	// connections; others are not affected.
	for i := range maxRollsPerWindow {
		if r := grog.roll("d20", AudiencePrivate, fmt.Sprint("g", i)); r["type"] != MsgResult {
			t.Fatalf("roll %d: %v", i, r)
		}
	}
	if r := grog.roll("d20", AudiencePrivate, "over"); r["code"] != "rate_limited" {
		t.Fatalf("over the limit: %v", r)
	}
	grog2 := e.mustDial(cid, grogCookie)
	grog2.waitFor("second tab", func(State) bool { return true })
	if r := grog2.roll("d20", AudiencePrivate, "tab"); r["code"] != "rate_limited" {
		t.Fatalf("limit per participant, not per tab: %v", r)
	}
	if r := dm.roll("d20", AudiencePublic, "dm"); r["type"] != MsgResult {
		t.Fatalf("dm affected by guest's limit: %v", r)
	}

	// History keeps the last maxRolls. Rolled through the hub: a
	// connection may send only so many messages.
	e.hub.mu.Lock()
	e.hub.rollLimit = ratelimit.New(1000, time.Minute, nil)
	e.hub.mu.Unlock()
	// The DM's connection would be dropped as too slow by so many
	// snapshots at once, so it leaves first; the history is read directly.
	_ = dm.conn.Close(websocket.StatusNormalClosure, "")
	roller := newClient(cid, RoleDM, "", "", "")
	for i := range maxRolls + 5 {
		expr, err := dice.Parse(fmt.Sprintf("d20+%d", i))
		if err != nil {
			t.Fatal(err)
		}
		if err := e.hub.roll(roller, expr, AudiencePrivate); err != nil {
			t.Fatal(err)
		}
	}
	e.hub.mu.Lock()
	rolls := e.hub.rooms[cid].rolls
	e.hub.mu.Unlock()
	if len(rolls) != maxRolls || rolls[0].Expression != "1d20 + 5" || rolls[maxRolls-1].Expression != fmt.Sprintf("1d20 + %d", maxRolls+4) {
		t.Fatalf("history: %d rolls from %s", len(rolls), rolls[0].Expression)
	}

	// A removed guest can no longer roll.
	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid+"/guests/"+grogID, alice, ""); code != 204 {
		t.Fatalf("remove: %d", code)
	}
	if code := grog.closedWith(); code != CloseRemoved {
		t.Fatalf("removed guest's connection: %d", code)
	}
}
