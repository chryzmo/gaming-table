-- One level of folders for organizing a DM's library. A folder belongs to a
-- DM and holds any kind of image; an image is in at most one folder, or none.
-- Deleting a folder never deletes images: they return to "no folder". The
-- server checks that an image and its folder have the same owner. Existing
-- images start with no folder.
CREATE TABLE folders (
    id         TEXT    PRIMARY KEY,
    dm_id      TEXT    NOT NULL REFERENCES dm_accounts (id) ON DELETE RESTRICT,
    name       TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX folders_dm_name ON folders (dm_id, name COLLATE NOCASE);

ALTER TABLE assets ADD COLUMN folder_id TEXT REFERENCES folders (id) ON DELETE SET NULL;

CREATE INDEX assets_folder_id ON assets (folder_id);
