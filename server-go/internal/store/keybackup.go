package store

import (
	"database/sql"
	"errors"
)

// KeyBackup — ключ шифрования пользователя, запечатанный паролем на клиенте.
type KeyBackup struct {
	Salt             string
	IV               string
	CT               string
	Iterations       int
	LegacySalt       string
	LegacyIV         string
	LegacyCT         string
	LegacyIterations int
	UpdatedAt        int64
	NeedsRewrap      bool
}

func (s *Store) KeyBackup(userID int64) (*KeyBackup, error) {
	return readKeyBackup(s.db, userID)
}

// Credentials and the session may change during password verification.
// A revoked session must not look like a missing backup to the client.
func (s *Store) KeyBackupForSession(user *User, sessionID string) (*KeyBackup, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := checkCurrentCredentials(tx, user, sessionID); err != nil {
		if errors.Is(err, ErrNotFound) {
			return nil, ErrCredentialsChanged
		}
		return nil, err
	}
	return readKeyBackup(tx, user.ID)
}

func readKeyBackup(db interface {
	QueryRow(string, ...any) *sql.Row
}, userID int64) (*KeyBackup, error) {
	var b KeyBackup
	err := db.QueryRow(
		`SELECT salt, iv, ct, iterations, legacy_salt, legacy_iv, legacy_ct, legacy_iterations, updated_at, needs_rewrap FROM key_backups WHERE user_id = ?`,
		userID,
	).Scan(&b.Salt, &b.IV, &b.CT, &b.Iterations, &b.LegacySalt, &b.LegacyIV, &b.LegacyCT, &b.LegacyIterations, &b.UpdatedAt, &b.NeedsRewrap)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

// Recheck the session and credentials in the same transaction as the write.
// Another device may have rotated the backup while the password was verified.
func (s *Store) PutKeyBackup(user *User, sessionID string, b KeyBackup) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := checkCurrentCredentials(tx, user, sessionID); err != nil {
		return err
	}
	if err := putKeyBackup(tx, user.ID, b); err != nil {
		return err
	}
	return tx.Commit()
}

func putKeyBackup(db interface {
	Exec(string, ...any) (sql.Result, error)
}, userID int64, b KeyBackup) error {
	_, err := db.Exec(`
		INSERT INTO key_backups (user_id, salt, iv, ct, iterations, legacy_salt, legacy_iv, legacy_ct, legacy_iterations, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
		ON CONFLICT(user_id) DO UPDATE SET
			salt = excluded.salt,
			iv = excluded.iv,
			ct = excluded.ct,
			iterations = excluded.iterations,
			legacy_salt = excluded.legacy_salt,
			legacy_iv = excluded.legacy_iv,
			legacy_ct = excluded.legacy_ct,
			legacy_iterations = excluded.legacy_iterations,
			needs_rewrap = 0,
			updated_at = unixepoch()`,
		userID, b.Salt, b.IV, b.CT, b.Iterations, b.LegacySalt, b.LegacyIV, b.LegacyCT, b.LegacyIterations)
	return err
}

func markBackupForRewrap(tx *sql.Tx, userID int64) error {
	_, err := tx.Exec(`UPDATE key_backups SET needs_rewrap = 1 WHERE user_id = ?`, userID)
	return err
}
