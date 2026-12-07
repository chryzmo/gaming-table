-- Shared campaign invitations. Only a SHA-256 hash of the link secret is
-- stored. Revoked rows are kept so a returning guest who opens an old link
-- can still be recognized; at most one invitation per campaign is active.
CREATE TABLE invitations (
    id          TEXT    PRIMARY KEY,
    campaign_id TEXT    NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    secret_hash BLOB    NOT NULL UNIQUE,
    created_at  INTEGER NOT NULL,
    revoked_at  INTEGER
) STRICT;

CREATE UNIQUE INDEX invitations_one_active ON invitations (campaign_id) WHERE revoked_at IS NULL;

-- Accountless, campaign-scoped guest identities. Only a SHA-256 hash of the
-- browser credential is stored. Removing a guest deletes the row, which
-- revokes the credential.
CREATE TABLE guests (
    id              TEXT    PRIMARY KEY,
    campaign_id     TEXT    NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    display_name    TEXT    NOT NULL,
    credential_hash BLOB    NOT NULL UNIQUE,
    created_at      INTEGER NOT NULL,
    last_seen_at    INTEGER NOT NULL
) STRICT;

CREATE INDEX guests_campaign_id ON guests (campaign_id);
