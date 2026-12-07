package media

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

var secret = strings.Repeat("not-a-real-secret-", 2)

func decodeToken(t *testing.T, tok string) claims {
	t.Helper()
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWT: %q", tok)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) != parts[2] {
		t.Fatal("signature does not verify")
	}
	b, _ := base64.RawURLEncoding.DecodeString(parts[1])
	var cl claims
	if err := json.Unmarshal(b, &cl); err != nil {
		t.Fatal(err)
	}
	return cl
}

func TestParticipantTokenGrantsOnlyCameraAndMicInOneRoom(t *testing.T) {
	c := New("ws://lk", "http://lk", "key", secret)
	c.now = func() time.Time { return time.Unix(1000, 0) }
	tok, err := c.ParticipantToken("gt-room", Participant{Identity: "guest:g1", Name: "Grog", Metadata: `{"role":"guest"}`}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	cl := decodeToken(t, tok)
	v := cl.Video
	if cl.Issuer != "key" || cl.Subject != "guest:g1" || cl.Name != "Grog" || cl.Expires != 1060 || cl.NotBefore != 990 {
		t.Fatalf("claims: %+v", cl)
	}
	if v == nil || !v.RoomJoin || v.Room != "gt-room" || v.RoomAdmin || v.RoomCreate || v.RoomList ||
		!*v.CanPublish || !*v.CanSubscribe || *v.CanPublishData || *v.CanUpdateOwnMetadata ||
		strings.Join(v.CanPublishSources, ",") != "camera,microphone" {
		t.Fatalf("grant: %+v", v)
	}
}

func TestRoomAPICalls(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		cl := decodeToken(t, auth)
		body, _ := io.ReadAll(r.Body)
		got = append(got, r.URL.Path+" "+string(body)+" "+mustJSON(cl.Video))
		switch {
		case strings.HasSuffix(r.URL.Path, "/ListRooms"):
			_, _ = w.Write([]byte(`{"rooms":[{"name":"gt-a"},{"name":"other"}]}`))
		case strings.Contains(string(body), "missing"):
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":"not_found","msg":"room not found"}`))
		case strings.Contains(string(body), "broken"):
			w.WriteHeader(http.StatusInternalServerError)
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()
	c := New("ws://lk", srv.URL+"/", "key", secret)
	ctx := t.Context()
	if err := c.DeleteRoom(ctx, "gt-a"); err != nil {
		t.Fatal(err)
	}
	if err := c.RemoveParticipant(ctx, "gt-a", "guest:g1"); err != nil {
		t.Fatal(err)
	}
	rooms, err := c.ListRooms(ctx)
	if err != nil || strings.Join(rooms, ",") != "gt-a,other" {
		t.Fatalf("rooms %v %v", rooms, err)
	}
	if err := c.DeleteRoom(ctx, "missing"); err != nil {
		t.Fatalf("missing room should be fine: %v", err)
	}
	if err := c.DeleteRoom(ctx, "broken"); err == nil {
		t.Fatal("server error not reported")
	}
	want := []string{
		`/twirp/livekit.RoomService/DeleteRoom {"room":"gt-a"} {"roomCreate":true}`,
		`/twirp/livekit.RoomService/RemoveParticipant {"identity":"guest:g1","room":"gt-a"} {"roomAdmin":true,"room":"gt-a"}`,
		`/twirp/livekit.RoomService/ListRooms {} {"roomList":true}`,
	}
	for i, w := range want {
		if got[i] != w {
			t.Errorf("call %d:\n got %s\nwant %s", i, got[i], w)
		}
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestVerifyWebhook(t *testing.T) {
	c := New("ws://lk", "http://lk", "key", secret)
	body := []byte(`{"event":"participant_joined","room":{"name":"gt-a"},"participant":{"identity":"guest:g1"}}`)
	auth, err := c.SignWebhook(body)
	if err != nil {
		t.Fatal(err)
	}
	ev, err := c.VerifyWebhook(auth, body)
	if err != nil || ev.Event != "participant_joined" || ev.Room.Name != "gt-a" || ev.Participant.Identity != "guest:g1" {
		t.Fatalf("%+v %v", ev, err)
	}
	if _, err := c.VerifyWebhook("Bearer "+auth, body); err != nil {
		t.Fatalf("Bearer prefix: %v", err)
	}

	other := New("ws://lk", "http://lk", "key", strings.Repeat("x", 32))
	forged, _ := other.SignWebhook(body)
	wrongIssuer := New("ws://lk", "http://lk", "other", secret)
	wrongIss, _ := wrongIssuer.SignWebhook(body)
	expired := New("ws://lk", "http://lk", "key", secret)
	expired.now = func() time.Time { return time.Now().Add(-time.Hour) }
	old, _ := expired.SignWebhook(body)
	parts := strings.Split(auth, ".")
	noneAlg := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + parts[1] + "."

	for name, tc := range map[string]struct {
		auth string
		body []byte
	}{
		"tampered body": {auth, []byte(strings.Replace(string(body), "g1", "g2", 1))},
		"wrong secret":  {forged, body},
		"wrong issuer":  {wrongIss, body},
		"expired":       {old, body},
		"alg none":      {noneAlg, body},
		"garbage":       {"abc", body},
		"empty":         {"", body},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := c.VerifyWebhook(tc.auth, tc.body); !errors.Is(err, ErrInvalidWebhook) {
				t.Fatalf("accepted: %v", err)
			}
		})
	}
}

// TestAgainstRealLiveKit runs only when GT_TEST_LIVEKIT_API_URL, _KEY and
// _SECRET point at a LiveKit server (see docs/DEVELOPMENT.md).
func TestAgainstRealLiveKit(t *testing.T) {
	apiURL, key, sec := os.Getenv("GT_TEST_LIVEKIT_API_URL"), os.Getenv("GT_TEST_LIVEKIT_API_KEY"), os.Getenv("GT_TEST_LIVEKIT_API_SECRET")
	if apiURL == "" {
		t.Skip("GT_TEST_LIVEKIT_API_URL not set")
	}
	c := New("ws://unused", apiURL, key, sec)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	if _, err := c.ListRooms(ctx); err != nil {
		t.Fatalf("ListRooms with our admin token: %v", err)
	}
	// LiveKit validates participant tokens at /rtc/validate.
	tok, err := c.ParticipantToken("gt-validate", Participant{Identity: "guest:test", Name: "Test"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, apiURL+"/rtc/validate?access_token="+tok, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("LiveKit rejected our participant token: %d", resp.StatusCode)
	}
	bad := New("ws://unused", apiURL, key, strings.Repeat("z", 32))
	tok, _ = bad.ParticipantToken("gt-validate", Participant{Identity: "guest:test"}, time.Minute)
	req, _ = http.NewRequestWithContext(ctx, http.MethodGet, apiURL+"/rtc/validate?access_token="+tok, nil)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		t.Fatal("LiveKit accepted a token signed with the wrong secret")
	}
	if err := c.DeleteRoom(ctx, "gt-does-not-exist"); err != nil {
		t.Fatalf("DeleteRoom of a missing room: %v", err)
	}
}
