package session

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/chryzmo/gaming-table/internal/asset"
)

// libraryUses returns each of the DM's images' uses from the library list.
func (e *env) libraryUses(dm string) map[string][]asset.Use {
	e.t.Helper()
	code, b, _ := e.call("GET", "/api/assets", dm, "")
	var l asset.ListResponse
	if code != 200 || json.Unmarshal(b, &l) != nil {
		e.t.Fatalf("list assets: %d %s", code, b)
	}
	out := map[string][]asset.Use{}
	for _, a := range l.Assets {
		if a.Uses == nil {
			e.t.Fatalf("%s: uses is null: %s", a.Name, b)
		}
		out[a.ID] = a.Uses
	}
	return out
}

// One image in several scenes and campaigns: the library says where it is
// used, deleting it names those scenes, and the scenes share nothing else.
func TestReusedImages(t *testing.T) {
	e := newEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cave := e.upload(alice, "Cave", 400, 300)
	wolf := e.upload(alice, "Wolf", 16, 16)
	spare := e.upload(alice, "Spare", 16, 16)
	barrow := e.createCampaign(alice, "Barrow")
	abbey := e.createCampaign(alice, "Abbey")
	tomb := e.createScene(alice, barrow, cave, "Tomb")
	hall := e.createScene(alice, abbey, cave, "Hall")
	crypt := e.createScene(alice, abbey, cave, "Crypt")
	art := `{"label":"Wolf","color":"gray","x":50,"y":50,"size":20,"assetId":"` + wolf + `"}`
	e.createToken(alice, abbey, crypt, art)
	e.createToken(alice, abbey, crypt, art)
	e.createToken(alice, barrow, tomb, art)
	// A token can show the scene's own map too.
	e.createToken(alice, barrow, tomb, `{"label":"Cave","color":"gray","x":60,"y":60,"size":20,"assetId":"`+cave+`"}`)

	uses := e.libraryUses(alice)
	want := map[string][]asset.Use{
		cave: {
			{CampaignID: abbey, CampaignName: "Abbey", SceneID: crypt, SceneName: "Crypt", Map: true},
			{CampaignID: abbey, CampaignName: "Abbey", SceneID: hall, SceneName: "Hall", Map: true},
			{CampaignID: barrow, CampaignName: "Barrow", SceneID: tomb, SceneName: "Tomb", Map: true, Tokens: 1},
		},
		wolf: {
			{CampaignID: abbey, CampaignName: "Abbey", SceneID: crypt, SceneName: "Crypt", Tokens: 2},
			{CampaignID: barrow, CampaignName: "Barrow", SceneID: tomb, SceneName: "Tomb", Tokens: 1},
		},
		spare: {},
	}
	for id, w := range want {
		if g, _ := json.Marshal(uses[id]); string(g) != mustJSON(t, w) {
			t.Errorf("uses of %s:\n got %s\nwant %s", id, g, mustJSON(t, w))
		}
	}
	// One image, and the reply to renaming it, carry its uses too.
	for _, r := range []struct{ method, body string }{{"GET", ""}, {"PATCH", `{"kind":"token","name":"Grey wolf"}`}} {
		code, b, _ := e.call(r.method, "/api/assets/"+wolf, alice, r.body)
		var a asset.Asset
		_ = json.Unmarshal(b, &a)
		if code != 200 || len(a.Uses) != 2 || a.Uses[0].SceneID != crypt {
			t.Fatalf("%s one image: %d %s", r.method, code, b)
		}
	}

	// Deleting a used image names what uses it.
	for _, c := range []struct{ id, message string }{
		{wolf, "“Crypt” in Abbey and 1 other scene use this image"},
		{cave, "“Crypt” in Abbey and 2 other scenes use this image"},
	} {
		code, b, _ := e.call("DELETE", "/api/assets/"+c.id, alice, "")
		var r asset.InUseResponse
		_ = json.Unmarshal(b, &r)
		if code != 409 || r.Error.Code != "asset_in_use" || !strings.Contains(r.Error.Message, c.message) ||
			mustJSON(t, r.Uses) != mustJSON(t, want[c.id]) {
			t.Fatalf("delete in use: %d %s", code, b)
		}
	}
	if code, b, _ := e.call("DELETE", "/api/assets/"+spare, alice, ""); code != 204 {
		t.Fatalf("delete unused: %d %s", code, b)
	}

	// Another DM learns nothing: not the image, nor where it is used.
	for _, m := range []string{"GET", "DELETE"} {
		if code, b, _ := e.call(m, "/api/assets/"+wolf, bob, ""); code != 404 || strings.Contains(string(b), "Abbey") {
			t.Fatalf("bob %s: %d %s", m, code, b)
		}
	}
	bobs := e.upload(bob, "Bob's", 16, 16)
	if u := e.libraryUses(bob); len(u) != 1 || len(u[bobs]) != 0 {
		t.Fatalf("bob's library: %+v", u)
	}

	// The scenes sharing a map share nothing else: tokens and visible area
	// belong to each scene.
	if code, b, _ := e.call("PUT", "/api/campaigns/"+abbey+"/scenes/"+crypt+"/visibility", alice,
		`{"x":0,"y":0,"width":100,"height":100}`); code != 200 {
		t.Fatalf("set visibility: %d %s", code, b)
	}
	e.invite(alice, abbey)
	dm := e.mustDial(abbey, alice)
	dm.command(CmdStartSession, "start")
	dm.share(hall, "share-hall")
	s := dm.last
	if sharedID(s) != hall || s.Scene.Visibility != nil || len(s.Scene.Tokens) != 0 {
		t.Fatalf("hall picked up crypt's state: %+v", s.Scene)
	}
	dm.share(crypt, "share-crypt")
	s = dm.last
	if sharedID(s) != crypt || s.Scene.Visibility == nil || len(s.Scene.Tokens) != 2 {
		t.Fatalf("crypt: %+v", s.Scene)
	}
	_, b, _ := e.call("GET", "/api/campaigns/"+barrow+"/scenes/"+tomb+"/tokens", alice, "")
	if strings.Count(string(b), `"id"`) != 2 {
		t.Fatalf("tomb tokens: %s", b)
	}
	_, b, _ = e.call("GET", "/api/campaigns/"+barrow+"/scenes", alice, "")
	if !strings.Contains(string(b), `"visibility":null`) {
		t.Fatalf("tomb visibility: %s", b)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
