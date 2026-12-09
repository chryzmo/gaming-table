# Schema migrations

Files in this directory are embedded into the server binary and applied in
order at startup by `storage.Migrate`. Startup fails if a migration fails.

Rules:

- Name files `NNNN_lower_snake_name.sql`, numbered contiguously from `0001`.
- Migrations are forward-only. Never edit or renumber a migration after it has
  been committed; add a new one instead. The runner refuses to start against a
  database whose history differs from, or is newer than, the embedded set.
- Each file runs in a single transaction together with its
  `schema_migrations` record. Keep migrations short.
- Preserve existing user data. A destructive change (dropping or rewriting
  columns or tables that may hold data) requires maintainer approval and
  release-note documentation, and must never happen silently.
- Prefer `STRICT` tables and explicit `FOREIGN KEY ... ON DELETE` behavior.
  Foreign keys are enabled on every connection.
- Add sample rows for each new migration to `samples` in
  `internal/storage/upgrade_test.go`: rows a database at that version could
  hold. The test upgrades from every earlier version and checks that no row
  is lost or changed. List each column added to an existing table in its
  `added` map, with the value existing rows get.
