-- Campaigns are private to the DM who owns them. DM accounts are disabled,
-- never deleted, so ownership is RESTRICT.
CREATE TABLE campaigns (
    id         TEXT    PRIMARY KEY,
    dm_id      TEXT    NOT NULL REFERENCES dm_accounts (id) ON DELETE RESTRICT,
    name       TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX campaigns_dm_id ON campaigns (dm_id);
