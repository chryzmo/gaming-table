// Package auth manages DM accounts (created only through the CLI), password
// verification and browser sign-in sessions.
package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chryzmo/gaming-table/internal/token"
)

// SessionLifetime is how long a DM stays signed in on one browser.
const SessionLifetime = 30 * 24 * time.Hour

// Password length bounds, in characters (min) and bytes (max).
const (
	MinPasswordChars = 12
	MaxPasswordBytes = 1024
)

// Errors returned by Store.
var (
	ErrInvalidUsername    = errors.New("username must be 3-32 characters: lower-case letters, digits, '.', '_' or '-', starting with a letter or digit")
	ErrInvalidPassword    = fmt.Errorf("password must be at least %d characters and at most %d bytes", MinPasswordChars, MaxPasswordBytes)
	ErrUsernameTaken      = errors.New("username already exists")
	ErrAccountNotFound    = errors.New("account not found")
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrNoSession          = errors.New("no valid session")
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{2,31}$`)

// NormalizeUsername trims and lower-cases a username and validates it.
func NormalizeUsername(s string) (string, error) {
	u := strings.ToLower(strings.TrimSpace(s))
	if !usernamePattern.MatchString(u) {
		return "", ErrInvalidUsername
	}
	return u, nil
}

// ValidatePassword checks password length bounds.
func ValidatePassword(p string) error {
	if utf8.RuneCountInString(p) < MinPasswordChars || len(p) > MaxPasswordBytes || !utf8.ValidString(p) {
		return ErrInvalidPassword
	}
	return nil
}

// Account is a DM account. It never carries the password hash.
type Account struct {
	ID        string    `json:"id"`
	Username  string    `json:"username"`
	Disabled  bool      `json:"-"`
	CreatedAt time.Time `json:"-"`
}

// Store persists accounts and sessions.
type Store struct {
	db     *sql.DB
	hasher *hasher
	now    func() time.Time
	// dummyHash is verified when a username does not exist, so response
	// timing does not reveal which usernames exist.
	dummyHash string
}

// NewStore returns a Store backed by db.
func NewStore(db *sql.DB) *Store {
	s := &Store{db: db, hasher: newHasher(), now: time.Now}
	h, err := s.hasher.hash(context.Background(), token.NewSecret())
	if err != nil {
		panic(err) // only fails on context cancellation
	}
	s.dummyHash = h
	return s
}

func (s *Store) nowMillis() int64 { return s.now().UnixMilli() }

// CreateAccount adds an enabled DM account.
func (s *Store) CreateAccount(ctx context.Context, username, password string) (Account, error) {
	u, err := NormalizeUsername(username)
	if err != nil {
		return Account{}, err
	}
	if err := ValidatePassword(password); err != nil {
		return Account{}, err
	}
	hash, err := s.hasher.hash(ctx, password)
	if err != nil {
		return Account{}, err
	}
	now := s.nowMillis()
	a := Account{ID: token.NewID(), Username: u, CreatedAt: time.UnixMilli(now)}
	res, err := s.db.ExecContext(ctx, `INSERT INTO dm_accounts (id, username, password_hash, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT (username) DO NOTHING`, a.ID, u, hash, now, now)
	if err != nil {
		return Account{}, fmt.Errorf("create account: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Account{}, ErrUsernameTaken
	}
	return a, nil
}

// ListAccounts returns all accounts ordered by username.
func (s *Store) ListAccounts(ctx context.Context) ([]Account, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, username, disabled_at IS NOT NULL, created_at FROM dm_accounts ORDER BY username`)
	if err != nil {
		return nil, fmt.Errorf("list accounts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []Account
	for rows.Next() {
		var a Account
		var created int64
		if err := rows.Scan(&a.ID, &a.Username, &a.Disabled, &created); err != nil {
			return nil, fmt.Errorf("list accounts: %w", err)
		}
		a.CreatedAt = time.UnixMilli(created)
		out = append(out, a)
	}
	return out, rows.Err()
}

// SetDisabled enables or disables an account. Disabling also signs the DM out
// of every browser.
func (s *Store) SetDisabled(ctx context.Context, username string, disabled bool) error {
	u, err := NormalizeUsername(username)
	if err != nil {
		return ErrAccountNotFound
	}
	return s.inTx(ctx, func(tx *sql.Tx) error {
		now := s.nowMillis()
		var disabledAt any
		if disabled {
			disabledAt = now
		}
		var id string
		err := tx.QueryRowContext(ctx, `UPDATE dm_accounts SET disabled_at = ?, updated_at = ? WHERE username = ? RETURNING id`,
			disabledAt, now, u).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrAccountNotFound
		}
		if err != nil {
			return fmt.Errorf("update account: %w", err)
		}
		if disabled {
			if _, err := tx.ExecContext(ctx, `DELETE FROM dm_sessions WHERE dm_id = ?`, id); err != nil {
				return fmt.Errorf("revoke sessions: %w", err)
			}
		}
		return nil
	})
}

// ResetPassword replaces an account's password and signs the DM out of every
// browser.
func (s *Store) ResetPassword(ctx context.Context, username, password string) error {
	u, err := NormalizeUsername(username)
	if err != nil {
		return ErrAccountNotFound
	}
	if err := ValidatePassword(password); err != nil {
		return err
	}
	hash, err := s.hasher.hash(ctx, password)
	if err != nil {
		return err
	}
	return s.inTx(ctx, func(tx *sql.Tx) error {
		var id string
		err := tx.QueryRowContext(ctx, `UPDATE dm_accounts SET password_hash = ?, updated_at = ? WHERE username = ? RETURNING id`,
			hash, s.nowMillis(), u).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrAccountNotFound
		}
		if err != nil {
			return fmt.Errorf("update password: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM dm_sessions WHERE dm_id = ?`, id); err != nil {
			return fmt.Errorf("revoke sessions: %w", err)
		}
		return nil
	})
}

// Authenticate verifies a username and password. Unknown users, wrong
// passwords and disabled accounts all return ErrInvalidCredentials after
// comparable work, so responses do not reveal which usernames exist.
func (s *Store) Authenticate(ctx context.Context, username, password string) (Account, error) {
	u, uerr := NormalizeUsername(username)
	if len(password) > MaxPasswordBytes {
		return Account{}, ErrInvalidCredentials
	}
	var a Account
	var hash string
	var disabled bool
	err := sql.ErrNoRows
	if uerr == nil {
		err = s.db.QueryRowContext(ctx, `SELECT id, username, password_hash, disabled_at IS NOT NULL FROM dm_accounts WHERE username = ?`, u).
			Scan(&a.ID, &a.Username, &hash, &disabled)
	}
	if errors.Is(err, sql.ErrNoRows) {
		_, _, _ = s.hasher.verify(ctx, password, s.dummyHash)
		return Account{}, ErrInvalidCredentials
	}
	if err != nil {
		return Account{}, fmt.Errorf("load account: %w", err)
	}
	match, outdated, err := s.hasher.verify(ctx, password, hash)
	if err != nil {
		return Account{}, fmt.Errorf("verify password: %w", err)
	}
	if !match || disabled {
		return Account{}, ErrInvalidCredentials
	}
	if outdated {
		// Best effort: upgrade the hash to current parameters.
		if newHash, err := s.hasher.hash(ctx, password); err == nil {
			_, _ = s.db.ExecContext(ctx, `UPDATE dm_accounts SET password_hash = ?, updated_at = ? WHERE id = ?`, newHash, s.nowMillis(), a.ID)
		}
	}
	return a, nil
}

// CreateSession starts a sign-in session and returns its secret, which
// belongs only in the HttpOnly cookie. Expired sessions of the same DM are
// cleaned up.
func (s *Store) CreateSession(ctx context.Context, dmID string) (string, time.Time, error) {
	secret := token.NewSecret()
	now := s.nowMillis()
	expires := s.now().Add(SessionLifetime)
	err := s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM dm_sessions WHERE dm_id = ? AND expires_at <= ?`, dmID, now); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO dm_sessions (token_hash, dm_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
			token.Hash(secret), dmID, now, expires.UnixMilli())
		return err
	})
	if err != nil {
		return "", time.Time{}, fmt.Errorf("create session: %w", err)
	}
	return secret, expires, nil
}

// SessionAccount returns the account for a session secret. Expired sessions
// and sessions of disabled accounts are rejected.
func (s *Store) SessionAccount(ctx context.Context, secret string) (Account, error) {
	if secret == "" {
		return Account{}, ErrNoSession
	}
	var a Account
	err := s.db.QueryRowContext(ctx, `SELECT a.id, a.username FROM dm_sessions s
		JOIN dm_accounts a ON a.id = s.dm_id
		WHERE s.token_hash = ? AND s.expires_at > ? AND a.disabled_at IS NULL`,
		token.Hash(secret), s.nowMillis()).Scan(&a.ID, &a.Username)
	if errors.Is(err, sql.ErrNoRows) {
		return Account{}, ErrNoSession
	}
	if err != nil {
		return Account{}, fmt.Errorf("load session: %w", err)
	}
	return a, nil
}

// DeleteSession revokes one session. Deleting an unknown session is not an error.
func (s *Store) DeleteSession(ctx context.Context, secret string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM dm_sessions WHERE token_hash = ?`, token.Hash(secret))
	return err
}

// DeleteExpiredSessions removes all expired sessions.
func (s *Store) DeleteExpiredSessions(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM dm_sessions WHERE expires_at <= ?`, s.nowMillis())
	return err
}

func (s *Store) inTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}
