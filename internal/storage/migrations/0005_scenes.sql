-- Scenes are a campaign's prepared battle maps. A scene refers to an image in
-- the DM's library; reusing one image in several scenes shares nothing else.
-- A library image cannot be deleted while a scene uses it.
CREATE TABLE scenes (
    id          TEXT    PRIMARY KEY,
    campaign_id TEXT    NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    asset_id    TEXT    NOT NULL REFERENCES assets (id) ON DELETE RESTRICT,
    name        TEXT    NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX scenes_campaign_id ON scenes (campaign_id);
CREATE INDEX scenes_asset_id ON scenes (asset_id);
