// Package tabletop manages a campaign's scenes: prepared battle maps built
// from images in the DM's library.
package tabletop

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"regexp"
	"time"

	"github.com/chryzmo/gaming-table/internal/campaign"
	"github.com/chryzmo/gaming-table/internal/token"
)

// MaxScenesPerCampaign bounds a campaign's scenes.
const MaxScenesPerCampaign = 200

// Errors returned by Store.
var (
	ErrNotFound = errors.New("scene not found")
	// ErrAssetNotFound means the image is not in the campaign owner's library.
	ErrAssetNotFound = errors.New("image not found in your library")
	ErrLimitReached  = fmt.Errorf("a campaign can have at most %d scenes", MaxScenesPerCampaign)
	// ErrInvalidVisibility means the rectangle is not within the map.
	ErrInvalidVisibility = errors.New("the visible area must be a rectangle of at least 1 pixel within the map")
)

var idPattern = regexp.MustCompile(`^[a-z2-7]{26}$`)

// Map is the image a scene shows, with its intrinsic size: map coordinates
// are pixels of this image.
type Map struct {
	AssetID string `json:"assetId"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
}

// Rect is a rectangle in map pixels; (X, Y) is its top-left corner.
type Rect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// Contains reports whether the point (x, y) is in r, edges included.
func (r Rect) Contains(x, y float64) bool {
	return x >= r.X && x <= r.X+r.Width && y >= r.Y && y <= r.Y+r.Height
}

// ValidVisibility reports whether r is a usable visibility window on a map of
// w×h pixels: finite, at least 1 pixel each way, and within the map.
func ValidVisibility(r Rect, w, h int) bool {
	for _, v := range []float64{r.X, r.Y, r.Width, r.Height} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return false
		}
	}
	return r.X >= 0 && r.Y >= 0 && r.Width >= 1 && r.Height >= 1 &&
		r.X+r.Width <= float64(w) && r.Y+r.Height <= float64(h)
}

// Scene is a prepared battle map.
type Scene struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Map  Map    `json:"map"`
	// Visibility is the part of the map players see, or nil when the whole
	// map is revealed. Tokens whose centre is outside it never reach players.
	Visibility *Rect     `json:"visibility"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
	// DMID owns the campaign (and so the image); never sent to clients.
	DMID string `json:"-"`
}

// Store persists scenes. Methods taking a dmID act only on campaigns that DM
// owns; a scene in someone else's campaign is indistinguishable from one that
// does not exist.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// NewStore returns a Store backed by db.
func NewStore(db *sql.DB) *Store {
	return &Store{db: db, now: time.Now}
}

const selectScenes = `SELECT s.id, s.name, s.asset_id, a.width, a.height,
	s.visible_x, s.visible_y, s.visible_width, s.visible_height, s.created_at, s.updated_at, c.dm_id
	FROM scenes s JOIN campaigns c ON c.id = s.campaign_id JOIN assets a ON a.id = s.asset_id`

func scan(row interface{ Scan(...any) error }) (Scene, error) {
	var s Scene
	var created, updated int64
	var vx, vy, vw, vh sql.NullFloat64
	if err := row.Scan(&s.ID, &s.Name, &s.Map.AssetID, &s.Map.Width, &s.Map.Height,
		&vx, &vy, &vw, &vh, &created, &updated, &s.DMID); err != nil {
		return Scene{}, err
	}
	// The schema keeps the four columns all set or all NULL.
	if vh.Valid {
		s.Visibility = &Rect{X: vx.Float64, Y: vy.Float64, Width: vw.Float64, Height: vh.Float64}
	}
	s.CreatedAt, s.UpdatedAt = time.UnixMilli(created).UTC(), time.UnixMilli(updated).UTC()
	return s, nil
}

// List returns the campaign's scenes, oldest first. It returns
// campaign.ErrNotFound unless dmID owns the campaign.
func (s *Store) List(ctx context.Context, dmID, campaignID string) ([]Scene, error) {
	var owned bool
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND dm_id = ?)`,
		campaignID, dmID).Scan(&owned); err != nil {
		return nil, fmt.Errorf("list scenes: %w", err)
	}
	if !owned {
		return nil, campaign.ErrNotFound
	}
	rows, err := s.db.QueryContext(ctx, selectScenes+` WHERE s.campaign_id = ? ORDER BY s.created_at, s.rowid`, campaignID)
	if err != nil {
		return nil, fmt.Errorf("list scenes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	scenes := []Scene{}
	for rows.Next() {
		sc, err := scan(rows)
		if err != nil {
			return nil, fmt.Errorf("list scenes: %w", err)
		}
		scenes = append(scenes, sc)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list scenes: %w", err)
	}
	return scenes, nil
}

// Get returns one of the campaign's scenes. The caller must already have
// authorized access to the campaign.
func (s *Store) Get(ctx context.Context, campaignID, id string) (Scene, error) {
	if !idPattern.MatchString(id) {
		return Scene{}, ErrNotFound
	}
	sc, err := scan(s.db.QueryRowContext(ctx, selectScenes+` WHERE s.id = ? AND s.campaign_id = ?`, id, campaignID))
	if errors.Is(err, sql.ErrNoRows) {
		return Scene{}, ErrNotFound
	}
	if err != nil {
		return Scene{}, fmt.Errorf("get scene: %w", err)
	}
	return sc, nil
}

// Create adds a scene showing assetID, an image in dmID's library, to one of
// dmID's campaigns.
func (s *Store) Create(ctx context.Context, dmID, campaignID, assetID, name string) (Scene, error) {
	name, err := campaign.NormalizeName(name)
	if err != nil {
		return Scene{}, err
	}
	if !idPattern.MatchString(assetID) {
		return Scene{}, ErrAssetNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Scene{}, fmt.Errorf("create scene: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	// Ownership is checked on both sides of the relationship: the campaign
	// and the image must belong to the same DM.
	var owned, assetOwned bool
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT
		EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND dm_id = ?2),
		EXISTS (SELECT 1 FROM assets WHERE id = ?3 AND dm_id = ?2),
		(SELECT count(*) FROM scenes WHERE campaign_id = ?1)`,
		campaignID, dmID, assetID).Scan(&owned, &assetOwned, &n); err != nil {
		return Scene{}, fmt.Errorf("create scene: %w", err)
	}
	switch {
	case !owned:
		return Scene{}, campaign.ErrNotFound
	case !assetOwned:
		return Scene{}, ErrAssetNotFound
	case n >= MaxScenesPerCampaign:
		return Scene{}, ErrLimitReached
	}
	now, id := s.now().UnixMilli(), token.NewID()
	if _, err := tx.ExecContext(ctx, `INSERT INTO scenes (id, campaign_id, asset_id, name, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)`, id, campaignID, assetID, name, now, now); err != nil {
		return Scene{}, fmt.Errorf("create scene: %w", err)
	}
	sc, err := scan(tx.QueryRowContext(ctx, selectScenes+` WHERE s.id = ?`, id))
	if err != nil {
		return Scene{}, fmt.Errorf("create scene: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Scene{}, fmt.Errorf("create scene: %w", err)
	}
	return sc, nil
}

// Rename changes the name of a scene in one of dmID's campaigns.
func (s *Store) Rename(ctx context.Context, dmID, campaignID, id, name string) (Scene, error) {
	name, err := campaign.NormalizeName(name)
	if err != nil {
		return Scene{}, err
	}
	if !idPattern.MatchString(id) {
		return Scene{}, ErrNotFound
	}
	res, err := s.db.ExecContext(ctx, `UPDATE scenes SET name = ?, updated_at = ?
		WHERE id = ? AND campaign_id = ? AND campaign_id IN (SELECT id FROM campaigns WHERE dm_id = ?)`,
		name, s.now().UnixMilli(), id, campaignID, dmID)
	if err != nil {
		return Scene{}, fmt.Errorf("rename scene: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Scene{}, ErrNotFound
	}
	return s.Get(ctx, campaignID, id)
}

// Delete removes a scene from one of dmID's campaigns. The image stays in
// the library.
func (s *Store) Delete(ctx context.Context, dmID, campaignID, id string) error {
	if !idPattern.MatchString(id) {
		return ErrNotFound
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM scenes
		WHERE id = ? AND campaign_id = ? AND campaign_id IN (SELECT id FROM campaigns WHERE dm_id = ?)`,
		id, campaignID, dmID)
	if err != nil {
		return fmt.Errorf("delete scene: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetVisibility sets the visibility window of a scene in one of dmID's
// campaigns; nil reveals the whole map.
func (s *Store) SetVisibility(ctx context.Context, dmID, campaignID, id string, v *Rect) (Scene, error) {
	if !idPattern.MatchString(id) {
		return Scene{}, ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Scene{}, fmt.Errorf("set visibility: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	sc, err := s.ownedScene(ctx, tx, dmID, campaignID, id)
	if err != nil {
		return Scene{}, err
	}
	if v != nil && !ValidVisibility(*v, sc.Map.Width, sc.Map.Height) {
		return Scene{}, ErrInvalidVisibility
	}
	if err := s.storeVisibility(ctx, tx, id, v); err != nil {
		return Scene{}, err
	}
	sc, err = scan(tx.QueryRowContext(ctx, selectScenes+` WHERE s.id = ?`, id))
	if err != nil {
		return Scene{}, fmt.Errorf("set visibility: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Scene{}, fmt.Errorf("set visibility: %w", err)
	}
	return sc, nil
}

// StoreVisibility sets a scene's visibility window. The caller has
// authorized the change and checked the rectangle against the map.
func (s *Store) StoreVisibility(ctx context.Context, sceneID string, v *Rect) error {
	return s.storeVisibility(ctx, s.db, sceneID, v)
}

func (s *Store) storeVisibility(ctx context.Context, q interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, sceneID string, v *Rect,
) error {
	var x, y, w, h any
	if v != nil {
		x, y, w, h = v.X, v.Y, v.Width, v.Height
	}
	res, err := q.ExecContext(ctx, `UPDATE scenes SET visible_x = ?, visible_y = ?, visible_width = ?, visible_height = ?,
		updated_at = ? WHERE id = ?`, x, y, w, h, s.now().UnixMilli(), sceneID)
	if err != nil {
		return fmt.Errorf("set visibility: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
