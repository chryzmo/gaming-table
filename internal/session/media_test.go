package session

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chryzmo/gaming-table/internal/media"
)

var lkSecret = strings.Repeat("not-a-real-secret-", 2)

// fakeLiveKit records room API calls.
type fakeLiveKit struct {
	mu    sync.Mutex
	calls []string
	rooms []string
}

func (f *fakeLiveKit) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	method := strings.TrimPrefix(r.URL.Path, "/twirp/livekit.RoomService/")
	var in map[string]string
	_ = json.Unmarshal(body, &in)
	f.mu.Lock()
	defer f.mu.Unlock()
	switch method {
	case "ListRooms":
		out := `{"rooms":[`
		for i, n := range f.rooms {
			if i > 0 {
				out += ","
			}
			out += `{"name":"` + n + `"}`
		}
		_, _ = w.Write([]byte(out + `]}`))
		return
	case "DeleteRoom":
		f.calls = append(f.calls, "DeleteRoom "+in["room"])
	case "RemoveParticipant":
		f.calls = append(f.calls, "RemoveParticipant "+in["room"]+" "+in["identity"])
	}
	_, _ = w.Write([]byte(`{}`))
}

func (f *fakeLiveKit) take() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.calls
	f.calls = nil
	return out
}

type mediaEnv struct {
	*env
	lk   *media.Client
	fake *fakeLiveKit
}

func newMediaEnv(t *testing.T) *mediaEnv {
	fake := &fakeLiveKit{}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	lk := media.New("wss://livekit.example.com", srv.URL, "key", lkSecret)
	return &mediaEnv{env: newEnvWithMedia(t, lk), lk: lk, fake: fake}
}

// settle waits for background LiveKit calls.
func (e *mediaEnv) settle() []string {
	e.hub.background.Wait()
	return e.fake.take()
}

type tokenClaims struct {
	Sub      string `json:"sub"`
	Name     string `json:"name"`
	Exp      int64  `json:"exp"`
	Metadata string `json:"metadata"`
	Video    struct {
		Room              string   `json:"room"`
		RoomJoin          bool     `json:"roomJoin"`
		RoomAdmin         bool     `json:"roomAdmin"`
		CanPublishSources []string `json:"canPublishSources"`
	} `json:"video"`
}

func (e *mediaEnv) mediaToken(campaignID, cookie string) (int, MediaTokenResponse, tokenClaims, string) {
	e.t.Helper()
	code, b, _ := e.call("POST", "/api/campaigns/"+campaignID+"/media-token", cookie, "")
	var resp MediaTokenResponse
	var cl tokenClaims
	var errBody struct{ Error struct{ Code string } }
	_ = json.Unmarshal(b, &errBody)
	if code == 200 {
		if err := json.Unmarshal(b, &resp); err != nil {
			e.t.Fatal(err)
		}
		parts := strings.Split(resp.Token, ".")
		mac := hmac.New(sha256.New, []byte(lkSecret))
		mac.Write([]byte(parts[0] + "." + parts[1]))
		if base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) != parts[2] {
			e.t.Fatal("token signature invalid")
		}
		p, _ := base64.RawURLEncoding.DecodeString(parts[1])
		_ = json.Unmarshal(p, &cl)
	}
	return code, resp, cl, errBody.Error.Code
}

func TestMediaTokensOnlyForAdmittedParticipants(t *testing.T) {
	e := newMediaEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "C")
	other := e.createCampaign(alice, "Other")
	secret := e.invite(alice, cid)
	grog, grogID := e.join(secret, "Grog")

	// No media before admission.
	for _, cookie := range []string{alice, grog} {
		if code, _, _, errc := e.mediaToken(cid, cookie); code != 409 || errc != "not_admitted" {
			t.Fatalf("before start: %d %s", code, errc)
		}
	}
	dm := e.mustDial(cid, alice)
	dm.command(CmdStartSession, "s1")
	room, _ := e.hub.MediaRoom(cid)
	if !strings.HasPrefix(room, media.RoomPrefix+cid+"-") {
		t.Fatalf("room name %q", room)
	}

	code, resp, cl, _ := e.mediaToken(cid, grog)
	if code != 200 || resp.URL != "wss://livekit.example.com" || resp.Room != room || resp.Identity != "guest:"+grogID {
		t.Fatalf("guest token: %d %+v", code, resp)
	}
	if cl.Sub != "guest:"+grogID || cl.Name != "Grog" || cl.Video.Room != room || !cl.Video.RoomJoin || cl.Video.RoomAdmin ||
		strings.Join(cl.Video.CanPublishSources, ",") != "camera,microphone" || cl.Metadata != `{"role":"guest","guestId":"`+grogID+`"}` {
		t.Fatalf("guest claims: %+v", cl)
	}
	if ttl := time.Until(time.Unix(cl.Exp, 0)); ttl > MediaTokenTTL || ttl < MediaTokenTTL-10*time.Second {
		t.Fatalf("ttl %v", ttl)
	}
	code, resp, cl, _ = e.mediaToken(cid, alice)
	if code != 200 || !strings.HasPrefix(resp.Identity, "dm:") || cl.Name != "Game master" || cl.Video.Room != room {
		t.Fatalf("dm token: %d %+v %+v", code, resp, cl)
	}

	// Nobody else gets one: same 404 as for a missing campaign.
	for name, tc := range map[string][2]string{
		"anonymous":             {cid, ""},
		"other DM":              {cid, bob},
		"guest, other campaign": {other, grog},
		"unknown campaign":      {"aaaaaaaaaaaaaaaaaaaaaaaaaa", alice},
	} {
		if code, _, _, _ := e.mediaToken(tc[0], tc[1]); code != 404 {
			t.Errorf("%s: %d", name, code)
		}
	}

	// A new session uses a new room; ending deletes the old one.
	dm.command(CmdEndSession, "e1")
	if calls := e.settle(); !slices.Equal(calls, []string{"DeleteRoom " + room}) {
		t.Fatalf("end: %v", calls)
	}
	if code, _, _, _ := e.mediaToken(cid, grog); code != 409 {
		t.Fatalf("token after end: %d", code)
	}
	dm.command(CmdStartSession, "s2")
	if next, _ := e.hub.MediaRoom(cid); next == room {
		t.Fatal("room reused across sessions")
	}
}

func TestMediaUnavailableWithoutLiveKit(t *testing.T) {
	e := newEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	dm := e.mustDial(cid, alice)
	dm.command(CmdStartSession, "s")
	code, b, _ := e.call("POST", "/api/campaigns/"+cid+"/media-token", alice, "")
	if code != 503 || !strings.Contains(string(b), "media_unavailable") {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := e.call("POST", "/api/livekit/webhook", "", "{}"); code != 404 {
		t.Fatalf("webhook without LiveKit: %d", code)
	}
}

func TestRemovalDeletionAndShutdownReachLiveKit(t *testing.T) {
	e := newMediaEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	grog, grogID := e.join(e.invite(alice, cid), "Grog")
	dm := e.mustDial(cid, alice)
	e.mustDial(cid, grog)

	// Removal while not live: nothing to tell LiveKit.
	pike, pikeID := e.join(e.invite(alice, cid), "Pike")
	_ = pike
	e.call("DELETE", "/api/campaigns/"+cid+"/guests/"+pikeID, alice, "")
	if calls := e.settle(); len(calls) != 0 {
		t.Fatalf("removal while idle: %v", calls)
	}

	dm.command(CmdStartSession, "s")
	room, _ := e.hub.MediaRoom(cid)
	e.call("DELETE", "/api/campaigns/"+cid+"/guests/"+grogID, alice, "")
	if calls := e.settle(); !slices.Equal(calls, []string{"RemoveParticipant " + room + " guest:" + grogID}) {
		t.Fatalf("removal: %v", calls)
	}
	e.call("DELETE", "/api/campaigns/"+cid, alice, "")
	if calls := e.settle(); !slices.Equal(calls, []string{"DeleteRoom " + room}) {
		t.Fatalf("deletion: %v", calls)
	}

	c2 := e.createCampaign(alice, "C2")
	dm2 := e.mustDial(c2, alice)
	dm2.command(CmdStartSession, "s")
	room2, _ := e.hub.MediaRoom(c2)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	e.hub.Shutdown(ctx)
	if calls := e.fake.take(); !slices.Equal(calls, []string{"DeleteRoom " + room2}) {
		t.Fatalf("shutdown: %v", calls)
	}
}

func (e *mediaEnv) webhook(event, room, identity string, sign bool) int {
	e.t.Helper()
	body := `{"event":"` + event + `","room":{"name":"` + room + `"}`
	if identity != "" {
		body += `,"participant":{"identity":"` + identity + `"}`
	}
	body += `}`
	req, _ := http.NewRequestWithContext(e.t.Context(), "POST", e.url+"/api/livekit/webhook", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/webhook+json")
	if sign {
		auth, _ := e.lk.SignWebhook([]byte(body))
		req.Header.Set("Authorization", auth)
	} else {
		forged := media.New("", "", "key", strings.Repeat("f", 32))
		auth, _ := forged.SignWebhook([]byte(body))
		req.Header.Set("Authorization", auth)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	_ = resp.Body.Close()
	return resp.StatusCode
}

func TestWebhooksEnforceAuthorizationInLiveKit(t *testing.T) {
	e := newMediaEnv(t)
	alice, bob := e.signIn("alice"), e.signIn("bob")
	cid := e.createCampaign(alice, "C")
	secret := e.invite(alice, cid)
	_, grogID := e.join(secret, "Grog")
	_, pikeID := e.join(secret, "Pike")
	dm := e.mustDial(cid, alice)
	dm.command(CmdStartSession, "s")
	room, _ := e.hub.MediaRoom(cid)
	e.call("DELETE", "/api/campaigns/"+cid+"/guests/"+pikeID, alice, "")
	e.settle()

	var bobID string
	_, b, _ := e.call("GET", "/api/auth/session", bob, "")
	var sess struct{ DM struct{ ID string } }
	_ = json.Unmarshal(b, &sess)
	bobID = sess.DM.ID
	_, b, _ = e.call("GET", "/api/auth/session", alice, "")
	_ = json.Unmarshal(b, &sess)
	aliceID := sess.DM.ID

	if code := e.webhook("participant_joined", room, "guest:"+pikeID, false); code != 401 {
		t.Fatalf("forged webhook: %d", code)
	}
	if calls := e.settle(); len(calls) != 0 {
		t.Fatalf("forged webhook acted: %v", calls)
	}

	for identity, wantRemoved := range map[string]bool{
		"guest:" + grogID: false,
		"dm:" + aliceID:   false,
		"guest:" + pikeID: true, // removed guest reconnecting with a refreshed token
		"dm:" + bobID:     true,
		"intruder":        true,
	} {
		if code := e.webhook("participant_joined", room, identity, true); code != 200 {
			t.Fatalf("%s: %d", identity, code)
		}
		calls := e.settle()
		removed := slices.Equal(calls, []string{"RemoveParticipant " + room + " " + identity})
		if removed != wantRemoved || (!wantRemoved && len(calls) != 0) {
			t.Errorf("%s: calls %v", identity, calls)
		}
	}

	stale := media.RoomPrefix + cid + "-aaaaaaaaaaaaaaaaaaaaaaaaaa"
	for _, ev := range []string{"room_started", "participant_joined"} {
		e.webhook(ev, stale, "guest:"+grogID, true)
		if calls := e.settle(); !slices.Equal(calls, []string{"DeleteRoom " + stale}) {
			t.Fatalf("%s in stale room: %v", ev, calls)
		}
	}
	e.webhook("room_started", room, "", true)
	e.webhook("room_started", "someone-elses-room", "", true)
	if calls := e.settle(); len(calls) != 0 {
		t.Fatalf("current or foreign rooms touched: %v", calls)
	}
}

func TestCleanupStaleRoomsSparesLiveSessions(t *testing.T) {
	e := newMediaEnv(t)
	alice := e.signIn("alice")
	cid := e.createCampaign(alice, "C")
	dm := e.mustDial(cid, alice)
	dm.command(CmdStartSession, "s")
	room, _ := e.hub.MediaRoom(cid)
	stale := media.RoomPrefix + "oldcampaign-oldsession"
	e.fake.rooms = []string{room, stale, "not-ours"}
	e.hub.CleanupStaleMediaRooms(t.Context())
	if calls := e.settle(); !slices.Equal(calls, []string{"DeleteRoom " + stale}) {
		t.Fatalf("cleanup: %v", calls)
	}
}
