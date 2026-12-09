package session

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/chryzmo/gaming-table/internal/asset"
	"github.com/chryzmo/gaming-table/internal/media"
	"github.com/chryzmo/gaming-table/internal/ratelimit"
	"github.com/chryzmo/gaming-table/internal/tabletop"
	"github.com/chryzmo/gaming-table/internal/token"
)

// Limits.
const (
	// MaxConnectionsPerCampaign bounds connections (all roles, all tabs).
	MaxConnectionsPerCampaign = 100
	// sendQueueLength absorbs a full burst of permitted commands (each gets
	// a reply and possibly a snapshot); beyond it the client is too slow.
	sendQueueLength = 64
)

var (
	errShuttingDown = errors.New("server is shutting down")
	errCampaignFull = errors.New("too many connections to this campaign")
	// errNoSuchToken: not on the shared scene, or not visible to the sender.
	errNoSuchToken = errors.New("token not found")
	errBadPosition = errors.New("position is not on the map")
	// errNoSuchScene: the scene named is not the shared one.
	errNoSuchScene = errors.New("scene not shared")
	// errNoSuchAsset: not an image in the DM's library.
	errNoSuchAsset   = errors.New("image not found")
	errBadVisibility = errors.New("visibility window not within the map")
)

// SceneSource is the part of the scene store the hub needs.
type SceneSource interface {
	Get(ctx context.Context, campaignID, id string) (tabletop.Scene, error)
	Tokens(ctx context.Context, sceneID string) ([]tabletop.Token, error)
	MoveToken(ctx context.Context, sceneID, id string, x, y float64) error
	StoreVisibility(ctx context.Context, sceneID string, v *tabletop.Rect) error
}

// AssetSource is the part of the image library the hub needs.
type AssetSource interface {
	Get(ctx context.Context, dmID, id string) (asset.Asset, error)
}

// client is one WebSocket connection.
type client struct {
	campaignID  string
	role        Role
	dmID        string // the DM's account, for the DM's connections
	guestID     string
	displayName string
	// rev numbers the snapshots sent on this connection. Guarded by Hub.mu.
	rev uint64

	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once
	// Written once before done is closed; read only after.
	closeCode   websocket.StatusCode
	closeReason string
}

func newClient(campaignID string, role Role, dmID, guestID, displayName string) *client {
	return &client{
		campaignID: campaignID, role: role, dmID: dmID, guestID: guestID, displayName: displayName,
		send: make(chan []byte, sendQueueLength), done: make(chan struct{}),
	}
}

// close asks the connection to close with code. The first call wins.
func (c *client) close(code websocket.StatusCode, reason string) {
	c.closeOnce.Do(func() {
		c.closeCode, c.closeReason = code, reason
		close(c.done)
	})
}

// deliver queues a message, closing slow consumers instead of blocking. The
// client reconnects and receives a fresh snapshot.
func (c *client) deliver(b []byte) {
	select {
	case <-c.done:
	case c.send <- b:
	default:
		c.close(websocket.StatusTryAgainLater, "connection too slow")
	}
}

type room struct {
	live bool
	// mediaRoom is the LiveKit room of the current live session; a new name
	// per session makes tokens from earlier sessions useless.
	mediaRoom string
	startedAt time.Time
	clients   map[*client]struct{}
	// scene is the shared scene, or nil, and tokens its tokens (all of
	// them; snapshots filter hidden ones for guests). Sharing lasts until the
	// DM stops it, the scene is deleted or the session ends.
	scene  *tabletop.Scene
	tokens []tabletop.Token
	// presentation is the image shown over the scene, or nil, from the
	// library of presenterDM. It is not stored: it lasts until the DM stops
	// it, the image is deleted or the session ends.
	presentation *Presentation
	presenterDM  string
	// rolls is the live session's dice history, oldest first, at most
	// maxRolls. Each recipient sees only the rolls meant for them.
	rolls []Roll
}

func (r *room) clearScene() { r.scene, r.tokens = nil, nil }

func (r *room) clearPresentation() { r.presentation, r.presenterDM = nil, "" }

// guestCanSee reports whether guests may know about a token of the shared
// scene: it is not hidden and its centre is inside the visibility window.
// Snapshots, image access and moves all apply this one rule.
func (r *room) guestCanSee(t tabletop.Token) bool {
	return !t.Hidden && (r.scene.Visibility == nil || r.scene.Visibility.Contains(t.X, t.Y))
}

// MediaRooms is the part of the LiveKit client the hub needs.
type MediaRooms interface {
	DeleteRoom(ctx context.Context, room string) error
	RemoveParticipant(ctx context.Context, room, identity string) error
	ListRooms(ctx context.Context) ([]string, error)
}

// Hub holds the live state of every campaign with connections or a live
// session.
type Hub struct {
	logger *slog.Logger
	now    func() time.Time
	media  MediaRooms
	scenes SceneSource
	// rollLimit throttles each participant's dice rolls. Guarded by mu.
	rollLimit *ratelimit.Counter
	assets    AssetSource
	// background tracks LiveKit calls made outside the lock.
	background sync.WaitGroup

	mu     sync.Mutex
	rooms  map[string]*room
	closed bool
	active sync.WaitGroup
}

// NewHub returns an empty Hub.
func NewHub(logger *slog.Logger) *Hub {
	h := &Hub{logger: logger, now: time.Now, rooms: map[string]*room{}}
	h.rollLimit = ratelimit.New(maxRollsPerWindow, rollWindow, func() time.Time { return h.now() })
	return h
}

// UseMedia connects the hub to LiveKit. Call before serving.
func (h *Hub) UseMedia(m MediaRooms) { h.media = m }

// UseScenes enables scenes and tokens. Call before serving.
func (h *Hub) UseScenes(s SceneSource) { h.scenes = s }

// UseAssets enables presenting images. Call before serving.
func (h *Hub) UseAssets(a AssetSource) { h.assets = a }

// mediaCallTimeout bounds each background LiveKit call.
const mediaCallTimeout = 10 * time.Second

// async runs a LiveKit call in the background. Caller may hold h.mu.
func (h *Hub) async(what string, fn func(context.Context, MediaRooms) error) {
	if h.media == nil {
		return
	}
	h.background.Add(1)
	go func() {
		defer h.background.Done()
		ctx, cancel := context.WithTimeout(context.Background(), mediaCallTimeout)
		defer cancel()
		if err := fn(ctx, h.media); err != nil {
			h.logger.Warn("livekit call failed", "call", what, "error", err)
		}
	}()
}

// Identities used in LiveKit for each role.
func dmIdentity(dmID string) string       { return "dm:" + dmID }
func guestIdentity(guestID string) string { return "guest:" + guestID }

func mediaRoomName(campaignID string) string {
	return media.RoomPrefix + campaignID + "-" + token.NewID()
}

// campaignOfMediaRoom extracts the campaign ID from a room name, or "".
func campaignOfMediaRoom(room string) string {
	rest, ok := strings.CutPrefix(room, media.RoomPrefix)
	if !ok {
		return ""
	}
	campaignID, _, ok := strings.Cut(rest, "-")
	if !ok {
		return ""
	}
	return campaignID
}

// MediaRoom returns the LiveKit room of the campaign's live session.
func (h *Hub) MediaRoom(campaignID string) (string, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || !r.live {
		return "", false
	}
	return r.mediaRoom, true
}

// isCurrentMediaRoom reports whether room belongs to a live session.
func (h *Hub) isCurrentMediaRoom(room string) bool {
	current, ok := h.MediaRoom(campaignOfMediaRoom(room))
	return ok && current == room
}

// DeleteStaleMediaRoom deletes room unless it belongs to a live session.
func (h *Hub) DeleteStaleMediaRoom(room string) {
	if !h.isCurrentMediaRoom(room) {
		h.async("DeleteRoom", func(ctx context.Context, m MediaRooms) error { return m.DeleteRoom(ctx, room) })
	}
}

// CleanupStaleMediaRooms deletes this application's LiveKit rooms that
// belong to no live session, e.g. left behind by a restart, which must end
// live sessions. It retries while LiveKit is starting.
func (h *Hub) CleanupStaleMediaRooms(ctx context.Context) {
	if h.media == nil {
		return
	}
	delay := 2 * time.Second
	for attempt := 1; ; attempt++ {
		callCtx, cancel := context.WithTimeout(ctx, mediaCallTimeout)
		rooms, err := h.media.ListRooms(callCtx)
		cancel()
		if err == nil {
			for _, room := range rooms {
				if strings.HasPrefix(room, media.RoomPrefix) {
					h.DeleteStaleMediaRoom(room)
				}
			}
			return
		}
		if attempt == 8 {
			h.logger.Warn("could not clean up stale LiveKit rooms", "error", err)
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
}

// join adds c to its campaign and sends everyone (including c) a snapshot.
func (h *Hub) join(c *client) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return errShuttingDown
	}
	r := h.rooms[c.campaignID]
	if r == nil {
		r = &room{clients: map[*client]struct{}{}}
		h.rooms[c.campaignID] = r
	}
	if len(r.clients) >= MaxConnectionsPerCampaign {
		return errCampaignFull
	}
	r.clients[c] = struct{}{}
	h.active.Add(1)
	h.changed(r)
	return nil
}

// leave removes c. A live session survives everyone (including the DM)
// disconnecting; it ends only explicitly, on campaign deletion or restart.
func (h *Hub) leave(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[c.campaignID]
	if r == nil {
		return
	}
	if _, ok := r.clients[c]; !ok {
		return
	}
	delete(r.clients, c)
	h.active.Done()
	if h.dropIfIdle(c.campaignID, r) {
		return
	}
	h.changed(r)
}

// dropIfIdle forgets an empty room unless it holds something to keep: a scene
// or image the DM showed before starting must survive the DM moving between
// pages, when one connection closes before the next opens. Caller holds h.mu.
func (h *Hub) dropIfIdle(campaignID string, r *room) bool {
	if len(r.clients) > 0 || r.live || r.scene != nil || r.presentation != nil {
		return false
	}
	delete(h.rooms, campaignID)
	return true
}

// start makes the session live, admitting everyone waiting (D19). Starting a
// live session is a no-op.
func (h *Hub) start(campaignID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || r.live {
		return
	}
	r.live, r.startedAt, r.mediaRoom = true, h.now().UTC(), mediaRoomName(campaignID)
	h.logger.Info("live session started", "campaign_id", campaignID)
	h.changed(r)
}

// end stops the session; connected guests return to the waiting room.
func (h *Hub) end(campaignID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || !r.live {
		return
	}
	room := r.mediaRoom
	r.live, r.startedAt, r.mediaRoom = false, time.Time{}, ""
	r.clearScene()
	r.clearPresentation()
	r.rolls = nil
	h.async("DeleteRoom", func(ctx context.Context, m MediaRooms) error { return m.DeleteRoom(ctx, room) })
	h.logger.Info("live session ended", "campaign_id", campaignID)
	h.changed(r)
}

// loadScene reads a scene and its tokens. Caller holds h.mu: loading under
// the lock orders it with concurrent edits, whose notifications wait for it.
func (h *Hub) loadScene(ctx context.Context, r *room, campaignID, sceneID string) error {
	sc, err := h.scenes.Get(ctx, campaignID, sceneID)
	if err != nil {
		return err
	}
	tokens, err := h.scenes.Tokens(ctx, sceneID)
	if err != nil {
		return err
	}
	r.scene, r.tokens = &sc, tokens
	return nil
}

// shareScene shows a scene of the campaign to everyone.
func (h *Hub) shareScene(ctx context.Context, campaignID, sceneID string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || h.scenes == nil {
		return errNotAllowed
	}
	if err := h.loadScene(ctx, r, campaignID, sceneID); err != nil {
		return err
	}
	h.changed(r)
	return nil
}

// moveToken places a token of the shared scene at (x, y). Guests may move
// only visible tokens, and only while admitted. Last accepted move wins.
func (h *Hub) moveToken(ctx context.Context, c *client, tokenID string, x, y float64) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[c.campaignID]
	if r == nil || r.scene == nil || h.scenes == nil || (c.role == RoleGuest && !r.live) {
		return errNoSuchToken
	}
	i := slices.IndexFunc(r.tokens, func(t tabletop.Token) bool { return t.ID == tokenID })
	if i < 0 || (c.role == RoleGuest && !r.guestCanSee(r.tokens[i])) {
		return errNoSuchToken
	}
	if !tabletop.ValidPlacement(x, y, r.tokens[i].Size, r.scene.Map.Width, r.scene.Map.Height) {
		return errBadPosition
	}
	// Guests cannot move a token out of what they are shown (PRODUCT).
	if c.role == RoleGuest && r.scene.Visibility != nil && !r.scene.Visibility.Contains(x, y) {
		return errBadPosition
	}
	// Persisted before anyone is told (ARCHITECTURE).
	if err := h.scenes.MoveToken(ctx, r.scene.ID, tokenID, x, y); errors.Is(err, tabletop.ErrTokenNotFound) {
		return errNoSuchToken
	} else if err != nil {
		return err
	}
	r.tokens[i].X, r.tokens[i].Y = x, y
	h.changed(r)
	return nil
}

// setVisibility changes the visibility window of the shared scene, which the
// DM names so that a stale command cannot change a scene shared since; nil
// reveals the whole map. Persisted before anyone is told.
func (h *Hub) setVisibility(ctx context.Context, campaignID, sceneID string, v *tabletop.Rect) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || r.scene == nil || r.scene.ID != sceneID || h.scenes == nil {
		return errNoSuchScene
	}
	if v != nil && !tabletop.ValidVisibility(*v, r.scene.Map.Width, r.scene.Map.Height) {
		return errBadVisibility
	}
	if err := h.scenes.StoreVisibility(ctx, sceneID, v); errors.Is(err, tabletop.ErrNotFound) {
		return errNoSuchScene
	} else if err != nil {
		return err
	}
	r.scene.Visibility = v
	h.changed(r)
	return nil
}

// present shows everyone an image from the DM's library, replacing any
// presentation. Looked up under the lock so that it is ordered with the
// image's deletion (AssetDeleted).
func (h *Hub) present(ctx context.Context, c *client, assetID string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[c.campaignID]
	if r == nil || h.assets == nil || c.role != RoleDM {
		return errNotAllowed
	}
	a, err := h.assets.Get(ctx, c.dmID, assetID)
	if errors.Is(err, asset.ErrNotFound) {
		return errNoSuchAsset
	} else if err != nil {
		return err
	}
	r.presentation = &Presentation{AssetID: a.ID, Width: a.Width, Height: a.Height}
	r.presenterDM = c.dmID
	h.changed(r)
	return nil
}

// stopPresenting ends the presentation. Idempotent.
func (h *Hub) stopPresenting(campaignID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[campaignID]; r != nil && r.presentation != nil {
		r.clearPresentation()
		h.changed(r)
	}
}

// AssetDeleted ends presentations of an image the DM deleted.
func (h *Hub) AssetDeleted(dmID, assetID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for id, r := range h.rooms {
		if r.presentation != nil && r.presentation.AssetID == assetID && r.presenterDM == dmID {
			r.clearPresentation()
			if !h.dropIfIdle(id, r) {
				h.changed(r)
			}
		}
	}
}

// stopSharing hides the shared scene. Idempotent.
func (h *Hub) stopSharing(campaignID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[campaignID]; r != nil && r.scene != nil {
		r.scene = nil
		h.changed(r)
	}
}

// SceneDeleted stops sharing a deleted scene.
func (h *Hub) SceneDeleted(campaignID, sceneID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[campaignID]; r != nil && r.scene != nil && r.scene.ID == sceneID {
		r.clearScene()
		if !h.dropIfIdle(campaignID, r) {
			h.changed(r)
		}
	}
}

// SceneUpdated reloads the shared scene after the DM edits it or its tokens.
func (h *Hub) SceneUpdated(campaignID, sceneID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || r.scene == nil || r.scene.ID != sceneID {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), mediaCallTimeout)
	defer cancel()
	if err := h.loadScene(ctx, r, campaignID, sceneID); err != nil {
		// Deleted meanwhile, or the database failed: stop sharing rather
		// than show stale state.
		h.logger.Warn("reload shared scene", "campaign_id", campaignID, "error", err)
		r.clearScene()
	}
	h.changed(r)
}

// GuestAsset reports whether guests of the campaign may fetch an image: the
// presented image, the shared scene's map, or the image of a token they can
// see (not hidden, inside the visibility window), while the session is live.
// It returns the DM who owns the image.
func (h *Hub) GuestAsset(campaignID, assetID string) (dmID string, ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	if r == nil || !r.live {
		return "", false
	}
	if r.presentation != nil && r.presentation.AssetID == assetID {
		return r.presenterDM, true
	}
	if r.scene == nil {
		return "", false
	}
	if r.scene.Map.AssetID == assetID {
		return r.scene.DMID, true
	}
	for _, t := range r.tokens {
		if r.guestCanSee(t) && t.AssetID != nil && *t.AssetID == assetID {
			return r.scene.DMID, true
		}
	}
	return "", false
}

// resend sends c a fresh snapshot.
func (h *Hub) resend(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[c.campaignID]; r != nil {
		c.deliver(r.snapshotFor(c))
	}
}

// GuestRemoved disconnects every connection of a removed guest.
func (h *Hub) GuestRemoved(campaignID, guestID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[campaignID]; r != nil {
		if r.live {
			room, identity := r.mediaRoom, guestIdentity(guestID)
			h.async("RemoveParticipant", func(ctx context.Context, m MediaRooms) error {
				return m.RemoveParticipant(ctx, room, identity)
			})
		}
		for c := range r.clients {
			if c.role == RoleGuest && c.guestID == guestID {
				c.close(CloseRemoved, "removed by the game master")
			}
		}
	}
}

// CampaignDeleted ends the campaign's session and disconnects everyone.
func (h *Hub) CampaignDeleted(campaignID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[campaignID]; r != nil {
		if r.live {
			room := r.mediaRoom
			h.async("DeleteRoom", func(ctx context.Context, m MediaRooms) error { return m.DeleteRoom(ctx, room) })
		}
		r.live, r.mediaRoom = false, ""
		r.clearScene()
		r.clearPresentation()
		r.rolls = nil
		for c := range r.clients {
			c.close(CloseCampaignDeleted, "campaign deleted")
		}
		h.dropIfIdle(campaignID, r)
	}
}

// Live reports whether a campaign's session is live.
func (h *Hub) Live(campaignID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[campaignID]
	return r != nil && r.live
}

// Shutdown ends every live session, closes every connection with "going
// away" (clients reconnect to the restarted server) and waits for the
// connections to finish, or for ctx.
func (h *Hub) Shutdown(ctx context.Context) {
	h.mu.Lock()
	h.closed = true
	for _, r := range h.rooms {
		if r.live {
			room := r.mediaRoom
			h.async("DeleteRoom", func(ctx context.Context, m MediaRooms) error { return m.DeleteRoom(ctx, room) })
		}
		r.live, r.mediaRoom = false, ""
		for c := range r.clients {
			c.close(websocket.StatusGoingAway, "server restarting")
		}
	}
	h.mu.Unlock()
	done := make(chan struct{})
	go func() { h.active.Wait(); h.background.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

// changed records a state change and sends everyone their snapshot. Caller
// holds h.mu.
func (h *Hub) changed(r *room) {
	for c := range r.clients {
		c.deliver(r.snapshotFor(c))
	}
}

// snapshotFor builds c's view. Caller holds h.mu.
func (r *room) snapshotFor(c *client) []byte {
	c.rev++
	st := State{
		You:          You{Role: c.role, GuestID: c.guestID, DisplayName: c.displayName, Admitted: c.role == RoleDM || r.live},
		Session:      SessionState{Live: r.live},
		Participants: []Participant{},
		Rolls:        []Roll{},
	}
	if r.live {
		t := r.startedAt
		st.Session.StartedAt = &t
	}
	if st.You.Admitted {
		dm := false
		seen := map[string]bool{}
		for o := range r.clients {
			switch {
			case o.role == RoleDM:
				dm = true
			case !seen[o.guestID]:
				seen[o.guestID] = true
				st.Participants = append(st.Participants, Participant{GuestID: o.guestID, DisplayName: o.displayName})
			}
		}
		slices.SortFunc(st.Participants, func(a, b Participant) int {
			return cmp.Or(cmp.Compare(a.DisplayName, b.DisplayName), cmp.Compare(a.GuestID, b.GuestID))
		})
		st.DMConnected = &dm
		if r.scene != nil {
			// Tokens guests cannot see (hidden, or outside the visibility
			// window) never reach them, not even their IDs.
			tokens := make([]tabletop.Token, 0, len(r.tokens))
			for _, t := range r.tokens {
				if c.role == RoleDM || r.guestCanSee(t) {
					tokens = append(tokens, t)
				}
			}
			st.Scene = &SharedScene{
				ID: r.scene.ID, Name: r.scene.Name, Map: r.scene.Map,
				Visibility: r.scene.Visibility, Tokens: tokens,
			}
		}
		st.Presentation = r.presentation
		for _, roll := range r.rolls {
			if roll.visibleTo(c) {
				st.Rolls = append(st.Rolls, roll)
			}
		}
	}
	b, err := json.Marshal(SnapshotMessage{Type: MsgSnapshot, Protocol: ProtocolVersion, Rev: c.rev, State: st})
	if err != nil {
		panic(err) // plain structs; cannot fail
	}
	return b
}
