package asset

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/chryzmo/gaming-table/internal/token"
)

// Limits on folders. Folders are one level deep: they hold images, not
// other folders.
const (
	MaxFolderNameChars = 40
	MaxFoldersPerDM    = 100
)

// Errors returned for folders.
var (
	// ErrFolderNotFound is also returned for another DM's folder.
	ErrFolderNotFound     = errors.New("folder not found")
	ErrInvalidFolderName  = fmt.Errorf("folder name must be 1-%d characters without control characters", MaxFolderNameChars)
	ErrFolderNameTaken    = errors.New("you already have a folder with that name")
	ErrFolderLimitReached = fmt.Errorf("a DM can have at most %d folders", MaxFoldersPerDM)
)

// Folder groups images in a DM's library.
type Folder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Count is the number of images in the folder.
	Count int `json:"count"`
}

// NormalizeFolderName trims surrounding whitespace and validates a folder name.
func NormalizeFolderName(s string) (string, error) {
	name := strings.TrimSpace(s)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > MaxFolderNameChars {
		return "", ErrInvalidFolderName
	}
	if strings.ContainsFunc(name, unicode.IsControl) {
		return "", ErrInvalidFolderName
	}
	return name, nil
}

type queryRower interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// folderOwned returns ErrFolderNotFound unless the folder is the DM's.
func folderOwned(ctx context.Context, q queryRower, dmID, id string) error {
	var one int
	err := q.QueryRowContext(ctx, `SELECT 1 FROM folders WHERE id = ? AND dm_id = ?`, id, dmID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrFolderNotFound
	}
	if err != nil {
		return fmt.Errorf("check folder: %w", err)
	}
	return nil
}

// Folders lists the DM's folders by name, with how many images each holds.
func (s *Store) Folders(ctx context.Context, dmID string) ([]Folder, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT f.id, f.name, COUNT(a.id)
		FROM folders f LEFT JOIN assets a ON a.folder_id = f.id AND a.dm_id = f.dm_id
		WHERE f.dm_id = ?
		GROUP BY f.id
		ORDER BY f.name COLLATE NOCASE, f.id`, dmID)
	if err != nil {
		return nil, fmt.Errorf("list folders: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []Folder{}
	for rows.Next() {
		var f Folder
		if err := rows.Scan(&f.ID, &f.Name, &f.Count); err != nil {
			return nil, fmt.Errorf("list folders: %w", err)
		}
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list folders: %w", err)
	}
	return out, nil
}

func (s *Store) folder(ctx context.Context, dmID, id string) (Folder, error) {
	var f Folder
	err := s.db.QueryRowContext(ctx, `
		SELECT f.id, f.name, (SELECT COUNT(*) FROM assets WHERE folder_id = f.id AND dm_id = f.dm_id)
		FROM folders f WHERE f.id = ? AND f.dm_id = ?`, id, dmID).Scan(&f.ID, &f.Name, &f.Count)
	if errors.Is(err, sql.ErrNoRows) {
		return Folder{}, ErrFolderNotFound
	}
	if err != nil {
		return Folder{}, fmt.Errorf("get folder: %w", err)
	}
	return f, nil
}

// isNameTaken reports a violation of the unique folder name index.
func isNameTaken(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

// CreateFolder adds a folder to the DM's library.
func (s *Store) CreateFolder(ctx context.Context, dmID, name string) (Folder, error) {
	name, err := NormalizeFolderName(name)
	if err != nil {
		return Folder{}, err
	}
	now := s.now().UTC().UnixMilli()
	f := Folder{ID: token.NewID(), Name: name}
	// The count and the insert are one statement, so concurrent requests
	// cannot pass the limit together.
	res, err := s.db.ExecContext(ctx, `INSERT INTO folders (id, dm_id, name, created_at, updated_at)
		SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM folders WHERE dm_id = ?) < ?`,
		f.ID, dmID, name, now, now, dmID, MaxFoldersPerDM)
	if isNameTaken(err) {
		return Folder{}, ErrFolderNameTaken
	}
	if err != nil {
		return Folder{}, fmt.Errorf("create folder: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Folder{}, ErrFolderLimitReached
	}
	return f, nil
}

// RenameFolder changes a folder's name.
func (s *Store) RenameFolder(ctx context.Context, dmID, id, name string) (Folder, error) {
	name, err := NormalizeFolderName(name)
	if err != nil {
		return Folder{}, err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE folders SET name = ?, updated_at = ? WHERE id = ? AND dm_id = ?`,
		name, s.now().UTC().UnixMilli(), id, dmID)
	if isNameTaken(err) {
		return Folder{}, ErrFolderNameTaken
	}
	if err != nil {
		return Folder{}, fmt.Errorf("rename folder: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Folder{}, ErrFolderNotFound
	}
	return s.folder(ctx, dmID, id)
}

// DeleteFolder removes a folder. Its images are kept and leave the folder.
func (s *Store) DeleteFolder(ctx context.Context, dmID, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM folders WHERE id = ? AND dm_id = ?`, id, dmID)
	if err != nil {
		return fmt.Errorf("delete folder: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrFolderNotFound
	}
	return nil
}
