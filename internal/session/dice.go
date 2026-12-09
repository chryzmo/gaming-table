package session

import (
	"errors"
	"time"

	"github.com/chryzmo/gaming-table/internal/dice"
	"github.com/chryzmo/gaming-table/internal/token"
)

// Dice limits.
const (
	// maxRolls is how much of a session's dice history is kept.
	maxRolls = 100
	// Rolls allowed per participant per rollWindow.
	maxRollsPerWindow = 20
	rollWindow        = time.Minute
)

// Audiences of a roll.
const (
	// AudiencePublic shows the roll to everyone admitted.
	AudiencePublic = "public"
	// AudienceDM shows the roll to the roller and the DM.
	AudienceDM = "dm"
	// AudiencePrivate shows the roll to the roller only, not even the DM.
	AudiencePrivate = "private"
)

var (
	errNotLive      = errors.New("the session is not live")
	errRollsLimited = errors.New("too many rolls")
)

// Roller identifies who rolled: the DM, or a guest by ID.
type Roller struct {
	Role        Role   `json:"role"`
	GuestID     string `json:"guestId,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
}

// Roll is one dice roll of the live session, kept in memory with its
// audience. Recipients receive only the rolls they may see.
type Roll struct {
	ID       string    `json:"id"`
	At       time.Time `json:"at"`
	Roller   Roller    `json:"roller"`
	Audience string    `json:"audience"`
	dice.Result
}

func validAudience(a string) bool {
	return a == AudiencePublic || a == AudienceDM || a == AudiencePrivate
}

// rolledBy reports whether c is the roll's roller: the DM's connections, or
// any connection of the same guest.
func (r Roll) rolledBy(c *client) bool {
	if r.Roller.Role == RoleDM {
		return c.role == RoleDM
	}
	return c.role == RoleGuest && c.guestID == r.Roller.GuestID
}

// visibleTo reports whether c may see the roll. Caller checks that c is
// admitted.
func (r Roll) visibleTo(c *client) bool {
	switch r.Audience {
	case AudiencePublic:
		return true
	case AudienceDM:
		return c.role == RoleDM || r.rolledBy(c)
	default:
		return r.rolledBy(c)
	}
}

// roll rolls e for c and adds it to the session's history. Only admitted
// participants roll, during a live session. The new state goes only to
// those who may see the roll, so others cannot tell a private roll happened.
func (h *Hub) roll(c *client, e dice.Expression, audience string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[c.campaignID]
	if r == nil || !r.live {
		return errNotLive
	}
	key := c.campaignID + "/" + string(c.role) + "/" + c.guestID
	if blocked, _ := h.rollLimit.Blocked(key); blocked {
		return errRollsLimited
	}
	res, err := e.Roll()
	if err != nil {
		return err
	}
	h.rollLimit.Add(key)
	roll := Roll{
		ID: token.NewID(), At: h.now().UTC(), Audience: audience, Result: res,
		Roller: Roller{Role: c.role, GuestID: c.guestID, DisplayName: c.displayName},
	}
	if len(r.rolls) == maxRolls {
		r.rolls = append(r.rolls[:0], r.rolls[1:]...)
	}
	r.rolls = append(r.rolls, roll)
	for o := range r.clients {
		if roll.visibleTo(o) {
			o.deliver(r.snapshotFor(o))
		}
	}
	return nil
}
