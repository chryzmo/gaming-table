package tabletop

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/chryzmo/gaming-table/internal/token"
)

// Token limits.
const (
	MaxTokensPerScene = 200
	MaxLabelChars     = 32
	// MinTokenSize is the smallest diameter, in map pixels.
	MinTokenSize = 4
)

// Colors a token may have. The client maps each name to its palette.
var Colors = []string{"red", "orange", "yellow", "green", "teal", "blue", "purple", "gray"}

// Arts are the starter silhouettes bundled with the application, served as
// /tokens/<name>.svg by the frontend (web/public/tokens). Keep in sync with
// those files and with tokenArts in web/src/api.ts; tests check both.
var Arts = []string{
	"archer", "beast", "cleric", "dragon", "fighter", "ghost",
	"giant", "goblin", "rogue", "spellcaster", "spider", "undead",
}

// Errors about tokens.
var (
	ErrTokenNotFound    = errors.New("token not found")
	ErrInvalidArt       = errors.New("unknown starter art")
	ErrArtAndImage      = errors.New("a token shows starter art or an image, not both")
	ErrInvalidLabel     = fmt.Errorf("token label must be 1-%d characters without control characters", MaxLabelChars)
	ErrInvalidColor     = errors.New("unknown token color")
	ErrInvalidPlacement = errors.New("token must be on the map, at least 4 pixels and at most the map's size")
	ErrTooManyTokens    = fmt.Errorf("a scene can have at most %d tokens", MaxTokensPerScene)
)

// Token is a piece on a scene. X and Y are its centre and Size its diameter,
// in pixels of the scene's map image.
type Token struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Color string `json:"color"`
	// AssetID is an image in the DM's library shown instead of the coloured
	// disc, or nil.
	AssetID *string `json:"assetId"`
	// Art is one of Arts, drawn on the coloured disc, or nil. A token never
	// has both Art and AssetID.
	Art    *string `json:"art"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Size   float64 `json:"size"`
	Hidden bool    `json:"hidden"`
}

// NewToken is a token to add. Hidden defaults to false; AssetID and Art are
// optional and exclusive.
type NewToken struct {
	Label   string
	Color   string
	AssetID string
	Art     string
	X, Y    float64
	Size    float64
	Hidden  bool
}

// TokenChange edits a token; nil fields are unchanged.
type TokenChange struct {
	Label  *string
	Color  *string
	X, Y   *float64
	Size   *float64
	Hidden *bool
}

// NormalizeLabel trims and validates a token label.
func NormalizeLabel(s string) (string, error) {
	label := strings.TrimSpace(s)
	if label == "" || !utf8.ValidString(label) || utf8.RuneCountInString(label) > MaxLabelChars ||
		strings.ContainsFunc(label, unicode.IsControl) {
		return "", ErrInvalidLabel
	}
	return label, nil
}

// ValidPlacement reports whether a token centred at (x, y) with the given
// diameter fits a map of w×h pixels: the centre must be on the map (edges
// included) and the size between MinTokenSize and the map's longer side.
func ValidPlacement(x, y, size float64, w, h int) bool {
	for _, v := range []float64{x, y, size} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return false
		}
	}
	return x >= 0 && x <= float64(w) && y >= 0 && y <= float64(h) &&
		size >= MinTokenSize && size <= float64(max(w, h))
}

const tokenColumns = `id, label, color, asset_id, art, x, y, size, hidden` //nolint:gosec // SQL column list (game tokens), not a credential

func scanToken(row interface{ Scan(...any) error }) (Token, error) {
	var t Token
	var asset, art sql.NullString
	if err := row.Scan(&t.ID, &t.Label, &t.Color, &asset, &art, &t.X, &t.Y, &t.Size, &t.Hidden); err != nil {
		return Token{}, err
	}
	if asset.Valid {
		t.AssetID = &asset.String
	}
	if art.Valid {
		t.Art = &art.String
	}
	return t, nil
}

// Tokens returns a scene's tokens in creation order (later ones are drawn on
// top). The caller must already have authorized access to the scene.
func (s *Store) Tokens(ctx context.Context, sceneID string) ([]Token, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+tokenColumns+` FROM tokens WHERE scene_id = ? ORDER BY created_at, rowid`, sceneID)
	if err != nil {
		return nil, fmt.Errorf("list tokens: %w", err)
	}
	defer func() { _ = rows.Close() }()
	tokens := []Token{}
	for rows.Next() {
		t, err := scanToken(rows)
		if err != nil {
			return nil, fmt.Errorf("list tokens: %w", err)
		}
		tokens = append(tokens, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list tokens: %w", err)
	}
	return tokens, nil
}

// ownedScene returns a scene in one of dmID's campaigns.
func (s *Store) ownedScene(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, dmID, campaignID, sceneID string,
) (Scene, error) {
	if !idPattern.MatchString(sceneID) {
		return Scene{}, ErrNotFound
	}
	sc, err := scan(q.QueryRowContext(ctx, selectScenes+` WHERE s.id = ? AND s.campaign_id = ? AND c.dm_id = ?`,
		sceneID, campaignID, dmID))
	if errors.Is(err, sql.ErrNoRows) {
		return Scene{}, ErrNotFound
	}
	if err != nil {
		return Scene{}, fmt.Errorf("get scene: %w", err)
	}
	return sc, nil
}

// ListTokens returns the tokens of a scene in one of dmID's campaigns.
func (s *Store) ListTokens(ctx context.Context, dmID, campaignID, sceneID string) ([]Token, error) {
	if _, err := s.ownedScene(ctx, s.db, dmID, campaignID, sceneID); err != nil {
		return nil, err
	}
	return s.Tokens(ctx, sceneID)
}

// CreateToken adds a token to a scene in one of dmID's campaigns. An image,
// if given, must be in dmID's library; starter art must be one of Arts.
func (s *Store) CreateToken(ctx context.Context, dmID, campaignID, sceneID string, n NewToken) (Token, error) {
	label, err := NormalizeLabel(n.Label)
	if err != nil {
		return Token{}, err
	}
	if !slices.Contains(Colors, n.Color) {
		return Token{}, ErrInvalidColor
	}
	var art any
	if n.Art != "" {
		if !slices.Contains(Arts, n.Art) {
			return Token{}, ErrInvalidArt
		}
		if n.AssetID != "" {
			return Token{}, ErrArtAndImage
		}
		art = n.Art
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Token{}, fmt.Errorf("create token: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	sc, err := s.ownedScene(ctx, tx, dmID, campaignID, sceneID)
	if err != nil {
		return Token{}, err
	}
	if !ValidPlacement(n.X, n.Y, n.Size, sc.Map.Width, sc.Map.Height) {
		return Token{}, ErrInvalidPlacement
	}
	var asset any
	if n.AssetID != "" {
		var owned bool
		if !idPattern.MatchString(n.AssetID) {
			return Token{}, ErrAssetNotFound
		}
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM assets WHERE id = ? AND dm_id = ?)`,
			n.AssetID, dmID).Scan(&owned); err != nil {
			return Token{}, fmt.Errorf("create token: %w", err)
		}
		if !owned {
			return Token{}, ErrAssetNotFound
		}
		asset = n.AssetID
	}
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM tokens WHERE scene_id = ?`, sceneID).Scan(&count); err != nil {
		return Token{}, fmt.Errorf("create token: %w", err)
	}
	if count >= MaxTokensPerScene {
		return Token{}, ErrTooManyTokens
	}
	now := s.now().UnixMilli()
	t, err := scanToken(tx.QueryRowContext(ctx, `INSERT INTO tokens
		(id, scene_id, asset_id, art, label, color, x, y, size, hidden, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING `+tokenColumns,
		token.NewID(), sceneID, asset, art, label, n.Color, n.X, n.Y, n.Size, n.Hidden, now, now))
	if err != nil {
		return Token{}, fmt.Errorf("create token: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Token{}, fmt.Errorf("create token: %w", err)
	}
	return t, nil
}

// UpdateToken edits a token on a scene in one of dmID's campaigns.
func (s *Store) UpdateToken(ctx context.Context, dmID, campaignID, sceneID, id string, c TokenChange) (Token, error) {
	if !idPattern.MatchString(id) {
		return Token{}, ErrTokenNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Token{}, fmt.Errorf("update token: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	sc, err := s.ownedScene(ctx, tx, dmID, campaignID, sceneID)
	if err != nil {
		return Token{}, err
	}
	t, err := scanToken(tx.QueryRowContext(ctx, `SELECT `+tokenColumns+` FROM tokens WHERE id = ? AND scene_id = ?`, id, sceneID))
	if errors.Is(err, sql.ErrNoRows) {
		return Token{}, ErrTokenNotFound
	}
	if err != nil {
		return Token{}, fmt.Errorf("update token: %w", err)
	}
	if c.Label != nil {
		if t.Label, err = NormalizeLabel(*c.Label); err != nil {
			return Token{}, err
		}
	}
	if c.Color != nil {
		if !slices.Contains(Colors, *c.Color) {
			return Token{}, ErrInvalidColor
		}
		t.Color = *c.Color
	}
	for _, f := range []struct {
		dst *float64
		src *float64
	}{{&t.X, c.X}, {&t.Y, c.Y}, {&t.Size, c.Size}} {
		if f.src != nil {
			*f.dst = *f.src
		}
	}
	if c.Hidden != nil {
		t.Hidden = *c.Hidden
	}
	if !ValidPlacement(t.X, t.Y, t.Size, sc.Map.Width, sc.Map.Height) {
		return Token{}, ErrInvalidPlacement
	}
	if _, err := tx.ExecContext(ctx, `UPDATE tokens SET label = ?, color = ?, x = ?, y = ?, size = ?, hidden = ?, updated_at = ?
		WHERE id = ?`, t.Label, t.Color, t.X, t.Y, t.Size, t.Hidden, s.now().UnixMilli(), id); err != nil {
		return Token{}, fmt.Errorf("update token: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Token{}, fmt.Errorf("update token: %w", err)
	}
	return t, nil
}

// DeleteToken removes a token from a scene in one of dmID's campaigns.
func (s *Store) DeleteToken(ctx context.Context, dmID, campaignID, sceneID, id string) error {
	if !idPattern.MatchString(id) {
		return ErrTokenNotFound
	}
	if _, err := s.ownedScene(ctx, s.db, dmID, campaignID, sceneID); err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM tokens WHERE id = ? AND scene_id = ?`, id, sceneID)
	if err != nil {
		return fmt.Errorf("delete token: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrTokenNotFound
	}
	return nil
}

// MoveToken stores a token's new centre. The caller has authorized the move
// and checked the position against the map.
func (s *Store) MoveToken(ctx context.Context, sceneID, id string, x, y float64) error {
	res, err := s.db.ExecContext(ctx, `UPDATE tokens SET x = ?, y = ?, updated_at = ? WHERE id = ? AND scene_id = ?`,
		x, y, s.now().UnixMilli(), id, sceneID)
	if err != nil {
		return fmt.Errorf("move token: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrTokenNotFound
	}
	return nil
}
