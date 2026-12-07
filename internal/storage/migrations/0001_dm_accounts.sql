-- DM accounts are created and managed only through the CLI.
-- Timestamps are Unix milliseconds (UTC).
CREATE TABLE dm_accounts (
    id            TEXT    PRIMARY KEY,
    username      TEXT    NOT NULL UNIQUE,  -- normalized to lower case by the application
    password_hash TEXT    NOT NULL,         -- Argon2id, PHC string format
    disabled_at   INTEGER,                  -- NULL while the account is enabled
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
) STRICT;

-- Browser sign-in sessions. Only a SHA-256 hash of the cookie secret is stored.
CREATE TABLE dm_sessions (
    token_hash BLOB    PRIMARY KEY,
    dm_id      TEXT    NOT NULL REFERENCES dm_accounts (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX dm_sessions_dm_id ON dm_sessions (dm_id);
CREATE INDEX dm_sessions_expires_at ON dm_sessions (expires_at);
