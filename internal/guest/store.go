// Package guest manages shared campaign invitations and the accountless,
// campaign-scoped guest identities created by joining through them.
//
// Invitation secrets and guest credentials are 256-bit random values that are
// stored only as SHA-256 hashes. DM operations are scoped to campaigns the DM
// owns; guest operations are scoped to the campaign the credential belongs to.
package guest

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/chryzmo/gaming-table/internal/token"
)

// Limits.
const (
	MaxDisplayNameChars  = 32
	MaxGuestsPerCampaign = 50
	// lastSeenResolution throttles last_seen_at writes.
	lastSeenResolution = time.Hour
)

// Errors returned by Store.
var (
	ErrNotFound          = errors.New("not found")
	ErrInvalidInvitation = errors.New("invitation is invalid or has been revoked")
	ErrInvalidName       = fmt.Errorf("display name must be 1-%d characters without control characters", MaxDisplayNameChars)
	ErrCampaignFull      = fmt.Errorf("a campaign can have at most %d guests", MaxGuestsPerCampaign)
	ErrNoGuest           = errors.New("not a guest of this campaign")
)

// NormalizeDisplayName trims and validates a guest display name.
func NormalizeDisplayName(s string) (string, error) {
	name := strings.TrimSpace(s)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > MaxDisplayNameChars ||
		strings.ContainsFunc(name, unicode.IsControl) {
		return "", ErrInvalidName
	}
	return name, nil
}

// Invitation describes a campaign's shared invitation, never its secret.
type Invitation struct {
	ID        *string    `json:"id"`
	Active    bool       `json:"active"`
	CreatedAt *time.Time `json:"createdAt"`
}

// CampaignRef identifies a campaign to a guest.
type CampaignRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Guest is a campaign-scoped guest identity.
type Guest struct {
	ID          string    `json:"id"`
	DisplayName string    `json:"displayName"`
	CreatedAt   time.Time `json:"createdAt"`
	LastSeenAt  time.Time `json:"lastSeenAt"`
}

// Store persists invitations and guests.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// NewStore returns a Store backed by db.
func NewStore(db *sql.DB) *Store {
	return &Store{db: db, now: time.Now}
}

func (s *Store) inTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

type querier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// requireOwner returns ErrNotFound unless dmID owns campaignID.
func requireOwner(ctx context.Context, q querier, dmID, campaignID string) error {
	var one int
	err := q.QueryRowContext(ctx, `SELECT 1 FROM campaigns WHERE id = ? AND dm_id = ?`, campaignID, dmID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

// --- DM operations ---

// Invitation returns the state of a campaign's invitation.
func (s *Store) Invitation(ctx context.Context, dmID, campaignID string) (Invitation, error) {
	if err := requireOwner(ctx, s.db, dmID, campaignID); err != nil {
		return Invitation{}, err
	}
	var id string
	var created int64
	err := s.db.QueryRowContext(ctx, `SELECT id, created_at FROM invitations WHERE campaign_id = ? AND revoked_at IS NULL`, campaignID).Scan(&id, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return Invitation{}, nil
	}
	if err != nil {
		return Invitation{}, fmt.Errorf("get invitation: %w", err)
	}
	t := time.UnixMilli(created).UTC()
	return Invitation{ID: &id, Active: true, CreatedAt: &t}, nil
}

// CreateInvitation creates a new invitation for the campaign, revoking any
// active one, and returns its secret. The secret cannot be retrieved later.
func (s *Store) CreateInvitation(ctx context.Context, dmID, campaignID string) (string, Invitation, error) {
	id := token.NewID()
	secret := token.NewSecret()
	now := s.now()
	err := s.inTx(ctx, func(tx *sql.Tx) error {
		if err := requireOwner(ctx, tx, dmID, campaignID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE invitations SET revoked_at = ? WHERE campaign_id = ? AND revoked_at IS NULL`,
			now.UnixMilli(), campaignID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO invitations (id, campaign_id, secret_hash, created_at) VALUES (?, ?, ?, ?)`,
			id, campaignID, token.Hash(secret), now.UnixMilli())
		return err
	})
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return "", Invitation{}, err
		}
		return "", Invitation{}, fmt.Errorf("create invitation: %w", err)
	}
	t := time.UnixMilli(now.UnixMilli()).UTC()
	return secret, Invitation{ID: &id, Active: true, CreatedAt: &t}, nil
}

// RevokeInvitation revokes the campaign's active invitation, if any. Guests
// who already joined are unaffected.
func (s *Store) RevokeInvitation(ctx context.Context, dmID, campaignID string) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if err := requireOwner(ctx, tx, dmID, campaignID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE invitations SET revoked_at = ? WHERE campaign_id = ? AND revoked_at IS NULL`,
			s.now().UnixMilli(), campaignID)
		return err
	})
}

// Guests lists the campaign's guests, oldest first.
func (s *Store) Guests(ctx context.Context, dmID, campaignID string) ([]Guest, error) {
	if err := requireOwner(ctx, s.db, dmID, campaignID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, display_name, created_at, last_seen_at FROM guests
		WHERE campaign_id = ? ORDER BY created_at, id`, campaignID)
	if err != nil {
		return nil, fmt.Errorf("list guests: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []Guest{}
	for rows.Next() {
		g, err := scanGuest(rows)
		if err != nil {
			return nil, fmt.Errorf("list guests: %w", err)
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// RemoveGuest deletes a guest identity, revoking its credential.
func (s *Store) RemoveGuest(ctx context.Context, dmID, campaignID, guestID string) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if err := requireOwner(ctx, tx, dmID, campaignID); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM guests WHERE id = ? AND campaign_id = ?`, guestID, campaignID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// --- guest operations ---

// CredentialFunc returns the browser's guest credential for a campaign, or "".
type CredentialFunc func(campaignID string) string

// LookupResult describes what an invitation link leads to.
type LookupResult struct {
	Campaign CampaignRef
	// Active is false when the invitation was revoked; such a link is only
	// usable by a guest who already joined.
	Active bool
	// Guest is the browser's existing identity in the campaign, if any.
	Guest *Guest
}

type invitationRow struct {
	campaign CampaignRef
	revoked  bool
}

func lookupInvitation(ctx context.Context, q querier, secret string) (invitationRow, error) {
	var r invitationRow
	err := q.QueryRowContext(ctx, `SELECT c.id, c.name, i.revoked_at IS NOT NULL FROM invitations i
		JOIN campaigns c ON c.id = i.campaign_id WHERE i.secret_hash = ?`, token.Hash(secret)).
		Scan(&r.campaign.ID, &r.campaign.Name, &r.revoked)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrInvalidInvitation
	}
	return r, err
}

func guestByCredential(ctx context.Context, q querier, campaignID, credential string) (*Guest, error) {
	if credential == "" {
		return nil, nil
	}
	g, err := scanGuest(q.QueryRowContext(ctx, `SELECT id, display_name, created_at, last_seen_at FROM guests
		WHERE campaign_id = ? AND credential_hash = ?`, campaignID, token.Hash(credential)))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &g, nil
}

// Lookup resolves an invitation secret. A revoked invitation is reported as
// ErrInvalidInvitation (indistinguishable from an unknown one) unless the
// browser already holds a guest identity in that campaign.
func (s *Store) Lookup(ctx context.Context, secret string, credentialFor CredentialFunc) (LookupResult, error) {
	inv, err := lookupInvitation(ctx, s.db, secret)
	if err != nil {
		return LookupResult{}, err
	}
	g, err := guestByCredential(ctx, s.db, inv.campaign.ID, credentialFor(inv.campaign.ID))
	if err != nil {
		return LookupResult{}, fmt.Errorf("lookup guest: %w", err)
	}
	if inv.revoked && g == nil {
		return LookupResult{}, ErrInvalidInvitation
	}
	return LookupResult{Campaign: inv.campaign, Active: !inv.revoked, Guest: g}, nil
}

// JoinResult is the outcome of Join.
type JoinResult struct {
	Campaign CampaignRef
	Guest    Guest
	// Credential is set when a new identity was created; it belongs only in
	// the guest's HttpOnly cookie.
	Credential string
}

// Join admits a browser to a campaign through an invitation. A browser that
// already holds an identity in the campaign keeps it (its display name is
// updated), even if the invitation has since been revoked. Otherwise the
// invitation must be active, and a new identity is created.
func (s *Store) Join(ctx context.Context, secret, displayName string, credentialFor CredentialFunc) (JoinResult, error) {
	name, err := NormalizeDisplayName(displayName)
	if err != nil {
		return JoinResult{}, err
	}
	now := s.now().UnixMilli()
	var res JoinResult
	err = s.inTx(ctx, func(tx *sql.Tx) error {
		inv, err := lookupInvitation(ctx, tx, secret)
		if err != nil {
			return err
		}
		res.Campaign = inv.campaign
		existing, err := guestByCredential(ctx, tx, inv.campaign.ID, credentialFor(inv.campaign.ID))
		if err != nil {
			return err
		}
		if existing != nil {
			g, err := scanGuest(tx.QueryRowContext(ctx, `UPDATE guests SET display_name = ?, last_seen_at = ?
				WHERE id = ? RETURNING id, display_name, created_at, last_seen_at`, name, now, existing.ID))
			res.Guest = g
			return err
		}
		if inv.revoked {
			return ErrInvalidInvitation
		}
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM guests WHERE campaign_id = ?`, inv.campaign.ID).Scan(&n); err != nil {
			return err
		}
		if n >= MaxGuestsPerCampaign {
			return ErrCampaignFull
		}
		credential := token.NewSecret()
		g, err := scanGuest(tx.QueryRowContext(ctx, `INSERT INTO guests (id, campaign_id, display_name, credential_hash, created_at, last_seen_at)
			VALUES (?, ?, ?, ?, ?, ?) RETURNING id, display_name, created_at, last_seen_at`,
			token.NewID(), inv.campaign.ID, name, token.Hash(credential), now, now))
		res.Guest, res.Credential = g, credential
		return err
	})
	if err != nil {
		if errors.Is(err, ErrInvalidInvitation) || errors.Is(err, ErrCampaignFull) {
			return JoinResult{}, err
		}
		return JoinResult{}, fmt.Errorf("join: %w", err)
	}
	return res, nil
}

// GuestSession returns the guest identity for a credential in a campaign and
// records activity. It returns ErrNoGuest for unknown or removed credentials,
// and for credentials belonging to a different campaign.
func (s *Store) GuestSession(ctx context.Context, campaignID, credential string) (CampaignRef, Guest, error) {
	g, err := guestByCredential(ctx, s.db, campaignID, credential)
	if err != nil {
		return CampaignRef{}, Guest{}, fmt.Errorf("guest session: %w", err)
	}
	if g == nil {
		return CampaignRef{}, Guest{}, ErrNoGuest
	}
	c := CampaignRef{ID: campaignID}
	if err := s.db.QueryRowContext(ctx, `SELECT name FROM campaigns WHERE id = ?`, campaignID).Scan(&c.Name); err != nil {
		return CampaignRef{}, Guest{}, fmt.Errorf("guest session: %w", err)
	}
	now := s.now()
	if now.Sub(g.LastSeenAt) >= lastSeenResolution {
		if _, err := s.db.ExecContext(ctx, `UPDATE guests SET last_seen_at = ? WHERE id = ?`, now.UnixMilli(), g.ID); err == nil {
			g.LastSeenAt = time.UnixMilli(now.UnixMilli()).UTC()
		}
	}
	return c, *g, nil
}

// Exists reports whether guestID is a guest of campaignID.
func (s *Store) Exists(ctx context.Context, campaignID, guestID string) (bool, error) {
	var one int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM guests WHERE id = ? AND campaign_id = ?`, guestID, campaignID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func scanGuest(row interface{ Scan(...any) error }) (Guest, error) {
	var g Guest
	var created, seen int64
	if err := row.Scan(&g.ID, &g.DisplayName, &created, &seen); err != nil {
		return Guest{}, err
	}
	g.CreatedAt, g.LastSeenAt = time.UnixMilli(created).UTC(), time.UnixMilli(seen).UTC()
	return g, nil
}
