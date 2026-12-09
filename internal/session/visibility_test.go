package session

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/chryzmo/gaming-table/internal/tabletop"
)

func (c *ws) setVisibility(sceneID, visibility, requestID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"type":%q,"requestId":%q,"sceneId":%q,"visibility":%s}`, CmdSetVisibility, requestID, sceneID, visibility))
	return c.reply(requestID)
}

func TestVisibilityAPI(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "Mine")
	sid := e.createScene(alice, cid, e.upload(alice, "Map", 400, 300), "Map")
	path := "/api/campaigns/" + cid + "/scenes/" + sid + "/visibility"

	// New and existing scenes reveal the whole map.
	_, b, _ := e.call("GET", "/api/campaigns/"+cid+"/scenes", alice, "")
	if !strings.Contains(string(b), `"visibility":null`) {
		t.Fatalf("new scene: %s", b)
	}

	code, b, _ := e.call("PUT", path, alice, `{"x":10,"y":20.5,"width":100,"height":50}`)
	var sc tabletop.Scene
	_ = json.Unmarshal(b, &sc)
	if code != 200 || sc.Visibility == nil || *sc.Visibility != (tabletop.Rect{X: 10, Y: 20.5, Width: 100, Height: 50}) {
		t.Fatalf("set: %d %s", code, b)
	}
	// Stored: the list shows it.
	_, b, _ = e.call("GET", "/api/campaigns/"+cid+"/scenes", alice, "")
	if !strings.Contains(string(b), `"visibility":{"x":10,"y":20.5,"width":100,"height":50}`) {
		t.Fatalf("list: %s", b)
	}
	// The whole map is a valid window, edges included.
	if code, b, _ := e.call("PUT", path, alice, `{"x":0,"y":0,"width":400,"height":300}`); code != 200 {
		t.Fatalf("whole map: %d %s", code, b)
	}

	for _, c := range []struct {
		body string
		want int
		code string
	}{
		{`{"x":-1,"y":0,"width":10,"height":10}`, 422, "invalid_visibility"},
		{`{"x":0,"y":0,"width":401,"height":10}`, 422, "invalid_visibility"},
		{`{"x":300.5,"y":0,"width":100,"height":10}`, 422, "invalid_visibility"},
		{`{"x":0,"y":0,"width":10,"height":0.5}`, 422, "invalid_visibility"},
		{`{"x":0,"y":0,"width":-10,"height":10}`, 422, "invalid_visibility"},
		{`{}`, 422, "invalid_visibility"},
		{`{"x":0,"y":0,"width":10,"height":1e999}`, 400, "invalid_json"},
		{`{"x":0,"y":0,"width":10,"height":"10"}`, 400, "invalid_json"},
		{`{"x":0,"y":0,"width":10,"height":10,"shape":"circle"}`, 400, "invalid_json"},
		{`null`, 422, "invalid_visibility"},
	} {
		code, b, _ := e.call("PUT", path, alice, c.body)
		if code != c.want || !strings.Contains(string(b), c.code) {
			t.Fatalf("%s: %d %s", c.body, code, b)
		}
	}

	// Revealing the whole map clears it.
	code, b, _ = e.call("DELETE", path, alice, "")
	if code != 200 || !strings.Contains(string(b), `"visibility":null`) {
		t.Fatalf("reveal all: %d %s", code, b)
	}

	// Nobody else can read or change it.
	for _, m := range []string{"PUT", "DELETE"} {
		if code, _, _ := e.call(m, path, bob, `{"x":0,"y":0,"width":10,"height":10}`); code != 404 {
			t.Fatalf("bob %s: %d", m, code)
		}
		if code, _, _ := e.call(m, path, "", `{"x":0,"y":0,"width":10,"height":10}`); code != 401 {
			t.Fatalf("anonymous %s: %d", m, code)
		}
	}
	if code, _, _ := e.call("PUT", "/api/campaigns/"+cid+"/scenes/aaaaaaaaaaaaaaaaaaaaaaaaaa/visibility", alice,
		`{"x":0,"y":0,"width":10,"height":10}`); code != 404 {
		t.Fatalf("unknown scene: %d", code)
	}
}

func TestVisibilityWindowFiltersWhatPlayersGet(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "Mines of Mourning")
	sid := e.createScene(alice, cid, e.upload(alice, "Mine", 400, 300), "Mine")
	other := e.createScene(alice, cid, e.upload(alice, "Other", 400, 300), "Other")
	wolfImage, batImage := e.upload(alice, "Wolf art", 8, 8), e.upload(alice, "Bat art", 8, 8)
	// Window: x 100-200, y 100-200.
	inside := e.createToken(alice, cid, sid, `{"label":"Wolf","color":"gray","x":150,"y":150,"size":20,"assetId":"`+wolfImage+`"}`)
	edge := e.createToken(alice, cid, sid, `{"label":"Edge Rat","color":"gray","x":200,"y":100,"size":20}`)
	outside := e.createToken(alice, cid, sid, `{"label":"Lurking Bat","color":"gray","x":300,"y":250,"size":20,"assetId":"`+batImage+`"}`)
	secret := e.invite(alice, cid)
	grogCookie, _ := e.join(secret, "Grog")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	dm.share(sid, "share")
	dm.command(CmdStartSession, "start")
	if r := dm.setVisibility(sid, `{"x":100,"y":100,"width":100,"height":100}`, "v1"); r["type"] != MsgResult {
		t.Fatalf("set visibility: %v", r)
	}
	grog := e.mustDial(cid, grogCookie)
	s := grog.waitFor("windowed", func(s State) bool { return s.Scene != nil && s.Scene.Visibility != nil })
	if *s.Scene.Visibility != (tabletop.Rect{X: 100, Y: 100, Width: 100, Height: 100}) {
		t.Fatalf("guest window: %+v", s.Scene.Visibility)
	}
	// Centres inside the window, edges included, reach the guest; the rest
	// do not, not even their IDs or names.
	if got := tokenIDs(s); got != inside+","+edge {
		t.Fatalf("guest tokens: %q", got)
	}
	if strings.Contains(strings.Join(grog.raw, ""), "Lurking Bat") || strings.Contains(strings.Join(grog.raw, ""), outside) {
		t.Fatal("a token outside the window reached the guest")
	}
	// The DM still gets everything, and the window.
	if s := dm.waitFor("dm window", func(s State) bool { return s.Scene != nil && s.Scene.Visibility != nil }); tokenIDs(s) != inside+","+edge+","+outside {
		t.Fatalf("dm tokens: %q", tokenIDs(s))
	}

	// Images: only for tokens the guest can see; the map stays fetchable
	// (concealment, not protection).
	if code := e.fileStatus(grogCookie, cid, wolfImage); code != 200 {
		t.Fatalf("visible token image: %d", code)
	}
	if code := e.fileStatus(grogCookie, cid, batImage); code != 404 {
		t.Fatalf("outside token image: %d", code)
	}

	// Guests move within the window only, and cannot move what they
	// cannot see.
	if r := grog.move(inside, 120, 180, "m1"); r["type"] != MsgResult {
		t.Fatalf("move inside: %v", r)
	}
	if r := grog.move(inside, 250, 150, "m2"); r["code"] != "invalid_position" {
		t.Fatalf("move out of the window: %v", r)
	}
	if r := grog.move(outside, 150, 150, "m3"); r["code"] != "not_found" {
		t.Fatalf("move unseen token: %v", r)
	}
	// The DM may move anything anywhere; a token moved out of the window
	// disappears for guests, and one moved in appears.
	if r := dm.move(inside, 350, 50, "m4"); r["type"] != MsgResult {
		t.Fatalf("dm move out: %v", r)
	}
	grog.waitFor("wolf gone", func(s State) bool { return findToken(s, inside) == nil })
	if code := e.fileStatus(grogCookie, cid, wolfImage); code != 404 {
		t.Fatalf("image of a token moved out: %d", code)
	}
	if r := dm.move(outside, 150, 150, "m5"); r["type"] != MsgResult {
		t.Fatalf("dm move in: %v", r)
	}
	grog.waitFor("bat in", func(s State) bool { return findToken(s, outside) != nil })

	// Moving the window hides what it no longer covers (no history).
	dm.setVisibility(sid, `{"x":0,"y":0,"width":50,"height":50}`, "v2")
	if s := grog.waitFor("moved window", func(s State) bool { return s.Scene.Visibility.X == 0 }); len(s.Scene.Tokens) != 0 {
		t.Fatalf("tokens after moving the window: %q", tokenIDs(s))
	}
	// Persisted, like every scene change.
	_, b, _ := e.call("GET", "/api/campaigns/"+cid+"/scenes", alice, "")
	if !strings.Contains(string(b), `"visibility":{"x":0,"y":0,"width":50,"height":50}`) {
		t.Fatalf("not stored: %s", b)
	}
	// A REST change to the shared scene reaches players too.
	if code, b, _ := e.call("DELETE", "/api/campaigns/"+cid+"/scenes/"+sid+"/visibility", alice, ""); code != 200 {
		t.Fatalf("reveal all: %d %s", code, b)
	}
	if s := grog.waitFor("revealed", func(s State) bool { return s.Scene.Visibility == nil }); len(s.Scene.Tokens) != 3 {
		t.Fatalf("tokens after reveal: %q", tokenIDs(s))
	}

	// Checked commands.
	for i, c := range []struct {
		who        *ws
		scene, vis string
		code       string
	}{
		{grog, sid, `null`, "forbidden"},
		{dm, other, `null`, "not_found"}, // not the shared scene
		{dm, sid, `{"x":0,"y":0,"width":500,"height":10}`, "invalid_visibility"},
		{dm, sid, `{"x":0,"y":0,"width":0,"height":10}`, "invalid_visibility"},
		{dm, sid, `{"x":0,"y":0,"width":10}`, "invalid_message"},
		{dm, sid, `{"x":0,"y":0,"width":10,"height":10,"z":1}`, "invalid_message"},
		{dm, sid, `"all"`, "invalid_message"},
	} {
		if r := c.who.setVisibility(c.scene, c.vis, fmt.Sprintf("c%d", i)); r["code"] != c.code {
			t.Fatalf("%s %s: %v", c.scene, c.vis, r)
		}
	}
	for i, msg := range []string{
		`{"type":"setVisibility","requestId":"x0","visibility":null}`,
		`{"type":"setVisibility","requestId":"x1","sceneId":"` + sid + `"}`,
		`{"type":"shareScene","requestId":"x2","sceneId":"` + sid + `","visibility":null}`,
	} {
		dm.send(msg)
		if r := dm.reply(fmt.Sprintf("x%d", i)); r["code"] != "invalid_message" {
			t.Fatalf("%s: %v", msg, r)
		}
	}
}
