package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// stack talks to a running server as several browsers.
type stack struct {
	t    *testing.T
	base string
}

func (s *stack) browser() *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar}
}

// do sends a request and returns the status and body.
func (s *stack) do(c *http.Client, method, path, contentType string, body io.Reader) (int, []byte) {
	s.t.Helper()
	req, _ := http.NewRequestWithContext(s.t.Context(), method, s.base+path, body)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.Do(req)
	if err != nil {
		s.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// json sends a JSON request, expects status want and decodes into out.
func (s *stack) json(c *http.Client, method, path, body string, want int, out any) []byte {
	s.t.Helper()
	var r io.Reader
	ct := ""
	if body != "" {
		r, ct = strings.NewReader(body), "application/json"
	}
	code, b := s.do(c, method, path, ct, r)
	if code != want {
		s.t.Fatalf("%s %s: %d %s", method, path, code, b)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			s.t.Fatalf("%s %s: %v", method, path, err)
		}
	}
	return b
}

func (s *stack) upload(c *http.Client, kind, name string, w, h int) string {
	s.t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = byte(i * 7)
	}
	var file bytes.Buffer
	_ = png.Encode(&file, img)
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("kind", kind)
	_ = mw.WriteField("name", name)
	fw, _ := mw.CreateFormFile("file", name+".png")
	_, _ = fw.Write(file.Bytes())
	_ = mw.Close()
	code, b := s.do(c, "POST", "/api/assets", mw.FormDataContentType(), &body)
	if code != 201 {
		s.t.Fatalf("upload %s: %d %s", name, code, b)
	}
	var a struct{ ID string }
	_ = json.Unmarshal(b, &a)
	return a.ID
}

// live opens the campaign's application WebSocket as the browser c.
func (s *stack) live(c *http.Client, campaignID string) *liveConn {
	s.t.Helper()
	u, _ := url.Parse(s.base)
	h := http.Header{"Origin": {s.base}}
	for _, ck := range c.Jar.Cookies(u) {
		h.Add("Cookie", ck.String())
	}
	ctx, cancel := context.WithTimeout(s.t.Context(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.base, "http")+"/api/campaigns/"+campaignID+"/live",
		&websocket.DialOptions{HTTPHeader: h})
	if err != nil {
		s.t.Fatalf("dial: %v", err)
	}
	s.t.Cleanup(func() { _ = conn.CloseNow() })
	return &liveConn{t: s.t, conn: conn}
}

type liveConn struct {
	t    *testing.T
	conn *websocket.Conn
	n    int
}

type liveState struct {
	Session struct{ Live bool }
	Scene   *struct {
		ID         string
		Visibility *struct{ X, Y, Width, Height float64 }
		Tokens     []struct {
			ID    string
			Label string
			X, Y  float64
		}
	}
}

func (l *liveConn) send(typ, fields string) {
	l.t.Helper()
	l.n++
	msg := fmt.Sprintf(`{"type":%q,"requestId":"r%d"%s}`, typ, l.n, fields)
	if err := l.conn.Write(l.t.Context(), websocket.MessageText, []byte(msg)); err != nil {
		l.t.Fatal(err)
	}
}

// waitFor reads snapshots until one satisfies ok; command errors fail.
func (l *liveConn) waitFor(what string, ok func(liveState) bool) liveState {
	l.t.Helper()
	ctx, cancel := context.WithTimeout(l.t.Context(), 5*time.Second)
	defer cancel()
	for {
		_, b, err := l.conn.Read(ctx)
		if err != nil {
			l.t.Fatalf("waiting for %s: %v", what, err)
		}
		var m struct {
			Type  string
			State liveState
		}
		_ = json.Unmarshal(b, &m)
		if m.Type == "error" {
			l.t.Fatalf("waiting for %s: %s", what, b)
		}
		if m.Type == "snapshot" && ok(m.State) {
			return m.State
		}
	}
}

// Everything the DM prepares, and their players' access, survives restarting
// the server on the same data directory; a live session then runs on it.
func TestCampaignStateSurvivesRestart(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if r := runCLI(t, dir, cliPassword+"\n", "dm", "create", "alice", "--password-stdin"); r.code != 0 {
		t.Fatalf("create dm: %+v", r)
	}
	base, stop := startServer(t, dir)
	s := &stack{t: t, base: base}
	dm := signedInClient(t, base, "alice")
	grog := s.browser()

	// Prepare: images, a campaign with an invited player, a scene with a
	// visible area and tokens of every kind.
	cave := s.upload(dm, "map", "Cave", 400, 300)
	wolfImg := s.upload(dm, "token", "Wolf", 32, 32)
	var camp struct{ ID string }
	s.json(dm, "POST", "/api/campaigns", `{"name":"Restart"}`, 201, &camp)
	cid := camp.ID
	var inv struct{ Secret string }
	s.json(dm, "POST", "/api/campaigns/"+cid+"/invitation", "", 201, &inv)
	s.json(grog, "POST", "/api/join", `{"secret":"`+inv.Secret+`","displayName":"Grog"}`, 201, nil)
	var scene struct{ ID string }
	s.json(dm, "POST", "/api/campaigns/"+cid+"/scenes", `{"name":"Crypt","assetId":"`+cave+`"}`, 201, &scene)
	sid := scene.ID
	scenePath := "/api/campaigns/" + cid + "/scenes/" + sid
	s.json(dm, "PUT", scenePath+"/visibility", `{"x":0,"y":0,"width":200,"height":300}`, 200, nil)
	var wolf, hero struct{ ID string }
	s.json(dm, "POST", scenePath+"/tokens", `{"label":"Wolf","color":"gray","x":50,"y":50,"size":30,"assetId":"`+wolfImg+`"}`, 201, &wolf)
	s.json(dm, "POST", scenePath+"/tokens", `{"label":"Grog","color":"red","x":100,"y":100,"size":30}`, 201, &hero)
	s.json(dm, "POST", scenePath+"/tokens", `{"label":"Ogre","color":"green","x":60,"y":60,"size":40,"hidden":true}`, 201, nil)
	s.json(dm, "POST", scenePath+"/tokens", `{"label":"Dragon","color":"red","x":300,"y":100,"size":80,"art":"dragon"}`, 201, nil)
	// A second scene, prepared and never shown.
	s.json(dm, "POST", "/api/campaigns/"+cid+"/scenes", `{"name":"Harbour","assetId":"`+cave+`"}`, 201, nil)

	prepared := []string{
		"/api/campaigns", "/api/campaigns/" + cid, "/api/campaigns/" + cid + "/scenes",
		scenePath + "/tokens", "/api/assets", "/api/campaigns/" + cid + "/invitation",
		"/api/campaigns/" + cid + "/guests",
	}
	before := map[string]string{}
	for _, p := range prepared {
		before[p] = string(s.json(dm, "GET", p, "", 200, nil))
	}
	files := map[string][]byte{}
	for _, id := range []string{cave, wolfImg} {
		code, b := s.do(dm, "GET", "/api/assets/"+id+"/file", "", nil)
		if code != 200 || len(b) == 0 {
			t.Fatalf("file %s: %d", id, code)
		}
		files[id] = b
	}
	stop()

	// Restart on the same data directory. Everyone stays signed in.
	base, stop = startServer(t, dir)
	s.base = base
	for _, p := range prepared {
		if got := string(s.json(dm, "GET", p, "", 200, nil)); got != before[p] {
			t.Errorf("GET %s changed across restart:\nbefore %s\n after %s", p, before[p], got)
		}
	}
	for id, want := range files {
		if code, b := s.do(dm, "GET", "/api/assets/"+id+"/file", "", nil); code != 200 || !bytes.Equal(b, want) {
			t.Errorf("file %s after restart: %d, %d bytes (want %d)", id, code, len(b), len(want))
		}
	}
	var you struct{ Guest *struct{ DisplayName string } }
	s.json(grog, "GET", "/api/play/"+cid+"/session", "", 200, &you)
	if you.Guest == nil || you.Guest.DisplayName != "Grog" {
		t.Fatalf("player after restart: %+v", you)
	}
	s.json(s.browser(), "POST", "/api/join", `{"secret":"`+inv.Secret+`","displayName":"Pike"}`, 201, nil)

	// A live session on the restored data: the player sees only the visible
	// tokens inside the visible area, fetches the map, and moves a token.
	host := s.live(dm, cid)
	host.waitFor("dm snapshot", func(liveState) bool { return true })
	host.send("startSession", "")
	host.waitFor("live", func(st liveState) bool { return st.Session.Live })
	host.send("shareScene", `,"sceneId":"`+sid+`"`)
	player := s.live(grog, cid)
	st := player.waitFor("shared scene", func(st liveState) bool { return st.Scene != nil })
	var labels []string
	for _, tk := range st.Scene.Tokens {
		labels = append(labels, tk.Label)
	}
	if strings.Join(labels, ",") != "Wolf,Grog" || st.Scene.Visibility == nil || st.Scene.Visibility.Width != 200 {
		t.Fatalf("player's scene after restart: %+v", st.Scene)
	}
	if code, b := s.do(grog, "GET", "/api/campaigns/"+cid+"/assets/"+cave+"/file", "", nil); code != 200 || !bytes.Equal(b, files[cave]) {
		t.Fatalf("player's map after restart: %d", code)
	}
	player.send("moveToken", `,"tokenId":"`+hero.ID+`","x":150,"y":120`)
	host.waitFor("moved", func(st liveState) bool {
		// Snapshots from before sharing may still be queued.
		if st.Scene == nil {
			return false
		}
		for _, tk := range st.Scene.Tokens {
			if tk.ID == hero.ID {
				return tk.X == 150 && tk.Y == 120
			}
		}
		return false
	})
	stop()

	// The move was stored: a second restart keeps it, and ends the session.
	base, _ = startServer(t, dir)
	s.base = base
	var tokens struct {
		Tokens []struct {
			ID   string
			X, Y float64
		}
	}
	s.json(dm, "GET", scenePath+"/tokens", "", 200, &tokens)
	moved := false
	for _, tk := range tokens.Tokens {
		moved = moved || (tk.ID == hero.ID && tk.X == 150 && tk.Y == 120)
	}
	if !moved || len(tokens.Tokens) != 4 {
		t.Fatalf("tokens after second restart: %+v", tokens)
	}
	host = s.live(dm, cid)
	if st := host.waitFor("snapshot", func(liveState) bool { return true }); st.Session.Live || st.Scene != nil {
		t.Fatalf("session after restart: %+v", st)
	}
}
