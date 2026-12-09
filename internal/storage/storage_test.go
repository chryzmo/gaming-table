package storage

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"
)

func openTemp(t *testing.T) *sql.DB {
	t.Helper()
	// Spaces and URI metacharacters in the path must not break the DSN.
	// Windows forbids '?' in file names, so it is only exercised elsewhere.
	name := "dir with space #%?"
	if runtime.GOOS == "windows" {
		name = "dir with space #%"
	}
	dir := filepath.Join(t.TempDir(), name)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	db, err := OpenDB(t.Context(), filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("OpenDB: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := os.Stat(filepath.Join(dir, "test.db")); err != nil {
		t.Fatalf("database not created at the requested path: %v", err)
	}
	return db
}

func TestOpenCreatesDataDirAndEmbeddedMigrationsApply(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nested", "data")
	db, err := Open(t.Context(), dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = db.Close() }()
	if _, err := os.Stat(filepath.Join(dir, DatabaseFile)); err != nil {
		t.Fatalf("database file not created: %v", err)
	}
	if _, err := LoadMigrations(Migrations()); err != nil {
		t.Fatalf("embedded migrations invalid: %v", err)
	}
}

func TestEveryConnectionEnforcesForeignKeys(t *testing.T) {
	db := openTemp(t)
	db.SetMaxOpenConns(4)
	ctx := t.Context()
	// Hold several connections at once so the pool must create new ones.
	var conns []*sql.Conn
	for range 4 {
		c, err := db.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		conns = append(conns, c)
	}
	for i, c := range conns {
		var fk, busy int
		var mode string
		if err := c.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil {
			t.Fatal(err)
		}
		if err := c.QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&busy); err != nil {
			t.Fatal(err)
		}
		if err := c.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode); err != nil {
			t.Fatal(err)
		}
		if fk != 1 || busy != busyTimeoutMillis || mode != "wal" {
			t.Errorf("conn %d: foreign_keys=%d busy_timeout=%d journal_mode=%s", i, fk, busy, mode)
		}
		_ = c.Close()
	}
}

func TestForeignKeyViolationRejected(t *testing.T) {
	db := openTemp(t)
	ctx := t.Context()
	mustExec(t, db, `CREATE TABLE parent (id INTEGER PRIMARY KEY)`)
	mustExec(t, db, `CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent(id))`)
	if _, err := db.ExecContext(ctx, `INSERT INTO child (id, parent_id) VALUES (1, 99)`); err == nil {
		t.Fatal("expected foreign key violation")
	}
}

func TestMigrateAppliesInOrderAndIsIdempotent(t *testing.T) {
	db := openTemp(t)
	fsys := fstest.MapFS{
		"0001_create_a.sql": {Data: []byte(`CREATE TABLE a (id INTEGER PRIMARY KEY);`)},
		"0002_create_b.sql": {Data: []byte(`CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));
			CREATE INDEX b_a ON b(a_id);`)},
		"README.md": {Data: []byte("ignored")},
	}
	for range 2 {
		if err := Migrate(t.Context(), db, fsys); err != nil {
			t.Fatalf("Migrate: %v", err)
		}
	}
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM schema_migrations`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Fatalf("schema_migrations rows = %d, want 2", n)
	}
	mustExec(t, db, `INSERT INTO a (id) VALUES (1)`)
	mustExec(t, db, `INSERT INTO b (id, a_id) VALUES (1, 1)`)
}

func TestMigrateFailureRollsBack(t *testing.T) {
	db := openTemp(t)
	fsys := fstest.MapFS{
		"0001_ok.sql":     {Data: []byte(`CREATE TABLE ok (id INTEGER PRIMARY KEY);`)},
		"0002_broken.sql": {Data: []byte(`CREATE TABLE half (id INTEGER PRIMARY KEY); THIS IS NOT SQL;`)},
	}
	err := Migrate(t.Context(), db, fsys)
	if err == nil || !strings.Contains(err.Error(), "0002_broken") {
		t.Fatalf("expected error naming the failed migration, got %v", err)
	}
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name = 'half'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Error("partial migration was not rolled back")
	}
	if err := db.QueryRow(`SELECT count(*) FROM schema_migrations`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("schema_migrations rows = %d, want 1", n)
	}
}

func TestMigrateRefusesNewerOrDivergentDatabase(t *testing.T) {
	two := fstest.MapFS{
		"0001_a.sql": {Data: []byte(`CREATE TABLE a (id INTEGER PRIMARY KEY);`)},
		"0002_b.sql": {Data: []byte(`CREATE TABLE b (id INTEGER PRIMARY KEY);`)},
	}
	t.Run("newer", func(t *testing.T) {
		db := openTemp(t)
		if err := Migrate(t.Context(), db, two); err != nil {
			t.Fatal(err)
		}
		one := fstest.MapFS{"0001_a.sql": two["0001_a.sql"]}
		if err := Migrate(t.Context(), db, one); err == nil || !strings.Contains(err.Error(), "newer") {
			t.Fatalf("expected downgrade refusal, got %v", err)
		}
	})
	t.Run("divergent", func(t *testing.T) {
		db := openTemp(t)
		if err := Migrate(t.Context(), db, two); err != nil {
			t.Fatal(err)
		}
		other := fstest.MapFS{"0001_other.sql": two["0001_a.sql"], "0002_b.sql": two["0002_b.sql"]}
		if err := Migrate(t.Context(), db, other); err == nil || !strings.Contains(err.Error(), "refusing") {
			t.Fatalf("expected divergence refusal, got %v", err)
		}
	})
}

func TestLoadMigrationsValidatesNames(t *testing.T) {
	for name, fsys := range map[string]fstest.MapFS{
		"gap":       {"0001_a.sql": {}, "0003_c.sql": {}},
		"no zero":   {"0002_b.sql": {}},
		"duplicate": {"0001_a.sql": {}, "0001_b.sql": {}},
		"bad name":  {"1_a.sql": {}},
		"uppercase": {"0001_Create.sql": {}},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := LoadMigrations(fsys); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func mustExec(t *testing.T, db *sql.DB, q string) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), q); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

// Migration 0007: a token shows starter art or a library image, never both.
func TestTokenArtExcludesImage(t *testing.T) {
	db, err := Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	tx, err := db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	// CHECK constraints apply per statement; foreign keys only at commit,
	// which never happens, so no scene or image rows are needed.
	if _, err := tx.Exec(`PRAGMA defer_foreign_keys = ON`); err != nil {
		t.Fatal(err)
	}
	insert := func(id string, asset, art any) error {
		_, err := tx.Exec(`INSERT INTO tokens (id, scene_id, asset_id, art, label, color, x, y, size, hidden, created_at, updated_at)
			VALUES (?, 's', ?, ?, 'x', 'red', 1, 1, 10, 0, 0, 0)`, id, asset, art)
		return err
	}
	for id, c := range map[string]struct {
		asset, art any
		ok         bool
	}{
		"plain": {nil, nil, true},
		"art":   {nil, "dragon", true},
		"image": {"a", nil, true},
		"both":  {"a", "dragon", false},
		"empty": {nil, "", false},
		"long":  {nil, strings.Repeat("x", 33), false},
	} {
		if err := insert(id, c.asset, c.art); (err == nil) != c.ok {
			t.Errorf("%s: err = %v, want ok = %v", id, err, c.ok)
		}
	}
}

// Migration 0008: the visibility window's four columns are all set or all
// NULL, with a positive size.
func TestSceneVisibilityColumns(t *testing.T) {
	db, err := Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	tx, err := db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`PRAGMA defer_foreign_keys = ON`); err != nil {
		t.Fatal(err)
	}
	for id, c := range map[string]struct {
		x, y, w, h any
		ok         bool
	}{
		"none":     {nil, nil, nil, nil, true},
		"window":   {0, 0, 10, 10, true},
		"partial":  {0, 0, 10, nil, false},
		"no x":     {nil, 0, 10, 10, false},
		"zero":     {0, 0, 0, 10, false},
		"negative": {-1, 0, 10, 10, false},
	} {
		_, err := tx.Exec(`INSERT INTO scenes (id, campaign_id, asset_id, name, created_at, updated_at,
			visible_x, visible_y, visible_width, visible_height) VALUES (?, 'c', 'a', 'n', 0, 0, ?, ?, ?, ?)`,
			id, c.x, c.y, c.w, c.h)
		if (err == nil) != c.ok {
			t.Errorf("%s: err = %v, want ok = %v", id, err, c.ok)
		}
	}
}
