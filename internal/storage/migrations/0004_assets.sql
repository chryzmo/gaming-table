-- Uploaded images in a DM's library, reusable across their campaigns. The
-- bytes live in the data directory under assets/<id>; nothing here is a path.
CREATE TABLE assets (
    id         TEXT    PRIMARY KEY,
    dm_id      TEXT    NOT NULL REFERENCES dm_accounts (id) ON DELETE RESTRICT,
    kind       TEXT    NOT NULL CHECK (kind IN ('map', 'token', 'image')),
    name       TEXT    NOT NULL,
    mime       TEXT    NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
    width      INTEGER NOT NULL CHECK (width > 0),
    height     INTEGER NOT NULL CHECK (height > 0),
    bytes      INTEGER NOT NULL CHECK (bytes > 0),
    sha256     TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX assets_dm_id ON assets (dm_id);
