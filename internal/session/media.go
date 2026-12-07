package session

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/media"
	"github.com/chryzmo/gaming-table/internal/ratelimit"
)

// MediaTokenTTL bounds how long a media token can be used to connect. Once
// connected, LiveKit refreshes the client's token itself; webhooks (below)
// catch reconnections by participants who are no longer allowed.
const MediaTokenTTL = time.Minute

// Media token issuance per identity.
const (
	maxMediaTokensPerWindow = 30
	mediaTokenWindow        = time.Minute
)

// MediaHandler issues LiveKit tokens to admitted participants and receives
// LiveKit webhooks.
type MediaHandler struct {
	h       *Handler
	lk      *media.Client
	issued  *ratelimit.Counter
	exists  func(ctx context.Context, campaignID, guestID string) (bool, error)
	isOwner func(ctx context.Context, dmID, campaignID string) (bool, error)
}

// NewMediaHandler returns the media endpoints. lk is nil when media is not
// configured; the token endpoint then reports media_unavailable.
func NewMediaHandler(h *Handler, lk *media.Client) *MediaHandler {
	return &MediaHandler{
		h: h, lk: lk,
		issued: ratelimit.New(maxMediaTokensPerWindow, mediaTokenWindow, nil),
		exists: h.guests.GuestExists,
		isOwner: func(ctx context.Context, dmID, campaignID string) (bool, error) {
			_, err := h.campaigns.Get(ctx, dmID, campaignID)
			if errors.Is(err, campaign.ErrNotFound) {
				return false, nil
			}
			return err == nil, err
		},
	}
}

// Register adds the routes to mux.
func (m *MediaHandler) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/campaigns/{id}/media-token", m.token)
	mux.HandleFunc("POST /api/livekit/webhook", m.webhook)
}

// MediaTokenResponse is the body of a successful media token request.
type MediaTokenResponse struct {
	URL   string `json:"url"`
	Room  string `json:"room"`
	Token string `json:"token"`
	// Identity is this participant's LiveKit identity.
	Identity string `json:"identity"`
}

type participantMetadata struct {
	Role    Role   `json:"role"`
	GuestID string `json:"guestId,omitempty"`
}

func (m *MediaHandler) token(w http.ResponseWriter, r *http.Request) {
	campaignID := r.PathValue("id")
	id, err := m.h.identify(r, campaignID)
	if errors.Is(err, errNotAllowed) {
		httpapi.NotFound(w)
		return
	}
	if err != nil {
		m.h.logger.ErrorContext(r.Context(), "authorize media token", "error", err)
		httpapi.Internal(w)
		return
	}
	if m.lk == nil {
		httpapi.WriteError(w, http.StatusServiceUnavailable, "media_unavailable", "voice and video are not configured on this server")
		return
	}
	// No media before admission (PRODUCT.md): only while the session is live.
	room, live := m.h.hub.MediaRoom(campaignID)
	if !live {
		httpapi.WriteError(w, http.StatusConflict, "not_admitted", "the session has not started")
		return
	}
	p := media.Participant{Name: "Game master"}
	meta := participantMetadata{Role: id.role}
	if id.role == RoleDM {
		p.Identity = dmIdentity(id.dmID)
	} else {
		p.Identity, p.Name, meta.GuestID = guestIdentity(id.guestID), id.displayName, id.guestID
	}
	if blocked, wait := m.issued.Blocked(p.Identity); blocked {
		httpapi.TooManyRequests(w, wait, "too many media token requests; try again shortly")
		return
	}
	m.issued.Add(p.Identity)
	b, _ := json.Marshal(meta)
	p.Metadata = string(b)
	tok, err := m.lk.ParticipantToken(room, p, MediaTokenTTL)
	if err != nil {
		m.h.logger.ErrorContext(r.Context(), "sign media token", "error", err)
		httpapi.Internal(w)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, MediaTokenResponse{URL: m.lk.URL, Room: room, Token: tok, Identity: p.Identity})
}

// webhook is defense in depth: LiveKit refreshes tokens for connected
// participants, so a removed participant could otherwise reconnect with a
// refreshed token. Every join is checked against current authorization, and
// rooms that belong to no live session are deleted.
func (m *MediaHandler) webhook(w http.ResponseWriter, r *http.Request) {
	if m.lk == nil {
		httpapi.NotFound(w)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, media.MaxWebhookBytes))
	if err != nil {
		httpapi.WriteError(w, http.StatusRequestEntityTooLarge, "too_large", "webhook too large")
		return
	}
	ev, err := m.lk.VerifyWebhook(r.Header.Get("Authorization"), body)
	if err != nil {
		m.h.logger.WarnContext(r.Context(), "rejected LiveKit webhook", "error", err)
		httpapi.Unauthorized(w)
		return
	}
	w.WriteHeader(http.StatusOK)
	if ev.Room == nil || !strings.HasPrefix(ev.Room.Name, media.RoomPrefix) {
		return
	}
	room := ev.Room.Name
	switch ev.Event {
	case "room_started":
		m.h.hub.DeleteStaleMediaRoom(room)
	case "participant_joined":
		if !m.h.hub.isCurrentMediaRoom(room) {
			m.h.hub.DeleteStaleMediaRoom(room)
			return
		}
		if ev.Participant == nil {
			return
		}
		allowed, err := m.allowed(r.Context(), campaignOfMediaRoom(room), ev.Participant.Identity)
		if err != nil {
			m.h.logger.ErrorContext(r.Context(), "check media participant", "error", err)
			return
		}
		if !allowed {
			identity := ev.Participant.Identity
			m.h.logger.WarnContext(r.Context(), "removing unauthorized media participant", "room", room, "identity", identity)
			m.h.hub.async("RemoveParticipant", func(ctx context.Context, mr MediaRooms) error {
				return mr.RemoveParticipant(ctx, room, identity)
			})
		}
	}
}

func (m *MediaHandler) allowed(ctx context.Context, campaignID, identity string) (bool, error) {
	if dmID, ok := strings.CutPrefix(identity, "dm:"); ok {
		return m.isOwner(ctx, dmID, campaignID)
	}
	if guestID, ok := strings.CutPrefix(identity, "guest:"); ok {
		return m.exists(ctx, campaignID, guestID)
	}
	return false, nil
}
