-- Tokens on a scene. Positions and sizes are in pixels of the scene's map
-- image: (x, y) is the token's centre and size its diameter. A token shows a
-- coloured disc with its label's initials, or an image from the DM's library.
CREATE TABLE tokens (
    id         TEXT    PRIMARY KEY,
    scene_id   TEXT    NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
    asset_id   TEXT    REFERENCES assets (id) ON DELETE RESTRICT,
    label      TEXT    NOT NULL CHECK (length(label) > 0),
    color      TEXT    NOT NULL,
    x          REAL    NOT NULL,
    y          REAL    NOT NULL,
    size       REAL    NOT NULL CHECK (size > 0),
    hidden     INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX tokens_scene_id ON tokens (scene_id);
CREATE INDEX tokens_asset_id ON tokens (asset_id);
