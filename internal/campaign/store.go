// Package campaign manages DM-owned campaigns. Every operation is scoped to
// the owning DM: a campaign that exists but belongs to someone else is
// indistinguishable from one that does not exist.
package campaign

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
	MaxNameChars      = 80
	MaxCampaignsPerDM = 200
)

// Errors returned by Store.
var (
	ErrNotFound     = errors.New("campaign not found")
	ErrInvalidName  = fmt.Errorf("campaign name must be 1-%d characters without control characters", MaxNameChars)
	ErrLimitReached = fmt.Errorf("a DM can have at most %d campaigns", MaxCampaignsPerDM)
)

// Campaign is a DM's campaign.
type Campaign struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// NormalizeName trims surrounding whitespace and validates a campaign name.
func NormalizeName(s string) (string, error) {
	name := strings.TrimSpace(s)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > MaxNameChars {
		return "", ErrInvalidName
	}
	if strings.ContainsFunc(name, unicode.IsControl) {
		return "", ErrInvalidName
	}
	return name, nil
}

// Store persists campaigns.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// NewStore returns a Store backed by db.
func NewStore(db *sql.DB) *Store {
	return &Store{db: db, now: time.Now}
}

const columns = `id, name, created_at, updated_at`

func scan(row interface{ Scan(...any) error }) (Campaign, error) {
	var c Campaign
	var created, updated int64
	if err := row.Scan(&c.ID, &c.Name, &created, &updated); err != nil {
		return Campaign{}, err
	}
	c.CreatedAt, c.UpdatedAt = time.UnixMilli(created).UTC(), time.UnixMilli(updated).UTC()
	return c, nil
}

// List returns the DM's campaigns ordered by name (case-insensitive).
func (s *Store) List(ctx context.Context, dmID string) ([]Campaign, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+columns+` FROM campaigns WHERE dm_id = ? ORDER BY name COLLATE NOCASE, id`, dmID)
	if err != nil {
		return nil, fmt.Errorf("list campaigns: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []Campaign{}
	for rows.Next() {
		c, err := scan(rows)
		if err != nil {
			return nil, fmt.Errorf("list campaigns: %w", err)
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// Get returns one of the DM's campaigns.
func (s *Store) Get(ctx context.Context, dmID, id string) (Campaign, error) {
	c, err := scan(s.db.QueryRowContext(ctx, `SELECT `+columns+` FROM campaigns WHERE id = ? AND dm_id = ?`, id, dmID))
	if errors.Is(err, sql.ErrNoRows) {
		return Campaign{}, ErrNotFound
	}
	if err != nil {
		return Campaign{}, fmt.Errorf("get campaign: %w", err)
	}
	return c, nil
}

// Create adds a campaign owned by dmID.
func (s *Store) Create(ctx context.Context, dmID, name string) (Campaign, error) {
	name, err := NormalizeName(name)
	if err != nil {
		return Campaign{}, err
	}
	now := s.now().UnixMilli()
	id := token.NewID()
	// The count check and insert share one IMMEDIATE transaction, so
	// concurrent requests cannot exceed the limit.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Campaign{}, fmt.Errorf("create campaign: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM campaigns WHERE dm_id = ?`, dmID).Scan(&n); err != nil {
		return Campaign{}, fmt.Errorf("count campaigns: %w", err)
	}
	if n >= MaxCampaignsPerDM {
		return Campaign{}, ErrLimitReached
	}
	c, err := scan(tx.QueryRowContext(ctx, `INSERT INTO campaigns (id, dm_id, name, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?) RETURNING `+columns, id, dmID, name, now, now))
	if err != nil {
		return Campaign{}, fmt.Errorf("create campaign: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Campaign{}, fmt.Errorf("create campaign: %w", err)
	}
	return c, nil
}

// Rename changes the name of one of the DM's campaigns.
func (s *Store) Rename(ctx context.Context, dmID, id, name string) (Campaign, error) {
	name, err := NormalizeName(name)
	if err != nil {
		return Campaign{}, err
	}
	c, err := scan(s.db.QueryRowContext(ctx, `UPDATE campaigns SET name = ?, updated_at = ?
		WHERE id = ? AND dm_id = ? RETURNING `+columns, name, s.now().UnixMilli(), id, dmID))
	if errors.Is(err, sql.ErrNoRows) {
		return Campaign{}, ErrNotFound
	}
	if err != nil {
		return Campaign{}, fmt.Errorf("rename campaign: %w", err)
	}
	return c, nil
}

// Delete permanently removes one of the DM's campaigns and, through foreign
// keys, everything that belongs to it.
func (s *Store) Delete(ctx context.Context, dmID, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM campaigns WHERE id = ? AND dm_id = ?`, id, dmID)
	if err != nil {
		return fmt.Errorf("delete campaign: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
