// Package asset manages the images in each DM's library: maps, tokens and
// images to show. Every operation is scoped to the owning DM: an asset that
// exists but belongs to someone else is indistinguishable from one that does
// not exist. Files are stored under generated names; client-supplied names
// never reach the filesystem.
package asset

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/chryzmo/gaming-table/internal/token"
)

// Limits that are not configurable.
const (
	MaxNameChars   = 80
	MaxAssetsPerDM = 2000
)

// Kinds of asset. The kind only groups the library; any image can be used
// anywhere.
const (
	KindMap   = "map"
	KindToken = "token"
	KindImage = "image"
)

// Errors returned by Store.
var (
	ErrNotFound     = errors.New("asset not found")
	ErrInvalidName  = fmt.Errorf("asset name must be 1-%d characters without control characters", MaxNameChars)
	ErrInvalidKind  = errors.New("asset kind must be map, token or image")
	ErrTooManyBytes = errors.New("file is larger than the upload limit")
	ErrQuota        = errors.New("not enough storage space left")
	// ErrInUse means a scene or token still shows the image.
	ErrInUse        = errors.New("a scene or token uses this image; remove it first")
	ErrLimitReached = fmt.Errorf("a DM can have at most %d images", MaxAssetsPerDM)
)

// Asset describes an image in a DM's library.
type Asset struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	MIME   string `json:"mime"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Bytes  int64  `json:"bytes"`
	// FolderID is the folder holding the image, or nil.
	FolderID  *string   `json:"folderId"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	// Uses lists the scenes showing the image, as their map or on tokens.
	Uses   []Use `json:"uses"`
	sha256 string
}

// Use is one scene that shows an image: as its map, on tokens, or both.
type Use struct {
	CampaignID   string `json:"campaignId"`
	CampaignName string `json:"campaignName"`
	SceneID      string `json:"sceneId"`
	SceneName    string `json:"sceneName"`
	Map          bool   `json:"map"`
	Tokens       int    `json:"tokens"`
}

// InUseError is returned by Delete when scenes still show the image. It
// matches ErrInUse.
type InUseError struct{ Uses []Use }

func (e *InUseError) Error() string { return ErrInUse.Error() }

// Is makes errors.Is(err, ErrInUse) true.
func (e *InUseError) Is(target error) bool { return target == ErrInUse }

// ETag is a strong validator for the asset's bytes.
func (a Asset) ETag() string { return `"` + a.sha256 + `"` }

// Usage is a DM's storage use against their quota.
type Usage struct {
	Bytes      int64 `json:"bytes"`
	QuotaBytes int64 `json:"quotaBytes"`
	Count      int   `json:"count"`
	MaxCount   int   `json:"maxCount"`
}

// Limits configure uploads.
type Limits struct {
	// MaxUploadBytes bounds one file.
	MaxUploadBytes int64
	// QuotaBytes bounds the total size of one DM's library.
	QuotaBytes int64
}

// NormalizeName trims surrounding whitespace and validates an asset name.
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

// NameFromFilename derives a default display name from an uploaded file's
// name: the base name without its extension, shortened to fit.
func NameFromFilename(filename string) string {
	// The name comes from the browser, not this OS: parse it with slash-only
	// path rules so the result is the same on every server platform.
	base := path.Base(strings.ReplaceAll(strings.ToValidUTF8(filename, ""), `\`, "/"))
	base = strings.TrimSuffix(base, path.Ext(base))
	base = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, base)
	base = strings.TrimSpace(base)
	if !utf8.ValidString(base) || base == "" || base == "." || base == "/" {
		return "Untitled"
	}
	if r := []rune(base); len(r) > MaxNameChars {
		base = strings.TrimSpace(string(r[:MaxNameChars]))
	}
	return base
}

func validKind(k string) bool { return k == KindMap || k == KindToken || k == KindImage }

// idPattern matches token.NewID output. Checked before any path is built.
var idPattern = regexp.MustCompile(`^[a-z2-7]{26}$`)

// Store persists asset metadata in SQLite and bytes in a directory.
type Store struct {
	db     *sql.DB
	dir    string
	limits Limits
	now    func() time.Time
}

// NewStore returns a Store keeping files in dir, which is created if needed.
// Leftover temporary files from an interrupted upload are removed.
func NewStore(db *sql.DB, dir string, limits Limits) (*Store, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("create asset directory: %w", err)
	}
	tmp, err := filepath.Glob(filepath.Join(dir, "*.tmp"))
	if err != nil {
		return nil, fmt.Errorf("list temporary files: %w", err)
	}
	for _, f := range tmp {
		_ = os.Remove(f)
	}
	return &Store{db: db, dir: dir, limits: limits, now: time.Now}, nil
}

// Limits returns the configured upload limits.
func (s *Store) Limits() Limits { return s.limits }

const columns = `id, kind, name, mime, width, height, bytes, sha256, created_at, updated_at, folder_id`

func scan(row interface{ Scan(...any) error }) (Asset, error) {
	var a Asset
	var created, updated int64
	if err := row.Scan(&a.ID, &a.Kind, &a.Name, &a.MIME, &a.Width, &a.Height, &a.Bytes, &a.sha256, &created, &updated, &a.FolderID); err != nil {
		return Asset{}, err
	}
	a.CreatedAt, a.UpdatedAt = time.UnixMilli(created).UTC(), time.UnixMilli(updated).UTC()
	a.Uses = []Use{}
	return a, nil
}

// List returns the DM's assets, newest first.
func (s *Store) List(ctx context.Context, dmID string) ([]Asset, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+columns+` FROM assets WHERE dm_id = ? ORDER BY created_at DESC, id`, dmID)
	if err != nil {
		return nil, fmt.Errorf("list assets: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []Asset{}
	for rows.Next() {
		a, err := scan(rows)
		if err != nil {
			return nil, fmt.Errorf("list assets: %w", err)
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list assets: %w", err)
	}
	uses, err := s.uses(ctx, dmID, "")
	if err != nil {
		return nil, err
	}
	for i := range out {
		if u := uses[out[i].ID]; u != nil {
			out[i].Uses = u
		}
	}
	return out, nil
}

// Uses lists the scenes of the DM's campaigns that show one of their images.
func (s *Store) Uses(ctx context.Context, dmID, assetID string) ([]Use, error) {
	m, err := s.uses(ctx, dmID, assetID)
	if err != nil {
		return nil, err
	}
	if u := m[assetID]; u != nil {
		return u, nil
	}
	return []Use{}, nil
}

// uses finds the scenes of the DM's campaigns that show their images, keyed
// by image; only those of assetID unless it is empty. Ordered by campaign
// and scene name.
func (s *Store) uses(ctx context.Context, dmID, assetID string) (map[string][]Use, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT u.asset_id, c.id, c.name, sc.id, sc.name, MAX(u.is_map), SUM(u.is_token)
		FROM (
			SELECT id AS scene_id, asset_id, 1 AS is_map, 0 AS is_token FROM scenes
			UNION ALL
			SELECT scene_id, asset_id, 0, 1 FROM tokens WHERE asset_id IS NOT NULL
		) u
		JOIN scenes sc ON sc.id = u.scene_id
		JOIN campaigns c ON c.id = sc.campaign_id
		WHERE c.dm_id = ? AND (? = '' OR u.asset_id = ?)
		GROUP BY u.asset_id, sc.id
		ORDER BY c.name, c.id, sc.name, sc.id`, dmID, assetID, assetID)
	if err != nil {
		return nil, fmt.Errorf("asset uses: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string][]Use{}
	for rows.Next() {
		var id string
		var u Use
		if err := rows.Scan(&id, &u.CampaignID, &u.CampaignName, &u.SceneID, &u.SceneName, &u.Map, &u.Tokens); err != nil {
			return nil, fmt.Errorf("asset uses: %w", err)
		}
		out[id] = append(out[id], u)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("asset uses: %w", err)
	}
	return out, nil
}

// Usage reports the DM's storage use.
func (s *Store) Usage(ctx context.Context, dmID string) (Usage, error) {
	u := Usage{QuotaBytes: s.limits.QuotaBytes, MaxCount: MaxAssetsPerDM}
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(bytes), 0), COUNT(*) FROM assets WHERE dm_id = ?`, dmID).Scan(&u.Bytes, &u.Count)
	if err != nil {
		return Usage{}, fmt.Errorf("asset usage: %w", err)
	}
	return u, nil
}

// Get returns one of the DM's assets.
func (s *Store) Get(ctx context.Context, dmID, id string) (Asset, error) {
	a, err := scan(s.db.QueryRowContext(ctx, `SELECT `+columns+` FROM assets WHERE id = ? AND dm_id = ?`, id, dmID))
	if errors.Is(err, sql.ErrNoRows) {
		return Asset{}, ErrNotFound
	}
	if err != nil {
		return Asset{}, fmt.Errorf("get asset: %w", err)
	}
	return a, nil
}

// Open returns one of the DM's assets and its file. The caller closes it.
func (s *Store) Open(ctx context.Context, dmID, id string) (Asset, *os.File, error) {
	a, err := s.Get(ctx, dmID, id)
	if err != nil {
		return Asset{}, nil, err
	}
	f, err := os.Open(s.path(a.ID))
	if err != nil {
		return Asset{}, nil, fmt.Errorf("open asset file: %w", err)
	}
	return a, f, nil
}

func (s *Store) path(id string) string {
	if !idPattern.MatchString(id) {
		// IDs come from the database, which only holds generated IDs.
		panic("asset: invalid stored id")
	}
	return filepath.Join(s.dir, id)
}

// Create validates an uploaded image, removes its metadata and adds it to
// the DM's library, in the folder if given. r is read up to the upload limit.
func (s *Store) Create(ctx context.Context, dmID, kind, name string, folderID *string, r io.Reader) (Asset, error) {
	if !validKind(kind) {
		return Asset{}, ErrInvalidKind
	}
	name, err := NormalizeName(name)
	if err != nil {
		return Asset{}, err
	}
	data, err := io.ReadAll(io.LimitReader(r, s.limits.MaxUploadBytes+1))
	if err != nil {
		return Asset{}, fmt.Errorf("read upload: %w", err)
	}
	if int64(len(data)) > s.limits.MaxUploadBytes {
		return Asset{}, ErrTooManyBytes
	}
	img, err := Process(data)
	if err != nil {
		return Asset{}, err
	}
	sum := sha256.Sum256(img.Data)
	now := s.now().UTC().Truncate(time.Millisecond)
	a := Asset{
		ID: token.NewID(), Kind: kind, Name: name, MIME: img.MIME,
		Width: img.Width, Height: img.Height, Bytes: int64(len(img.Data)),
		CreatedAt: now, UpdatedAt: now, FolderID: folderID, Uses: []Use{}, sha256: hex.EncodeToString(sum[:]),
	}

	// Write the file first, under a temporary name, then record it. If the
	// record fails the file is removed; a crash leaves only a *.tmp file,
	// which the next start removes.
	tmp := s.path(a.ID) + ".tmp"
	if err := os.WriteFile(tmp, img.Data, 0o600); err != nil {
		return Asset{}, fmt.Errorf("write asset: %w", err)
	}
	defer func() { _ = os.Remove(tmp) }()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Asset{}, fmt.Errorf("begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var used int64
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(bytes), 0), COUNT(*) FROM assets WHERE dm_id = ?`, dmID).Scan(&used, &count); err != nil {
		return Asset{}, fmt.Errorf("asset usage: %w", err)
	}
	if count >= MaxAssetsPerDM {
		return Asset{}, ErrLimitReached
	}
	if used+a.Bytes > s.limits.QuotaBytes {
		return Asset{}, ErrQuota
	}
	if folderID != nil {
		if err := folderOwned(ctx, tx, dmID, *folderID); err != nil {
			return Asset{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO assets (`+columns+`, dm_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		a.ID, a.Kind, a.Name, a.MIME, a.Width, a.Height, a.Bytes, a.sha256, now.UnixMilli(), now.UnixMilli(), folderID, dmID); err != nil {
		return Asset{}, fmt.Errorf("insert asset: %w", err)
	}
	if err := os.Rename(tmp, s.path(a.ID)); err != nil {
		return Asset{}, fmt.Errorf("store asset file: %w", err)
	}
	if err := tx.Commit(); err != nil {
		_ = os.Remove(s.path(a.ID))
		return Asset{}, fmt.Errorf("commit: %w", err)
	}
	return a, nil
}

// FolderChange says whether an update moves the image to another folder.
// The zero value leaves it where it is; Set with a nil ID takes it out of
// its folder.
type FolderChange struct {
	Set bool
	ID  *string
}

// Update changes an asset's name and kind, and optionally its folder.
func (s *Store) Update(ctx context.Context, dmID, id, kind, name string, folder FolderChange) (Asset, error) {
	if !validKind(kind) {
		return Asset{}, ErrInvalidKind
	}
	name, err := NormalizeName(name)
	if err != nil {
		return Asset{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Asset{}, fmt.Errorf("begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if folder.Set && folder.ID != nil {
		if err := folderOwned(ctx, tx, dmID, *folder.ID); err != nil {
			return Asset{}, err
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE assets SET kind = ?, name = ?, updated_at = ?,
		folder_id = CASE WHEN ? THEN ? ELSE folder_id END WHERE id = ? AND dm_id = ?`,
		kind, name, s.now().UTC().UnixMilli(), folder.Set, folder.ID, id, dmID)
	if err != nil {
		return Asset{}, fmt.Errorf("update asset: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Asset{}, ErrNotFound
	}
	if err := tx.Commit(); err != nil {
		return Asset{}, fmt.Errorf("commit: %w", err)
	}
	return s.Get(ctx, dmID, id)
}

// Delete removes an asset and its file, unless a scene or token uses it.
func (s *Store) Delete(ctx context.Context, dmID, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM assets WHERE id = ? AND dm_id = ?
		AND NOT EXISTS (SELECT 1 FROM scenes WHERE asset_id = assets.id)
		AND NOT EXISTS (SELECT 1 FROM tokens WHERE asset_id = assets.id)`, id, dmID)
	if err != nil {
		return fmt.Errorf("delete asset: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if _, err := s.Get(ctx, dmID, id); err != nil {
			return err
		}
		uses, err := s.Uses(ctx, dmID, id)
		if err != nil {
			return err
		}
		return &InUseError{Uses: uses}
	}
	if err := os.Remove(s.path(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove asset file: %w", err)
	}
	return nil
}
