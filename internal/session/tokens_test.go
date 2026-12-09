package session

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/chryzmo/gaming-table/internal/tabletop"
)

func (e *env) createToken(dm, campaignID, sceneID, body string) string {
	e.t.Helper()
	code, b, _ := e.call("POST", "/api/campaigns/"+campaignID+"/scenes/"+sceneID+"/tokens", dm, body)
	if code != 201 {
		e.t.Fatalf("create token %s: %d %s", body, code, b)
	}
	var t struct{ ID string }
	_ = json.Unmarshal(b, &t)
	return t.ID
}

func (e *env) patchToken(dm, campaignID, sceneID, tokenID, body string) {
	e.t.Helper()
	if code, b, _ := e.call("PATCH", "/api/campaigns/"+campaignID+"/scenes/"+sceneID+"/tokens/"+tokenID, dm, body); code != 200 {
		e.t.Fatalf("patch token %s: %d %s", body, code, b)
	}
}

func (c *ws) move(tokenID string, x, y float64, requestID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"type":"moveToken","requestId":%q,"tokenId":%q,"x":%g,"y":%g}`, requestID, tokenID, x, y))
	return c.reply(requestID)
}

func tokenIDs(s State) string {
	if s.Scene == nil {
		return ""
	}
	var ids []string
	for _, t := range s.Scene.Tokens {
		ids = append(ids, t.ID)
	}
	return strings.Join(ids, ",")
}

func findToken(s State, id string) *tabletop.Token {
	if s.Scene == nil {
		return nil
	}
	for i := range s.Scene.Tokens {
		if s.Scene.Tokens[i].ID == id {
			return &s.Scene.Tokens[i]
		}
	}
	return nil
}

func TestTokenAPIValidationAndIsolation(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "Mine")
	sid := e.createScene(alice, cid, e.upload(alice, "Map", 400, 300), "Map")
	bobImage := e.upload(bob, "Bob's", 10, 10)
	bobCampaign := e.createCampaign(bob, "Bob's")
	bobScene := e.createScene(bob, bobCampaign, bobImage, "Bob's")
	base := "/api/campaigns/" + cid + "/scenes/" + sid + "/tokens"

	wolf := e.createToken(alice, cid, sid, `{"label":"  Wolf ","color":"gray","x":10,"y":20,"size":30}`)
	// Edges of the map are on the map.
	e.createToken(alice, cid, sid, `{"label":"Edge","color":"red","x":400,"y":300,"size":400}`)
	e.createToken(alice, cid, sid, `{"label":"Origin","color":"red","x":0,"y":0,"size":4}`)

	code, b, _ := e.call("GET", base, alice, "")
	var list struct{ Tokens []tabletop.Token }
	_ = json.Unmarshal(b, &list)
	if code != 200 || len(list.Tokens) != 3 || list.Tokens[0].ID != wolf || list.Tokens[0].Label != "Wolf" ||
		list.Tokens[0].AssetID != nil || list.Tokens[0].Hidden {
		t.Fatalf("list: %d %s", code, b)
	}

	for _, c := range []struct {
		body, code string
		want       int
	}{
		{`{"label":"","color":"red","x":1,"y":1,"size":10}`, "invalid_label", 422},
		{`{"label":"` + strings.Repeat("x", 33) + `","color":"red","x":1,"y":1,"size":10}`, "invalid_label", 422},
		{`{"label":"a\u0007b","color":"red","x":1,"y":1,"size":10}`, "invalid_label", 422},
		{`{"label":"x","color":"#ff0000","x":1,"y":1,"size":10}`, "invalid_color", 422},
		{`{"label":"x","color":"red","x":400.5,"y":1,"size":10}`, "invalid_placement", 422},
		{`{"label":"x","color":"red","x":-1,"y":1,"size":10}`, "invalid_placement", 422},
		{`{"label":"x","color":"red","x":1,"y":301,"size":10}`, "invalid_placement", 422},
		{`{"label":"x","color":"red","x":1,"y":1,"size":3.9}`, "invalid_placement", 422},
		{`{"label":"x","color":"red","x":1,"y":1,"size":401}`, "invalid_placement", 422},
		{`{"label":"x","color":"red","x":1e999,"y":1,"size":10}`, "invalid_json", 400},
		{`{"label":"x","color":"red","x":"1","y":1,"size":10}`, "invalid_json", 400},
		{`{"label":"x","color":"red","x":1,"y":1,"size":10,"assetId":"` + bobImage + `"}`, "invalid_asset", 422},
		{`{"label":"x","color":"red","x":1,"y":1,"size":10,"owner":"me"}`, "invalid_json", 400},
	} {
		code, b, _ := e.call("POST", base, alice, c.body)
		if code != c.want || !strings.Contains(string(b), c.code) {
			t.Fatalf("%s: %d %s", c.body, code, b)
		}
	}
	// A partial edit keeps the rest; an edit that would leave the map fails.
	e.patchToken(alice, cid, sid, wolf, `{"hidden":true,"size":50}`)
	if code, b, _ := e.call("PATCH", base+"/"+wolf, alice, `{"x":999}`); code != 422 {
		t.Fatalf("patch off map: %d %s", code, b)
	}
	_, b, _ = e.call("GET", base, alice, "")
	_ = json.Unmarshal(b, &list)
	if w := list.Tokens[0]; !w.Hidden || w.Size != 50 || w.X != 10 || w.Label != "Wolf" {
		t.Fatalf("after patch: %+v", w)
	}

	// Nobody else can see or touch them, including through another scene.
	for _, req := range []struct{ method, path, body string }{
		{"GET", base, ""},
		{"POST", base, `{"label":"x","color":"red","x":1,"y":1,"size":10}`},
		{"PATCH", base + "/" + wolf, `{"label":"x"}`},
		{"DELETE", base + "/" + wolf, ""},
	} {
		if code, _, _ := e.call(req.method, req.path, bob, req.body); code != 404 {
			t.Fatalf("bob %s %s: %d", req.method, req.path, code)
		}
		if code, _, _ := e.call(req.method, req.path, "", req.body); code != 401 {
			t.Fatalf("anonymous %s %s: %d", req.method, req.path, code)
		}
	}
	for _, path := range []string{
		"/api/campaigns/" + cid + "/scenes/" + bobScene + "/tokens",
		"/api/campaigns/" + bobCampaign + "/scenes/" + sid + "/tokens",
	} {
		if code, _, _ := e.call("GET", path, alice, ""); code != 404 {
			t.Fatalf("alice %s: %d", path, code)
		}
	}
	if code, _, _ := e.call("PATCH", "/api/campaigns/"+bobCampaign+"/scenes/"+bobScene+"/tokens/"+wolf, bob, `{"label":"mine"}`); code != 404 {
		t.Fatalf("bob edited alice's token through his scene: %d", code)
	}

	// Limit per scene.
	for i := 3; i < tabletop.MaxTokensPerScene; i++ {
		e.createToken(alice, cid, sid, `{"label":"t","color":"blue","x":1,"y":1,"size":10}`)
	}
	if code, b, _ := e.call("POST", base, alice, `{"label":"t","color":"blue","x":1,"y":1,"size":10}`); code != 409 || !strings.Contains(string(b), "limit_reached") {
		t.Fatalf("over limit: %d %s", code, b)
	}

	if code, _, _ := e.call("DELETE", base+"/"+wolf, alice, ""); code != 204 {
		t.Fatalf("delete: %d", code)
	}
	if code, _, _ := e.call("DELETE", base+"/"+wolf, alice, ""); code != 404 {
		t.Fatalf("delete again: %d", code)
	}
}

func TestTokensInTheLiveSession(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "Curse of the Mists")
	sid := e.createScene(alice, cid, e.upload(alice, "Mill", 400, 300), "Mill")
	wolfImage, lichImage := e.upload(alice, "Wolf art", 8, 8), e.upload(alice, "Lich art", 8, 8)
	wolf := e.createToken(alice, cid, sid, `{"label":"Wolf","color":"gray","x":100,"y":100,"size":40,"assetId":"`+wolfImage+`"}`)
	lich := e.createToken(alice, cid, sid, `{"label":"The Lich Queen","color":"purple","x":200,"y":200,"size":60,"hidden":true,"assetId":"`+lichImage+`"}`)
	secret := e.invite(alice, cid)
	grogCookie, _ := e.join(secret, "Grog")
	pikeCookie, _ := e.join(secret, "Pike")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("waiting", func(s State) bool { return !s.You.Admitted })
	dm.share(sid, "share")
	if got := tokenIDs(dm.last); got != wolf+","+lich {
		t.Fatalf("dm tokens: %q", got)
	}
	// Not admitted yet: no moving.
	if r := grog.move(wolf, 1, 1, "early"); r["code"] != "not_found" {
		t.Fatalf("waiting guest moved a token: %v", r)
	}

	dm.command(CmdStartSession, "start")
	s := grog.waitFor("tokens", func(s State) bool { return s.Scene != nil })
	if tokenIDs(s) != wolf {
		t.Fatalf("guest tokens: %q", tokenIDs(s))
	}
	pike := e.mustDial(cid, pikeCookie)
	pike.waitFor("pike", func(s State) bool { return s.Scene != nil })

	// Images: the visible token's, never the hidden one's.
	if code := e.fileStatus(grogCookie, cid, wolfImage); code != 200 {
		t.Fatalf("visible token image: %d", code)
	}
	if code := e.fileStatus(grogCookie, cid, lichImage); code != 404 {
		t.Fatalf("hidden token image: %d", code)
	}

	// A player moves a visible token; everyone sees the final position and
	// it is stored.
	if r := grog.move(wolf, 150.5, 120, "m1"); r["type"] != MsgResult {
		t.Fatalf("move: %v", r)
	}
	pike.waitFor("moved", func(s State) bool {
		w := findToken(s, wolf)
		return w != nil && w.X == 150.5 && w.Y == 120
	})
	_, b, _ := e.call("GET", "/api/campaigns/"+cid+"/scenes/"+sid+"/tokens", alice, "")
	if !strings.Contains(string(b), `"x":150.5`) {
		t.Fatalf("move not stored: %s", b)
	}

	// Rejected moves.
	if r := grog.move(lich, 10, 10, "m2"); r["code"] != "not_found" {
		t.Fatalf("guest moved hidden token: %v", r)
	}
	if r := grog.move("aaaaaaaaaaaaaaaaaaaaaaaaaa", 10, 10, "m3"); r["code"] != "not_found" {
		t.Fatalf("unknown token: %v", r)
	}
	for i, pos := range [][2]float64{{-1, 10}, {401, 10}, {10, 300.01}} {
		id := fmt.Sprintf("bad%d", i)
		if r := grog.move(wolf, pos[0], pos[1], id); r["code"] != "invalid_position" {
			t.Fatalf("move to %v: %v", pos, r)
		}
	}
	// Not parsable: the error has no requestId.
	grog.send(`{"type":"moveToken","requestId":"v0","tokenId":"` + wolf + `","x":"1","y":1}`)
	if r := grog.reply(""); r["code"] != "invalid_message" {
		t.Fatalf("string coordinate: %v", r)
	}
	for i, msg := range []string{
		`{"type":"moveToken","requestId":"v1","tokenId":"` + wolf + `","x":1}`,
		`{"type":"moveToken","requestId":"v2","y":1,"x":1}`,
		`{"type":"startSession","requestId":"v3","x":1,"y":1}`,
		`{"type":"getSnapshot","requestId":"v4","tokenId":"` + wolf + `"}`,
	} {
		grog.send(msg)
		if r := grog.reply(fmt.Sprintf("v%d", i+1)); r["code"] != "invalid_message" {
			t.Fatalf("%s: %v", msg, r)
		}
	}
	if w := findToken(grog.last, wolf); w == nil || w.X != 150.5 {
		t.Fatalf("rejected moves changed state: %+v", w)
	}

	// The DM moves hidden tokens too.
	if r := dm.move(lich, 300, 50, "dm1"); r["type"] != MsgResult {
		t.Fatalf("dm move: %v", r)
	}

	// Concurrent moves of one token: everyone converges on the last one.
	grog.send(`{"type":"moveToken","requestId":"c1","tokenId":"` + wolf + `","x":10,"y":10}`)
	pike.send(`{"type":"moveToken","requestId":"c2","tokenId":"` + wolf + `","x":20,"y":20}`)
	grog.reply("c1")
	pike.reply("c2")
	grog.send(`{"type":"getSnapshot","requestId":"g"}`)
	pike.send(`{"type":"getSnapshot","requestId":"g"}`)
	grog.reply("g")
	pike.reply("g")
	gw, pw := findToken(grog.last, wolf), findToken(pike.last, wolf)
	if gw == nil || pw == nil || gw.X != pw.X || (gw.X != 10 && gw.X != 20) {
		t.Fatalf("diverged: %+v %+v", gw, pw)
	}

	// Hiding a token removes it from players and ends access to its image;
	// revealing it does the opposite.
	e.patchToken(alice, cid, sid, wolf, `{"hidden":true}`)
	grog.waitFor("wolf hidden", func(s State) bool { return findToken(s, wolf) == nil })
	if code := e.fileStatus(grogCookie, cid, wolfImage); code != 404 {
		t.Fatalf("hidden wolf image: %d", code)
	}
	e.patchToken(alice, cid, sid, lich, `{"hidden":false,"label":"Lich"}`)
	s = grog.waitFor("lich revealed", func(s State) bool { return findToken(s, lich) != nil })
	if l := findToken(s, lich); l.Label != "Lich" || l.X != 300 || l.Y != 50 {
		t.Fatalf("revealed lich: %+v", l)
	}
	if code := e.fileStatus(grogCookie, cid, lichImage); code != 200 {
		t.Fatalf("revealed lich image: %d", code)
	}

	// Nothing about the hidden wolf or the lich before its reveal reached a
	// player: not its ID, name or image.
	for _, raw := range grog.raw {
		if strings.Contains(raw, "Lich Queen") || (strings.Contains(raw, lich) && !strings.Contains(raw, `"label":"Lich"`)) {
			t.Fatalf("hidden token leaked: %s", raw)
		}
		if strings.Contains(raw, lichImage) && !strings.Contains(raw, `"label":"Lich"`) {
			t.Fatalf("hidden token image leaked: %s", raw)
		}
	}

	// Added and removed tokens reach everyone; an image in use cannot be
	// deleted.
	goblin := e.createToken(alice, cid, sid, `{"label":"Goblin","color":"green","x":5,"y":5,"size":20}`)
	pike.waitFor("goblin", func(s State) bool { return findToken(s, goblin) != nil })
	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid+"/scenes/"+sid+"/tokens/"+goblin, alice, ""); code != 204 {
		t.Fatalf("delete goblin: %d", code)
	}
	pike.waitFor("goblin gone", func(s State) bool { return findToken(s, goblin) == nil })
	if code, _, _ := e.call("DELETE", "/api/assets/"+lichImage, alice, ""); code != 409 {
		t.Fatalf("delete token image: %d", code)
	}

	// Without a shared scene there is nothing to move.
	dm.command(CmdStopSharing, "stop")
	grog.waitFor("unshared", func(s State) bool { return s.Scene == nil })
	if r := grog.move(lich, 1, 1, "after"); r["code"] != "not_found" {
		t.Fatalf("move after stop: %v", r)
	}
}

func TestStarterArtTokens(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "Mine")
	mapID := e.upload(alice, "Map", 400, 300)
	sid := e.createScene(alice, cid, mapID, "Map")
	base := "/api/campaigns/" + cid + "/scenes/" + sid + "/tokens"

	dragon := e.createToken(alice, cid, sid, `{"label":"Dragon","color":"purple","x":100,"y":100,"size":40,"art":"dragon"}`)
	ghost := e.createToken(alice, cid, sid, `{"label":"Ghost","color":"gray","x":50,"y":50,"size":40,"art":"ghost","hidden":true}`)
	plain := e.createToken(alice, cid, sid, `{"label":"Plain","color":"red","x":10,"y":10,"size":40,"art":""}`)

	_, b, _ := e.call("GET", base, alice, "")
	var list struct{ Tokens []tabletop.Token }
	_ = json.Unmarshal(b, &list)
	if len(list.Tokens) != 3 || list.Tokens[0].Art == nil || *list.Tokens[0].Art != "dragon" ||
		list.Tokens[0].AssetID != nil || list.Tokens[2].Art != nil {
		t.Fatalf("list: %s", b)
	}
	if !strings.Contains(string(b), `"art":null`) {
		t.Fatalf("tokens without art must say so explicitly: %s", b)
	}

	for _, body := range []string{
		`{"label":"x","color":"red","x":1,"y":1,"size":10,"art":"dragons"}`,
		`{"label":"x","color":"red","x":1,"y":1,"size":10,"art":"Dragon"}`,
		`{"label":"x","color":"red","x":1,"y":1,"size":10,"art":"../favicon"}`,
		`{"label":"x","color":"red","x":1,"y":1,"size":10,"art":"dragon.svg"}`,
		// Starter art and an image are exclusive, even the DM's own image.
		`{"label":"x","color":"red","x":1,"y":1,"size":10,"art":"dragon","assetId":"` + mapID + `"}`,
	} {
		if code, b, _ := e.call("POST", base, alice, body); code != 422 || !strings.Contains(string(b), "invalid_art") {
			t.Fatalf("%s: %d %s", body, code, b)
		}
	}
	// Art is fixed at creation, like the image.
	if code, b, _ := e.call("PATCH", base+"/"+dragon, alice, `{"art":"ghost"}`); code != 400 {
		t.Fatalf("patch art: %d %s", code, b)
	}

	// Players receive the visible tokens' art, and nothing of hidden ones.
	secret := e.invite(alice, cid)
	grogCookie, _ := e.join(secret, "Grog")
	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("waiting", func(s State) bool { return !s.You.Admitted })
	dm.share(sid, "share")
	dm.command(CmdStartSession, "start")
	s := grog.waitFor("tokens", func(s State) bool { return s.Scene != nil })
	if tokenIDs(s) != dragon+","+plain {
		t.Fatalf("guest tokens: %q (hidden %s)", tokenIDs(s), ghost)
	}
	if d := findToken(s, dragon); d.Art == nil || *d.Art != "dragon" {
		t.Fatalf("guest art: %+v", d)
	}
	for _, tk := range s.Scene.Tokens {
		if tk.Art != nil && *tk.Art == "ghost" {
			t.Fatal("hidden token's art reached a guest")
		}
	}
}
