// Package storage owns the SQLite database: connection settings and
// versioned schema migrations.
package storage

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite" // registers the "sqlite" database/sql driver (pure Go, no CGO)
)

// DatabaseFile is the SQLite file name inside the data directory.
const DatabaseFile = "gaming-table.db"

// busyTimeoutMillis bounds how long a connection waits for a lock.
const busyTimeoutMillis = 5000

//go:embed migrations
var embeddedMigrations embed.FS

// Migrations returns the schema migrations compiled into the binary.
func Migrations() fs.FS {
	sub, err := fs.Sub(embeddedMigrations, "migrations")
	if err != nil {
		panic(err) // the embedded directory always exists
	}
	return sub
}

// Open creates dataDir if needed, opens the application database and applies
// pending migrations. Startup must fail if this returns an error.
func Open(ctx context.Context, dataDir string) (*sql.DB, error) {
	if err := os.MkdirAll(dataDir, 0o750); err != nil {
		return nil, fmt.Errorf("create data directory: %w", err)
	}
	db, err := OpenDB(ctx, filepath.Join(dataDir, DatabaseFile))
	if err != nil {
		return nil, err
	}
	if err := Migrate(ctx, db, Migrations()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// OpenDB opens the SQLite database at path. Every pooled connection enables
// foreign keys, WAL journaling and a bounded busy timeout; transactions take
// the write lock immediately to avoid deadlock-prone lock upgrades.
func OpenDB(ctx context.Context, path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", dsn(path))
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if err := verify(ctx, db); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func dsn(path string) string {
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", fmt.Sprintf("busy_timeout(%d)", busyTimeoutMillis))
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Set("_txlock", "immediate")
	// SQLite URI filenames are percent-decoded, so escape the path.
	u := url.URL{Scheme: "file", Opaque: (&url.URL{Path: filepath.ToSlash(path)}).EscapedPath()}
	return u.String() + "?" + q.Encode()
}

func verify(ctx context.Context, db *sql.DB) error {
	if err := db.PingContext(ctx); err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}
	var fk int
	if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil {
		return fmt.Errorf("read foreign_keys pragma: %w", err)
	}
	if fk != 1 {
		return fmt.Errorf("database foreign key enforcement is not enabled")
	}
	var mode string
	if err := db.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode); err != nil {
		return fmt.Errorf("read journal_mode pragma: %w", err)
	}
	if !strings.EqualFold(mode, "wal") {
		return fmt.Errorf("database journal mode is %q, expected wal", mode)
	}
	return nil
}
