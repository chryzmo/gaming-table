package session

import (
	"fmt"
	"strings"
	"testing"
)

func (c *ws) present(assetID, requestID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"type":%q,"requestId":%q,"assetId":%q}`, CmdPresent, requestID, assetID))
	return c.reply(requestID)
}

func presentedID(s State) string {
	if s.Presentation == nil {
		return ""
	}
	return s.Presentation.AssetID
}

func TestPresentation(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "Curse of the Lich")
	otherCampaign := e.createCampaign(alice, "Another table")
	portrait := e.upload(alice, "Portrait of the secret lich", 30, 40)
	worldMap := e.upload(alice, "World map", 60, 20)
	unshown := e.upload(alice, "Unshown", 8, 8)
	bobsImage := e.upload(bob, "Bob's art", 8, 8)
	sid := e.createScene(alice, cid, e.upload(alice, "Crypt", 400, 300), "Crypt")
	grogCookie, _ := e.join(e.invite(alice, cid), "Grog")
	vexCookie, _ := e.join(e.invite(alice, otherCampaign), "Vex")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })

	// Presented before the session starts: waiting guests learn nothing and
	// cannot fetch it.
	if r := dm.present(portrait, "p1"); r["type"] != MsgResult {
		t.Fatalf("present: %v", r)
	}
	grog := e.mustDial(cid, grogCookie)
	if s := grog.waitFor("waiting", func(State) bool { return true }); s.Presentation != nil {
		t.Fatalf("waiting guest got a presentation: %+v", s.Presentation)
	}
	if code := e.fileStatus(grogCookie, cid, portrait); code != 404 {
		t.Fatalf("waiting guest fetched the image: %d", code)
	}

	// Once admitted they get it, without its library name, and may fetch it
	// and nothing else of the DM's.
	dm.share(sid, "share")
	dm.command(CmdStartSession, "start")
	s := grog.waitFor("presented", func(s State) bool { return s.Presentation != nil && s.Scene != nil })
	if *s.Presentation != (Presentation{AssetID: portrait, Width: 30, Height: 40}) {
		t.Fatalf("presentation: %+v", s.Presentation)
	}
	if strings.Contains(strings.Join(grog.raw, ""), "secret lich") {
		t.Fatal("the image's library name reached the guest")
	}
	if code := e.fileStatus(grogCookie, cid, portrait); code != 200 {
		t.Fatalf("presented image: %d", code)
	}
	if code := e.fileStatus(grogCookie, cid, unshown); code != 404 {
		t.Fatalf("unshown image: %d", code)
	}
	// Not through another campaign, live or not.
	vexDM := e.mustDial(otherCampaign, alice)
	vexDM.command(CmdStartSession, "start2")
	vex := e.mustDial(otherCampaign, vexCookie)
	if s := vex.waitFor("other campaign", func(s State) bool { return s.You.Admitted }); s.Presentation != nil {
		t.Fatalf("other campaign got the presentation: %+v", s.Presentation)
	}
	if code := e.fileStatus(vexCookie, otherCampaign, portrait); code != 404 {
		t.Fatalf("other campaign's guest fetched it: %d", code)
	}
	if code := e.fileStatus(vexCookie, cid, portrait); code != 404 {
		t.Fatalf("other campaign's guest fetched it through this one: %d", code)
	}

	// Presenting another image replaces it; the first is no longer fetchable.
	dm.present(worldMap, "p2")
	grog.waitFor("replaced", func(s State) bool { return presentedID(s) == worldMap })
	if code := e.fileStatus(grogCookie, cid, portrait); code != 404 {
		t.Fatalf("replaced image: %d", code)
	}

	// Checked commands.
	for i, c := range []struct {
		who  *ws
		msg  string
		code string
	}{
		{grog, `{"type":"present","requestId":"%s","assetId":"` + portrait + `"}`, "forbidden"},
		{grog, `{"type":"stopPresenting","requestId":"%s"}`, "forbidden"},
		{dm, `{"type":"present","requestId":"%s","assetId":"` + bobsImage + `"}`, "not_found"},
		{dm, `{"type":"present","requestId":"%s","assetId":"aaaaaaaaaaaaaaaaaaaaaaaaaa"}`, "not_found"},
		{dm, `{"type":"present","requestId":"%s"}`, "invalid_message"},
		{dm, `{"type":"stopPresenting","requestId":"%s","assetId":"` + portrait + `"}`, "invalid_message"},
		{dm, `{"type":"shareScene","requestId":"%s","sceneId":"` + sid + `","assetId":"` + portrait + `"}`, "invalid_message"},
	} {
		id := fmt.Sprintf("c%d", i)
		c.who.send(fmt.Sprintf(c.msg, id))
		if r := c.who.reply(id); r["code"] != c.code {
			t.Fatalf("%s: %v", c.msg, r)
		}
	}
	if code := e.fileStatus(grogCookie, cid, bobsImage); code != 404 {
		t.Fatalf("another DM's image: %d", code)
	}

	// Stopping ends it for everyone; the scene stays shared.
	if r := dm.command(CmdStopPresenting, "stop"); r["type"] != MsgResult {
		t.Fatalf("stop: %v", r)
	}
	if s := grog.waitFor("stopped", func(s State) bool { return s.Presentation == nil }); s.Scene == nil {
		t.Fatal("stopping the presentation stopped sharing the scene")
	}
	if code := e.fileStatus(grogCookie, cid, worldMap); code != 404 {
		t.Fatalf("image after stopping: %d", code)
	}
	if r := dm.command(CmdStopPresenting, "stop-again"); r["type"] != MsgResult {
		t.Fatalf("stop is idempotent: %v", r)
	}

	// Deleting the presented image from the library ends the presentation.
	dm.present(worldMap, "p3")
	grog.waitFor("presented again", func(s State) bool { return presentedID(s) == worldMap })
	if code, b, _ := e.call("DELETE", "/api/assets/"+worldMap, alice, ""); code != 204 {
		t.Fatalf("delete: %d %s", code, b)
	}
	grog.waitFor("deleted", func(s State) bool { return s.Presentation == nil })

	// Ending the session ends it; a new session starts without it.
	dm.present(portrait, "p4")
	grog.waitFor("presented for the end", func(s State) bool { return presentedID(s) == portrait })
	dm.command(CmdEndSession, "end")
	// The snapshot precedes the reply.
	if dm.last.Session.Live || dm.last.Presentation != nil {
		t.Fatalf("after ending: %+v", dm.last)
	}
	dm.command(CmdStartSession, "restart")
	if s := grog.waitFor("restarted", func(s State) bool { return s.You.Admitted }); s.Presentation != nil {
		t.Fatalf("presentation survived the session: %+v", s.Presentation)
	}
}
