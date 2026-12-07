package session

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/coder/websocket"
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
)

// client is one WebSocket connection.
type client struct {
	campaignID  string
	role        Role
	guestID     string
	displayName string

	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once
	// Written once before done is closed; read only after.
	closeCode   websocket.StatusCode
	closeReason string
}

func newClient(campaignID string, role Role, guestID, displayName string) *client {
	return &client{
		campaignID: campaignID, role: role, guestID: guestID, displayName: displayName,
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
	live      bool
	startedAt time.Time
	rev       uint64
	clients   map[*client]struct{}
}

// Hub holds the live state of every campaign with connections or a live
// session.
type Hub struct {
	logger *slog.Logger
	now    func() time.Time

	mu     sync.Mutex
	rooms  map[string]*room
	closed bool
	active sync.WaitGroup
}

// NewHub returns an empty Hub.
func NewHub(logger *slog.Logger) *Hub {
	return &Hub{logger: logger, now: time.Now, rooms: map[string]*room{}}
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
	if len(r.clients) == 0 && !r.live {
		delete(h.rooms, c.campaignID)
		return
	}
	h.changed(r)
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
	r.live, r.startedAt = true, h.now().UTC()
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
	r.live, r.startedAt = false, time.Time{}
	h.logger.Info("live session ended", "campaign_id", campaignID)
	h.changed(r)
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
		r.live = false
		for c := range r.clients {
			c.close(CloseCampaignDeleted, "campaign deleted")
		}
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
		r.live = false
		for c := range r.clients {
			c.close(websocket.StatusGoingAway, "server restarting")
		}
	}
	h.mu.Unlock()
	done := make(chan struct{})
	go func() { h.active.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

// changed records a state change and sends everyone their snapshot. Caller
// holds h.mu.
func (h *Hub) changed(r *room) {
	r.rev++
	for c := range r.clients {
		c.deliver(r.snapshotFor(c))
	}
}

// snapshotFor builds c's view. Caller holds h.mu.
func (r *room) snapshotFor(c *client) []byte {
	st := State{
		You:          You{Role: c.role, GuestID: c.guestID, DisplayName: c.displayName, Admitted: c.role == RoleDM || r.live},
		Session:      SessionState{Live: r.live},
		Participants: []Participant{},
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
	}
	b, err := json.Marshal(SnapshotMessage{Type: MsgSnapshot, Protocol: ProtocolVersion, Rev: r.rev, State: st})
	if err != nil {
		panic(err) // plain structs; cannot fail
	}
	return b
}
