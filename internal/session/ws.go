package session

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"time"

	"github.com/coder/websocket"

	"github.com/chryzmo/gaming-table/internal/auth"
	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/dice"
	"github.com/chryzmo/gaming-table/internal/guest"
	"github.com/chryzmo/gaming-table/internal/httpapi"
	"github.com/chryzmo/gaming-table/internal/tabletop"
)

// Connection limits and timings.
const (
	MaxMessageBytes = 4096
	// Client messages allowed per rateWindow before the connection is closed.
	maxMessagesPerWindow = 30
	rateWindow           = 10 * time.Second
	writeTimeout         = 10 * time.Second
	// A peer whose network vanished sends no close frame; it is noticed when
	// a ping goes unanswered.
	pingInterval = 25 * time.Second
	pongTimeout  = 15 * time.Second
)

var requestIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// errNotAllowed means the request has no identity in the campaign.
var errNotAllowed = errors.New("not allowed")

// Handler serves GET /api/campaigns/{id}/live, the application WebSocket.
type Handler struct {
	hub       *Hub
	logger    *slog.Logger
	auth      *auth.Handler
	campaigns *campaign.Store
	guests    *guest.Handler
	// Ping timings; tests shorten them.
	pingInterval, pongTimeout time.Duration
}

// UseScenes enables scenes and tokens. Call before serving.
func (h *Handler) UseScenes(s *tabletop.Store) { h.hub.UseScenes(s) }

// NewHandler returns the WebSocket endpoint.
func NewHandler(hub *Hub, logger *slog.Logger, authH *auth.Handler, campaigns *campaign.Store, guests *guest.Handler) *Handler {
	return &Handler{hub: hub, logger: logger, auth: authH, campaigns: campaigns, guests: guests,
		pingInterval: pingInterval, pongTimeout: pongTimeout}
}

// Register adds the route to mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/campaigns/{id}/live", h.serve)
}

// identity is who a connection belongs to, plus a re-check of that
// authorization for later commands.
type identity struct {
	role        Role
	dmID        string
	guestID     string
	displayName string
	recheck     func(context.Context) error
}

// identify authorizes the handshake. The DM who owns the campaign connects as
// DM; otherwise the browser's guest credential for this campaign is used.
func (h *Handler) identify(r *http.Request, campaignID string) (identity, error) {
	dm, err := h.auth.CurrentDM(r)
	switch {
	case err == nil:
		_, err := h.campaigns.Get(r.Context(), dm.ID, campaignID)
		if err == nil {
			return identity{role: RoleDM, dmID: dm.ID, recheck: func(ctx context.Context) error {
				again, err := h.auth.CurrentDM(r.WithContext(ctx))
				if errors.Is(err, auth.ErrNoSession) || (err == nil && again.ID != dm.ID) {
					return errNotAllowed
				}
				if err != nil {
					return err
				}
				if _, err := h.campaigns.Get(ctx, dm.ID, campaignID); errors.Is(err, campaign.ErrNotFound) {
					return errNotAllowed
				} else if err != nil {
					return err
				}
				return nil
			}}, nil
		}
		if !errors.Is(err, campaign.ErrNotFound) {
			return identity{}, err
		}
	case !errors.Is(err, auth.ErrNoSession):
		return identity{}, err
	}

	g, err := h.guests.CurrentGuest(r, campaignID)
	if errors.Is(err, guest.ErrNoGuest) {
		return identity{}, errNotAllowed
	}
	if err != nil {
		return identity{}, err
	}
	return identity{role: RoleGuest, guestID: g.ID, displayName: g.DisplayName, recheck: func(ctx context.Context) error {
		again, err := h.guests.CurrentGuest(r.WithContext(ctx), campaignID)
		if errors.Is(err, guest.ErrNoGuest) || (err == nil && again.ID != g.ID) {
			return errNotAllowed
		}
		return err
	}}, nil
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request) {
	campaignID := r.PathValue("id")
	id, err := h.identify(r, campaignID)
	if errors.Is(err, errNotAllowed) {
		// Same response whether the campaign exists or not.
		httpapi.NotFound(w)
		return
	}
	if err != nil {
		h.logger.ErrorContext(r.Context(), "authorize live connection", "error", err)
		httpapi.Internal(w)
		return
	}

	// Accept rejects cross-origin handshakes (Origin must match Host),
	// preventing cross-site WebSocket hijacking with the user's cookies.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		h.logger.InfoContext(r.Context(), "websocket handshake rejected", "error", err)
		return
	}
	defer func() { _ = conn.CloseNow() }()
	conn.SetReadLimit(MaxMessageBytes)

	c := newClient(campaignID, id.role, id.dmID, id.guestID, id.displayName)
	if err := h.hub.join(c); err != nil {
		_ = conn.Close(websocket.StatusTryAgainLater, err.Error())
		return
	}
	defer h.hub.leave(c)

	// Contexts passed to conn.Read are deliberately not cancelled on
	// shutdown: cancelling one makes the library drop the connection without
	// a close frame. Connections end through c.close and a close handshake.
	ctx := context.WithoutCancel(r.Context())
	go h.pingLoop(ctx, conn, c)
	go h.readLoop(ctx, conn, c, id.recheck)
	h.writeLoop(ctx, conn, c)
}

func (h *Handler) writeLoop(ctx context.Context, conn *websocket.Conn, c *client) {
	for {
		select {
		case <-c.done:
			_ = conn.Close(c.closeCode, c.closeReason)
			return
		case b := <-c.send:
			wctx, cancel := context.WithTimeout(ctx, writeTimeout)
			err := conn.Write(wctx, websocket.MessageText, b)
			cancel()
			if err != nil {
				c.close(websocket.StatusGoingAway, "write failed")
			}
		}
	}
}

func (h *Handler) pingLoop(ctx context.Context, conn *websocket.Conn, c *client) {
	t := time.NewTicker(h.pingInterval)
	defer t.Stop()
	for {
		select {
		case <-c.done:
			return
		case <-t.C:
			pctx, cancel := context.WithTimeout(ctx, h.pongTimeout)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				// The peer is gone: a close handshake would only wait for it,
				// keeping the participant listed for seconds longer.
				_ = conn.CloseNow()
				c.close(websocket.StatusGoingAway, "ping timeout")
				return
			}
		}
	}
}

func (h *Handler) readLoop(ctx context.Context, conn *websocket.Conn, c *client, recheck func(context.Context) error) {
	windowStart, count := time.Now(), 0
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			// Peer closed, oversized message (the library already sent 1009)
			// or our own close completed.
			c.close(websocket.StatusNormalClosure, "")
			return
		}
		if now := time.Now(); now.Sub(windowStart) >= rateWindow {
			windowStart, count = now, 0
		}
		count++
		if count > maxMessagesPerWindow {
			c.close(websocket.StatusPolicyViolation, "too many messages")
			return
		}
		if !h.handle(ctx, c, typ, data, recheck) {
			return
		}
	}
}

// handle processes one client message. It returns false when the connection
// must stop reading.
func (h *Handler) handle(ctx context.Context, c *client, typ websocket.MessageType, data []byte, recheck func(context.Context) error) bool {
	var cmd Command
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if typ != websocket.MessageText || dec.Decode(&cmd) != nil || dec.More() {
		h.reply(c, ErrorMessage{Type: MsgError, Code: "invalid_message", Message: "messages must be a single JSON object"})
		return true
	}
	if !requestIDPattern.MatchString(cmd.RequestID) {
		h.reply(c, ErrorMessage{Type: MsgError, Code: "invalid_message", Message: "requestId must be 1-64 characters of A-Z a-z 0-9 _ -"})
		return true
	}
	fail := func(code, msg string) bool {
		h.reply(c, ErrorMessage{Type: MsgError, RequestID: cmd.RequestID, Code: code, Message: msg})
		return true
	}

	needsScene := cmd.Type == CmdShareScene || cmd.Type == CmdSetVisibility
	if (cmd.SceneID != "") != needsScene {
		return fail("invalid_message", "sceneId is required by shareScene and setVisibility and not allowed otherwise")
	}
	var visibility *tabletop.Rect
	if (cmd.Visibility != nil) != (cmd.Type == CmdSetVisibility) {
		return fail("invalid_message", "visibility is required by setVisibility and not allowed otherwise")
	} else if cmd.Visibility != nil {
		var ok bool
		if visibility, ok = parseVisibility(cmd.Visibility); !ok {
			return fail("invalid_message", "visibility must be null or {x, y, width, height} in map pixels")
		}
	}
	if (cmd.AssetID != "") != (cmd.Type == CmdPresent) {
		return fail("invalid_message", "assetId is required by present and not allowed otherwise")
	}
	isRoll := cmd.Type == CmdRoll
	if (cmd.Expression != "") != isRoll || (cmd.Audience != "") != isRoll {
		return fail("invalid_message", "expression and audience are required by roll and not allowed otherwise")
	}
	isMove := cmd.Type == CmdMoveToken
	if (cmd.TokenID != "") != isMove || (cmd.X != nil) != isMove || (cmd.Y != nil) != isMove {
		return fail("invalid_message", "tokenId, x and y are required by moveToken and not allowed otherwise")
	}

	switch cmd.Type {
	case CmdGetSnapshot:
		h.hub.resend(c)
	case CmdRoll:
		if !validAudience(cmd.Audience) {
			return fail("invalid_message", "audience must be public, dm or private")
		}
		expr, err := dice.Parse(cmd.Expression)
		if err != nil {
			return fail("invalid_expression", err.Error())
		}
		if err := recheck(ctx); errors.Is(err, errNotAllowed) {
			h.reply(c, ErrorMessage{Type: MsgError, RequestID: cmd.RequestID, Code: "unauthorized", Message: "you are no longer in this game"})
			c.close(CloseUnauthorized, "not authorized")
			return false
		} else if err != nil {
			h.logger.Error("recheck live authorization", "error", err)
			return fail("internal", "internal server error")
		}
		switch err := h.hub.roll(c, expr, cmd.Audience); {
		case errors.Is(err, errNotLive):
			return fail("not_live", "dice can be rolled once the session has started")
		case errors.Is(err, errRollsLimited):
			return fail("rate_limited", "too many rolls; wait a moment")
		case err != nil:
			h.logger.Error("roll dice", "error", err)
			return fail("internal", "internal server error")
		}
	case CmdMoveToken:
		// Anyone admitted may move a visible token; authorization is
		// rechecked as for every mutation.
		if err := recheck(ctx); errors.Is(err, errNotAllowed) {
			h.reply(c, ErrorMessage{Type: MsgError, RequestID: cmd.RequestID, Code: "unauthorized", Message: "you are no longer in this game"})
			c.close(CloseUnauthorized, "not authorized")
			return false
		} else if err != nil {
			h.logger.Error("recheck live authorization", "error", err)
			return fail("internal", "internal server error")
		}
		switch err := h.hub.moveToken(ctx, c, cmd.TokenID, *cmd.X, *cmd.Y); {
		case errors.Is(err, errNoSuchToken):
			return fail("not_found", "token not found")
		case errors.Is(err, errBadPosition):
			return fail("invalid_position", "tokens must stay on the map")
		case err != nil:
			h.logger.Error("move token", "error", err)
			return fail("internal", "internal server error")
		}
	case CmdStartSession, CmdEndSession, CmdShareScene, CmdStopSharing, CmdSetVisibility, CmdPresent, CmdStopPresenting:
		if c.role != RoleDM {
			return fail("forbidden", "only the game master can do that")
		}
		// Authorization is rechecked on every mutation: the DM may have
		// signed out, been disabled or deleted the campaign meanwhile.
		if err := recheck(ctx); errors.Is(err, errNotAllowed) {
			h.reply(c, ErrorMessage{Type: MsgError, RequestID: cmd.RequestID, Code: "unauthorized", Message: "your session has ended; sign in again"})
			c.close(CloseUnauthorized, "not authorized")
			return false
		} else if err != nil {
			h.logger.Error("recheck live authorization", "error", err)
			return fail("internal", "internal server error")
		}
		switch cmd.Type {
		case CmdStartSession:
			h.hub.start(c.campaignID)
		case CmdEndSession:
			h.hub.end(c.campaignID)
		case CmdStopSharing:
			h.hub.stopSharing(c.campaignID)
		case CmdStopPresenting:
			h.hub.stopPresenting(c.campaignID)
		case CmdPresent:
			switch err := h.hub.present(ctx, c, cmd.AssetID); {
			case errors.Is(err, errNoSuchAsset):
				return fail("not_found", "image not found")
			case err != nil:
				h.logger.Error("present image", "error", err)
				return fail("internal", "internal server error")
			}
		case CmdSetVisibility:
			switch err := h.hub.setVisibility(ctx, c.campaignID, cmd.SceneID, visibility); {
			case errors.Is(err, errNoSuchScene):
				return fail("not_found", "that scene is not shared")
			case errors.Is(err, errBadVisibility):
				return fail("invalid_visibility", "the visible area must be a rectangle of at least 1 pixel within the map")
			case err != nil:
				h.logger.Error("set visibility", "error", err)
				return fail("internal", "internal server error")
			}
		case CmdShareScene:
			err := h.hub.shareScene(ctx, c.campaignID, cmd.SceneID)
			if errors.Is(err, tabletop.ErrNotFound) {
				return fail("not_found", "scene not found")
			} else if err != nil {
				h.logger.Error("share scene", "error", err)
				return fail("internal", "internal server error")
			}
		}
	default:
		return fail("unknown_type", "unknown message type")
	}
	h.reply(c, ResultMessage{Type: MsgResult, RequestID: cmd.RequestID})
	return true
}

// parseVisibility reads setVisibility's rectangle: null, or an object with
// exactly x, y, width and height. Bounds are checked against the map later.
func parseVisibility(raw json.RawMessage) (*tabletop.Rect, bool) {
	if string(bytes.TrimSpace(raw)) == "null" {
		return nil, true
	}
	var v struct {
		X, Y          *float64
		Width, Height *float64
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&v) != nil || v.X == nil || v.Y == nil || v.Width == nil || v.Height == nil {
		return nil, false
	}
	return &tabletop.Rect{X: *v.X, Y: *v.Y, Width: *v.Width, Height: *v.Height}, true
}

func (h *Handler) reply(c *client, msg any) {
	b, err := json.Marshal(msg)
	if err != nil {
		panic(err) // plain structs; cannot fail
	}
	c.deliver(b)
}
