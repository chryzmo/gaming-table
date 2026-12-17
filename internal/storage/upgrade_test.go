package storage

import (
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
)

// samples adds rows that are valid once a migration is applied, as a
// database created by that release would hold. Every migration needs an
// entry, so each new one brings rows for the upgrade test to carry along.
var samples = map[int][]string{
	1: {
		`INSERT INTO dm_accounts VALUES ('dm1', 'alice', '$argon2id$v=19$m=65536,t=3,p=2$c2FsdA$aGFzaA', NULL, 1, 2)`,
		`INSERT INTO dm_accounts VALUES ('dm2', 'bob', '$argon2id$v=19$m=65536,t=3,p=2$c2FsdA$aGFzaA', 5, 1, 5)`,
		`INSERT INTO dm_sessions VALUES (x'0102', 'dm1', 10, 99999999999999)`,
	},
	2: {
		`INSERT INTO campaigns VALUES ('c1', 'dm1', 'Tomb of Horrors', 20, 21)`,
		`INSERT INTO campaigns VALUES ('c2', 'dm2', 'Bob''s', 22, 22)`,
	},
	3: {
		`INSERT INTO invitations VALUES ('i1', 'c1', x'aa01', 30, 31)`,
		`INSERT INTO invitations VALUES ('i2', 'c1', x'aa02', 32, NULL)`,
		`INSERT INTO guests VALUES ('g1', 'c1', 'Grog', x'bb01', 33, 34)`,
	},
	4: {
		`INSERT INTO assets (id, dm_id, kind, name, mime, width, height, bytes, sha256, created_at, updated_at) VALUES ('a1', 'dm1', 'map', 'Cave', 'image/png', 400, 300, 1234, 'abc', 40, 41)`,
		`INSERT INTO assets (id, dm_id, kind, name, mime, width, height, bytes, sha256, created_at, updated_at) VALUES ('a2', 'dm1', 'token', 'Wolf', 'image/webp', 64, 64, 99, 'def', 42, 42)`,
	},
	5: {
		`INSERT INTO scenes (id, campaign_id, asset_id, name, created_at, updated_at) VALUES ('s1', 'c1', 'a1', 'Crypt', 50, 51)`,
	},
	6: {
		`INSERT INTO tokens (id, scene_id, asset_id, label, color, x, y, size, hidden, created_at, updated_at)
			VALUES ('t1', 's1', 'a2', 'Wolf', 'gray', 10.5, 20, 40, 1, 60, 61)`,
		`INSERT INTO tokens (id, scene_id, asset_id, label, color, x, y, size, hidden, created_at, updated_at)
			VALUES ('t2', 's1', NULL, 'Grog', 'red', 0, 300, 30, 0, 62, 62)`,
	},
	7: {
		`INSERT INTO tokens (id, scene_id, art, label, color, x, y, size, created_at, updated_at)
			VALUES ('t3', 's1', 'dragon', 'Dragon', 'green', 200, 150, 80, 70, 70)`,
	},
	8: {
		`INSERT INTO scenes (id, campaign_id, asset_id, name, created_at, updated_at, visible_x, visible_y, visible_width, visible_height)
			VALUES ('s2', 'c1', 'a1', 'Hall', 80, 80, 0, 10.5, 200, 100)`,
	},
	9: {
		`INSERT INTO folders VALUES ('f1', 'dm1', 'Crypts', 90, 90)`,
		`INSERT INTO folders VALUES ('f2', 'dm2', 'crypts', 91, 91)`,
		`UPDATE assets SET folder_id = 'f1' WHERE id = 'a2'`,
	},
}

// firstMigrations is the embedded set cut to the first n migrations, as an
// earlier release shipped it.
func firstMigrations(t *testing.T, n int) fs.FS {
	t.Helper()
	ms, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	out := fstest.MapFS{}
	for _, m := range ms[:n] {
		out[fmt.Sprintf("%04d_%s.sql", m.Version, m.Name)] = &fstest.MapFile{Data: []byte(m.SQL)}
	}
	return out
}

// dump returns every row of every application table, keyed by table and
// then by row, each row a column → value map.
func dump(t *testing.T, db *sql.DB) map[string][]map[string]any {
	t.Helper()
	tables := []string{}
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type = 'table'
		AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		tables = append(tables, n)
	}
	_ = rows.Close()
	out := map[string][]map[string]any{}
	for _, table := range tables {
		rows, err := db.Query(`SELECT * FROM "` + table + `" ORDER BY rowid`)
		if err != nil {
			t.Fatal(err)
		}
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rows.Scan(ptrs...); err != nil {
				t.Fatal(err)
			}
			row := map[string]any{}
			for i, c := range cols {
				row[c] = vals[i]
			}
			out[table] = append(out[table], row)
		}
		_ = rows.Close()
	}
	return out
}

// schema returns the database's schema, comparable between databases.
func schema(t *testing.T, db *sql.DB) []string {
	t.Helper()
	rows, err := db.Query(`SELECT type || ' ' || name || ': ' || COALESCE(sql, '') FROM sqlite_master
		WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		_ = rows.Scan(&s)
		out = append(out, strings.Join(strings.Fields(s), " "))
	}
	return out
}

// A database left by any earlier release, holding the data that release
// could store, upgrades to the current schema without losing or changing a
// row: older rows keep every value, and columns added later start NULL or at
// their default.
func TestUpgradeFromEveryEarlierVersion(t *testing.T) {
	ms, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	for v := range ms {
		if len(samples[v+1]) == 0 {
			t.Fatalf("migration %04d has no sample rows: add some to samples", v+1)
		}
	}
	fresh, err := Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fresh.Close() })
	want := schema(t, fresh)

	// Defaults of the columns later migrations add, for rows that predate them.
	added := map[string]map[string]any{
		"tokens": {"art": nil},
		"assets": {"folder_id": nil},
		"scenes": {"visible_x": nil, "visible_y": nil, "visible_width": nil, "visible_height": nil},
	}

	for level := 1; level < len(ms); level++ {
		t.Run(fmt.Sprintf("from %04d", level), func(t *testing.T) {
			db, err := OpenDB(t.Context(), filepath.Join(t.TempDir(), "old.db"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = db.Close() })
			// Build the old database one release at a time, storing what
			// each could store.
			for v := 1; v <= level; v++ {
				if err := Migrate(t.Context(), db, firstMigrations(t, v)); err != nil {
					t.Fatalf("migrate to %04d: %v", v, err)
				}
				for _, q := range samples[v] {
					if _, err := db.Exec(q); err != nil {
						t.Fatalf("sample for %04d: %v\n%s", v, err, q)
					}
				}
			}
			before := dump(t, db)

			if err := Migrate(t.Context(), db, Migrations()); err != nil {
				t.Fatalf("upgrade: %v", err)
			}
			if got := schema(t, db); !reflect.DeepEqual(got, want) {
				t.Fatalf("upgraded schema differs from a new database:\n got %q\nwant %q", got, want)
			}
			after := dump(t, db)
			for table, rows := range before {
				if len(after[table]) != len(rows) {
					t.Fatalf("%s: %d rows before, %d after", table, len(rows), len(after[table]))
				}
				for i, row := range rows {
					got := after[table][i]
					for col, v := range got {
						old, existed := row[col]
						if !existed {
							if def, ok := added[table][col]; !ok || !reflect.DeepEqual(v, def) {
								t.Errorf("%s row %d: new column %s = %v", table, i, col, v)
							}
							continue
						}
						if !reflect.DeepEqual(v, old) {
							t.Errorf("%s row %d: %s changed from %v to %v", table, i, col, old, v)
						}
					}
					if len(got) < len(row) {
						t.Errorf("%s row %d lost columns: %v → %v", table, i, row, got)
					}
				}
			}
			// The upgraded database accepts what the current release stores.
			for v := level + 1; v <= len(ms); v++ {
				for _, q := range samples[v] {
					if _, err := db.Exec(q); err != nil {
						t.Fatalf("after upgrade, sample for %04d: %v", v, err)
					}
				}
			}
			if r := db.QueryRow(`PRAGMA foreign_key_check`); r.Scan() != sql.ErrNoRows {
				t.Error("foreign key violations after upgrade")
			}
		})
	}
}
