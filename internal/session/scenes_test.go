package session

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// upload adds a w×h PNG to the DM's library and returns its ID.
func (e *env) upload(dm, name string, w, h int) string {
	e.t.Helper()
	var img bytes.Buffer
	if err := png.Encode(&img, image.NewGray(image.Rect(0, 0, w, h))); err != nil {
		e.t.Fatal(err)
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("kind", "map")
	_ = mw.WriteField("name", name)
	fw, _ := mw.CreateFormFile("file", name+".png")
	_, _ = fw.Write(img.Bytes())
	_ = mw.Close()
	req, _ := http.NewRequestWithContext(e.t.Context(), "POST", e.url+"/api/assets", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Cookie", dm)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 201 {
		e.t.Fatalf("upload: %d %s", resp.StatusCode, b)
	}
	var a struct{ ID string }
	_ = json.Unmarshal(b, &a)
	return a.ID
}

func (e *env) createScene(dm, campaignID, assetID, name string) string {
	e.t.Helper()
	code, b, _ := e.call("POST", "/api/campaigns/"+campaignID+"/scenes", dm, fmt.Sprintf(`{"assetId":%q,"name":%q}`, assetID, name))
	if code != 201 {
		e.t.Fatalf("create scene: %d %s", code, b)
	}
	var sc struct{ ID string }
	_ = json.Unmarshal(b, &sc)
	return sc.ID
}

func (e *env) fileStatus(cookie, campaignID, assetID string) int {
	e.t.Helper()
	code, _, _ := e.call("GET", "/api/campaigns/"+campaignID+"/assets/"+assetID+"/file", cookie, "")
	return code
}

func (c *ws) share(sceneID, requestID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"type":%q,"requestId":%q,"sceneId":%q}`, CmdShareScene, requestID, sceneID))
	return c.reply(requestID)
}

func sharedID(s State) string {
	if s.Scene == nil {
		return ""
	}
	return s.Scene.ID
}

func TestSharingAMapAndWhoCanFetchIt(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "Curse of the Mists")
	mapID := e.upload(alice, "Old Mill", 300, 200)
	privateID := e.upload(alice, "Secret lair", 10, 10)
	sceneID := e.createScene(alice, cid, mapID, "Mill, ground floor")
	grogCookie, grogID := e.join(e.invite(alice, cid), "Grog")

	dm := e.mustDial(cid, alice)
	dm.waitFor("dm", func(State) bool { return true })
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("waiting", func(s State) bool { return !s.You.Admitted })

	// Shared before the session starts: the DM sees it, the waiting guest
	// learns nothing and cannot fetch the image.
	if r := dm.share(sceneID, "s1"); r["type"] != MsgResult {
		t.Fatalf("share: %v", r)
	}
	// The snapshot arrives before the result.
	s := dm.last
	if sharedID(s) != sceneID || s.Scene.Name != "Mill, ground floor" || s.Scene.Map.AssetID != mapID || s.Scene.Map.Width != 300 || s.Scene.Map.Height != 200 {
		t.Fatalf("shared scene: %+v", s.Scene)
	}
	if code := e.fileStatus(grogCookie, cid, mapID); code != 404 {
		t.Fatalf("waiting guest fetched the map: %d", code)
	}

	dm.command(CmdStartSession, "start")
	s = grog.waitFor("guest sees map", func(s State) bool { return s.You.Admitted && s.Scene != nil })
	if s.Scene.ID != sceneID || s.Scene.Map != (struct {
		AssetID string `json:"assetId"`
		Width   int    `json:"width"`
		Height  int    `json:"height"`
	}{mapID, 300, 200}) {
		t.Fatalf("guest scene: %+v", s.Scene)
	}
	for _, raw := range grog.raw {
		if strings.Contains(raw, mapID) && !strings.Contains(raw, `"admitted":true`) {
			t.Fatalf("waiting guest learned the map: %s", raw)
		}
	}

	// The guest may fetch the shared map and nothing else.
	code, body, _ := e.call("GET", "/api/campaigns/"+cid+"/assets/"+mapID+"/file", grogCookie, "")
	if code != 200 || !bytes.HasPrefix(body, []byte("\x89PNG")) {
		t.Fatalf("guest map fetch: %d", code)
	}
	for _, id := range []string{privateID, "aaaaaaaaaaaaaaaaaaaaaaaaaa", "../../etc/passwd", sceneID} {
		if code := e.fileStatus(grogCookie, cid, id); code != 404 {
			t.Fatalf("guest fetched %q: %d", id, code)
		}
	}
	// The library route stays DM-only.
	if code, _, _ := e.call("GET", "/api/assets/"+mapID+"/file", grogCookie, ""); code != 401 {
		t.Fatalf("guest used the library route: %d", code)
	}
	// The DM may fetch any of their images through the campaign.
	if code := e.fileStatus(alice, cid, privateID); code != 200 {
		t.Fatalf("dm fetch: %d", code)
	}

	// Renaming updates what everyone sees.
	if code, b, _ := e.call("PATCH", "/api/campaigns/"+cid+"/scenes/"+sceneID, alice, `{"name":"Mill, cellar"}`); code != 200 {
		t.Fatalf("rename: %d %s", code, b)
	}
	grog.waitFor("renamed", func(s State) bool { return s.Scene != nil && s.Scene.Name == "Mill, cellar" })

	// Stopping ends access.
	dm.command(CmdStopSharing, "stop")
	grog.waitFor("map hidden", func(s State) bool { return s.Scene == nil })
	if code := e.fileStatus(grogCookie, cid, mapID); code != 404 {
		t.Fatalf("fetch after stop: %d", code)
	}

	// A shared map's image cannot be deleted while a scene uses it; deleting
	// the scene stops sharing it.
	dm.share(sceneID, "s2")
	grog.waitFor("shared again", func(s State) bool { return sharedID(s) == sceneID })
	if code, b, _ := e.call("DELETE", "/api/assets/"+mapID, alice, ""); code != 409 || !strings.Contains(string(b), "asset_in_use") {
		t.Fatalf("delete used image: %d %s", code, b)
	}
	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid+"/scenes/"+sceneID, alice, ""); code != 204 {
		t.Fatalf("delete scene: %d", code)
	}
	grog.waitFor("deleted scene hidden", func(s State) bool { return s.Scene == nil })
	if code := e.fileStatus(grogCookie, cid, mapID); code != 404 {
		t.Fatalf("fetch after scene deleted: %d", code)
	}
	if code, _, _ := e.call("DELETE", "/api/assets/"+mapID, alice, ""); code != 204 {
		t.Fatalf("delete unused image: %d", code)
	}

	// Ending the session stops sharing.
	other := e.createScene(alice, cid, privateID, "Lair")
	dm.share(other, "s3")
	grog.waitFor("lair", func(s State) bool { return sharedID(s) == other })

	// A removed guest loses access at once.
	if code := e.fileStatus(grogCookie, cid, privateID); code != 200 {
		t.Fatalf("guest fetch of shared lair: %d", code)
	}
	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid+"/guests/"+grogID, alice, ""); code != 204 {
		t.Fatalf("remove guest: %d", code)
	}
	if code := e.fileStatus(grogCookie, cid, privateID); code != 404 {
		t.Fatalf("removed guest fetched the map: %d", code)
	}
	dm.command(CmdEndSession, "end")
	if s := dm.last; s.Session.Live || s.Scene != nil {
		t.Fatalf("after end: %+v", s)
	}
}

func TestSceneCommandsAreChecked(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "Mine")
	sceneID := e.createScene(alice, cid, e.upload(alice, "Map", 20, 20), "Map")
	bobCampaign := e.createCampaign(bob, "Bob's")
	bobScene := e.createScene(bob, bobCampaign, e.upload(bob, "Bob map", 20, 20), "Bob map")
	grogCookie, _ := e.join(e.invite(alice, cid), "Grog")

	dm := e.mustDial(cid, alice)
	dm.command(CmdStartSession, "start")
	grog := e.mustDial(cid, grogCookie)
	grog.waitFor("admitted", func(s State) bool { return s.You.Admitted })

	check := func(c *ws, msg, requestID, code string) {
		t.Helper()
		c.send(msg)
		if r := c.reply(requestID); r["code"] != code {
			t.Fatalf("%s: got %v, want %s", msg, r, code)
		}
	}
	check(grog, `{"type":"shareScene","requestId":"g1","sceneId":"`+sceneID+`"}`, "g1", "forbidden")
	check(grog, `{"type":"stopSharing","requestId":"g2"}`, "g2", "forbidden")
	check(dm, `{"type":"shareScene","requestId":"d1","sceneId":"`+bobScene+`"}`, "d1", "not_found")
	check(dm, `{"type":"shareScene","requestId":"d2","sceneId":"nope"}`, "d2", "not_found")
	check(dm, `{"type":"shareScene","requestId":"d3"}`, "d3", "invalid_message")
	check(dm, `{"type":"startSession","requestId":"d4","sceneId":"`+sceneID+`"}`, "d4", "invalid_message")
	if s := dm.last; s.Scene != nil {
		t.Fatalf("scene shared by a rejected command: %+v", s.Scene)
	}
	// Bob cannot fetch Alice's images through her campaign.
	if code := e.fileStatus(bob, cid, e.upload(alice, "Other", 5, 5)); code != 404 {
		t.Fatalf("other DM fetched: %d", code)
	}
}

func TestSceneAPIIsPrivateToTheCampaignOwner(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "Mine")
	aliceMap := e.upload(alice, "Alice map", 20, 20)
	bobMap := e.upload(bob, "Bob map", 20, 20)
	first := e.createScene(alice, cid, aliceMap, "First")
	second := e.createScene(alice, cid, aliceMap, "Second") // one image, two scenes

	code, b, _ := e.call("GET", "/api/campaigns/"+cid+"/scenes", alice, "")
	var list struct {
		Scenes []struct {
			ID   string
			Name string
			Map  struct{ AssetID string }
		}
	}
	_ = json.Unmarshal(b, &list)
	if code != 200 || len(list.Scenes) != 2 || list.Scenes[0].ID != first || list.Scenes[1].ID != second || list.Scenes[0].Map.AssetID != aliceMap {
		t.Fatalf("list: %d %s", code, b)
	}
	if strings.Contains(strings.ToLower(string(b)), `"dmid"`) {
		t.Fatalf("scene JSON exposes the owner: %s", b)
	}

	for _, req := range []struct{ method, path, body string }{
		{"GET", "/api/campaigns/" + cid + "/scenes", ""},
		{"POST", "/api/campaigns/" + cid + "/scenes", `{"assetId":"` + bobMap + `","name":"x"}`},
		{"PATCH", "/api/campaigns/" + cid + "/scenes/" + first, `{"name":"x"}`},
		{"DELETE", "/api/campaigns/" + cid + "/scenes/" + first, ""},
	} {
		if code, _, _ := e.call(req.method, req.path, bob, req.body); code != 404 {
			t.Fatalf("bob %s %s: %d", req.method, req.path, code)
		}
		if code, _, _ := e.call(req.method, req.path, "", req.body); code != 401 {
			t.Fatalf("anonymous %s %s: %d", req.method, req.path, code)
		}
	}

	for _, c := range []struct {
		body string
		want int
		code string
	}{
		{`{"assetId":"` + bobMap + `","name":"Stolen"}`, 422, "invalid_asset"},
		{`{"assetId":"../x","name":"Bad"}`, 422, "invalid_asset"},
		{`{"assetId":"` + aliceMap + `","name":"   "}`, 422, "invalid_name"},
		{`{"assetId":"` + aliceMap + `","name":"` + strings.Repeat("x", 81) + `"}`, 422, "invalid_name"},
		{`{"assetId":"` + aliceMap + `"}`, 422, "invalid_name"},
		{`{"assetId":"` + aliceMap + `","name":"x","extra":1}`, 400, "invalid_json"},
	} {
		code, b, _ := e.call("POST", "/api/campaigns/"+cid+"/scenes", alice, c.body)
		if code != c.want || !strings.Contains(string(b), c.code) {
			t.Fatalf("%s: %d %s", c.body, code, b)
		}
	}

	// Deleting the campaign deletes its scenes, freeing the image.
	if code, _, _ := e.call("DELETE", "/api/assets/"+aliceMap, alice, ""); code != 409 {
		t.Fatalf("delete used image: %d", code)
	}
	if code, _, _ := e.call("DELETE", "/api/campaigns/"+cid, alice, ""); code != 204 {
		t.Fatalf("delete campaign: %d", code)
	}
	if code, _, _ := e.call("DELETE", "/api/assets/"+aliceMap, alice, ""); code != 204 {
		t.Fatalf("delete freed image: %d", code)
	}
}

// waitEmpty waits until nobody is connected to the campaign.
func (e *env) waitEmpty(campaignID string) {
	e.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		e.hub.mu.Lock()
		r := e.hub.rooms[campaignID]
		empty := r == nil || len(r.clients) == 0
		e.hub.mu.Unlock()
		if empty {
			return
		}
		if time.Now().After(deadline) {
			e.t.Fatal("connections did not close")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A scene (or image) shown before the session survives the DM moving between
// pages, when for a moment nobody is connected.
func TestShownBeforeTheSessionSurvivesDisconnecting(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	sid := e.createScene(alice, cid, e.upload(alice, "Map", 40, 30), "Map")
	portrait := e.upload(alice, "Portrait", 8, 8)

	prep := e.mustDial(cid, alice)
	prep.waitFor("dm", func(State) bool { return true })
	prep.share(sid, "share")
	prep.present(portrait, "present")
	_ = prep.conn.Close(websocket.StatusNormalClosure, "")
	e.waitEmpty(cid)

	table := e.mustDial(cid, alice)
	s := table.waitFor("dm again", func(State) bool { return true })
	if sharedID(s) != sid || presentedID(s) != portrait {
		t.Fatalf("after reconnecting: scene %q, presentation %+v", sharedID(s), s.Presentation)
	}

	// Once nothing is shown, an empty room is dropped as before, whether the
	// DM stops showing things or deletes them while nobody is connected.
	table.command(CmdStopPresenting, "stop-image")
	_ = table.conn.Close(websocket.StatusNormalClosure, "")
	e.waitEmpty(cid)
	if !e.roomKept(cid) {
		t.Fatal("the room was dropped while a scene was still shown")
	}
	if code, b, _ := e.call("DELETE", "/api/campaigns/"+cid+"/scenes/"+sid, alice, ""); code != 204 {
		t.Fatalf("delete scene: %d %s", code, b)
	}
	if e.roomKept(cid) {
		t.Fatal("an empty room with nothing shown was kept")
	}
}

func (e *env) roomKept(campaignID string) bool {
	e.hub.mu.Lock()
	defer e.hub.mu.Unlock()
	_, ok := e.hub.rooms[campaignID]
	return ok
}
