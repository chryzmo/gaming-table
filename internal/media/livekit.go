// Package media talks to the LiveKit server: it signs access tokens, calls
// LiveKit's room API and verifies LiveKit webhooks. It uses only the
// standard library: LiveKit tokens are HS256 JWTs signed with the API secret,
// and the room API is Twirp (JSON over HTTP POST).
package media

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Client is a LiveKit client for one installation.
type Client struct {
	// URL is the WebSocket URL browsers connect to.
	URL    string
	apiURL string
	key    string
	secret []byte
	http   *http.Client
	now    func() time.Time
}

// New returns a Client. apiURL is LiveKit's HTTP base URL as reachable from
// this server.
func New(url, apiURL, key, secret string) *Client {
	return &Client{
		URL: url, apiURL: strings.TrimSuffix(apiURL, "/"), key: key, secret: []byte(secret),
		http: &http.Client{Timeout: 10 * time.Second}, now: time.Now,
	}
}

// VideoGrant is LiveKit's "video" claim.
type VideoGrant struct {
	RoomJoin             bool     `json:"roomJoin,omitempty"`
	RoomList             bool     `json:"roomList,omitempty"`
	RoomCreate           bool     `json:"roomCreate,omitempty"`
	RoomAdmin            bool     `json:"roomAdmin,omitempty"`
	Room                 string   `json:"room,omitempty"`
	CanPublish           *bool    `json:"canPublish,omitempty"`
	CanSubscribe         *bool    `json:"canSubscribe,omitempty"`
	CanPublishData       *bool    `json:"canPublishData,omitempty"`
	CanPublishSources    []string `json:"canPublishSources,omitempty"`
	CanUpdateOwnMetadata *bool    `json:"canUpdateOwnMetadata,omitempty"`
}

type claims struct {
	Issuer    string      `json:"iss"`
	Subject   string      `json:"sub,omitempty"`
	NotBefore int64       `json:"nbf"`
	Expires   int64       `json:"exp"`
	Name      string      `json:"name,omitempty"`
	Metadata  string      `json:"metadata,omitempty"`
	Video     *VideoGrant `json:"video,omitempty"`
	SHA256    string      `json:"sha256,omitempty"`
}

var jwtHeader = base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))

func (c *Client) sign(cl claims) (string, error) {
	payload, err := json.Marshal(cl)
	if err != nil {
		return "", err
	}
	unsigned := jwtHeader + "." + base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, c.secret)
	mac.Write([]byte(unsigned))
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

// Participant describes who a token admits.
type Participant struct {
	Identity string
	Name     string
	Metadata string
}

// ParticipantToken returns a token admitting p to room for ttl. The grant
// allows camera and microphone only: no screen sharing and no data channel,
// both excluded from the product.
func (c *Client) ParticipantToken(room string, p Participant, ttl time.Duration) (string, error) {
	yes, no := true, false
	now := c.now()
	return c.sign(claims{
		Issuer: c.key, Subject: p.Identity, Name: p.Name, Metadata: p.Metadata,
		NotBefore: now.Add(-10 * time.Second).Unix(), Expires: now.Add(ttl).Unix(),
		Video: &VideoGrant{
			RoomJoin: true, Room: room, CanPublish: &yes, CanSubscribe: &yes, CanPublishData: &no,
			CanPublishSources: []string{"camera", "microphone"}, CanUpdateOwnMetadata: &no,
		},
	})
}

// RoomPrefix starts every room name this application creates.
const RoomPrefix = "gt-"

// ErrNotFound is returned when LiveKit reports the room or participant does
// not exist (already gone).
var ErrNotFound = errors.New("not found in LiveKit")

func (c *Client) call(ctx context.Context, method string, grant VideoGrant, in, out any) error {
	now := c.now()
	tok, err := c.sign(claims{Issuer: c.key, NotBefore: now.Add(-10 * time.Second).Unix(), Expires: now.Add(time.Minute).Unix(), Video: &grant})
	if err != nil {
		return err
	}
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	// The base URL is operator configuration (GT_LIVEKIT_API_URL) and method
	// is one of this file's constants; no client input reaches the URL.
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.apiURL+"/twirp/livekit.RoomService/"+method, bytes.NewReader(body)) //nolint:gosec // G704: see above
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := c.http.Do(req) //nolint:gosec // G704: URL from operator configuration, see above
	if err != nil {
		return fmt.Errorf("livekit %s: %w", method, err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusNotFound {
		return ErrNotFound
	}
	if resp.StatusCode != http.StatusOK {
		var e struct{ Code, Msg string }
		_ = json.Unmarshal(data, &e)
		if e.Code == "not_found" {
			return ErrNotFound
		}
		return fmt.Errorf("livekit %s: HTTP %d %s", method, resp.StatusCode, e.Code)
	}
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("livekit %s: decode: %w", method, err)
		}
	}
	return nil
}

// DeleteRoom ends a room, disconnecting everyone in it. A missing room is
// not an error.
func (c *Client) DeleteRoom(ctx context.Context, room string) error {
	err := c.call(ctx, "DeleteRoom", VideoGrant{RoomCreate: true}, map[string]string{"room": room}, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// RemoveParticipant disconnects identity from room. A missing room or
// participant is not an error.
func (c *Client) RemoveParticipant(ctx context.Context, room, identity string) error {
	err := c.call(ctx, "RemoveParticipant", VideoGrant{RoomAdmin: true, Room: room},
		map[string]string{"room": room, "identity": identity}, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// ListRooms returns the names of all rooms.
func (c *Client) ListRooms(ctx context.Context) ([]string, error) {
	var out struct {
		Rooms []struct {
			Name string `json:"name"`
		} `json:"rooms"`
	}
	if err := c.call(ctx, "ListRooms", VideoGrant{RoomList: true}, struct{}{}, &out); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(out.Rooms))
	for _, r := range out.Rooms {
		names = append(names, r.Name)
	}
	return names, nil
}

// --- webhooks ---

// MaxWebhookBytes bounds webhook bodies.
const MaxWebhookBytes = 64 << 10

// WebhookEvent is the part of a LiveKit webhook this application uses.
type WebhookEvent struct {
	Event string `json:"event"`
	Room  *struct {
		Name string `json:"name"`
	} `json:"room"`
	Participant *struct {
		Identity string `json:"identity"`
	} `json:"participant"`
}

// ErrInvalidWebhook means the webhook's signature, issuer, age or body hash
// did not verify.
var ErrInvalidWebhook = errors.New("invalid webhook")

// VerifyWebhook checks a webhook's Authorization token (an HS256 JWT signed
// with the API secret, carrying the body's SHA-256) and decodes the body.
func (c *Client) VerifyWebhook(authorization string, body []byte) (WebhookEvent, error) {
	tok := strings.TrimSpace(strings.TrimPrefix(authorization, "Bearer "))
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	header, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	var h struct{ Alg string }
	if json.Unmarshal(header, &h) != nil || h.Alg != "HS256" {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	mac := hmac.New(sha256.New, c.secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	var cl claims
	if json.Unmarshal(payload, &cl) != nil || cl.Issuer != c.key {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	now := c.now().Unix()
	const leeway = 60
	if cl.Expires == 0 || now > cl.Expires+leeway || (cl.NotBefore != 0 && now < cl.NotBefore-leeway) {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	sum := sha256.Sum256(body)
	want := base64.StdEncoding.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(cl.SHA256), []byte(want)) != 1 {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	var ev WebhookEvent
	if err := json.Unmarshal(body, &ev); err != nil {
		return WebhookEvent{}, ErrInvalidWebhook
	}
	return ev, nil
}

// SignWebhook builds an Authorization value for body, as LiveKit does (for
// tests and tooling).
func (c *Client) SignWebhook(body []byte) (string, error) {
	sum := sha256.Sum256(body)
	now := c.now()
	return c.sign(claims{Issuer: c.key, NotBefore: now.Unix(), Expires: now.Add(5 * time.Minute).Unix(),
		SHA256: base64.StdEncoding.EncodeToString(sum[:])})
}
