package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"time"
)

var (
	ErrPublicKeyChanged            = errors.New("published key changed during confirmation")
	ErrKeyHistorySignerUnavailable = errors.New("key-history signing is unavailable")
)

type KeyHistoryEvent struct {
	PublicKey string    `json:"publicKey"`
	PrevHash  string    `json:"prevHash"`
	EntryHash string    `json:"entryHash"`
	Signature string    `json:"signature"`
	ChangedAt time.Time `json:"changedAt"`
}

func keyHistoryHash(prev string, userID int64, publicKey string, at int64) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|%d|%s|%d", prev, userID, publicKey, at)))
	return hex.EncodeToString(sum[:])
}

func (s *Store) RecordKeyHistory(userID int64, publicKey string, sign func(entryHash string) string) error {
	var prev string
	err := s.db.QueryRow(`SELECT entry_hash FROM user_key_history WHERE user_id = ? ORDER BY id DESC LIMIT 1`, userID).Scan(&prev)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	at := time.Now().Unix()
	hash := keyHistoryHash(prev, userID, publicKey, at)
	signature := ""
	if sign != nil {
		signature = sign(hash)
	}
	if signature == "" {
		return ErrKeyHistorySignerUnavailable
	}
	_, err = s.db.Exec(
		`INSERT INTO user_key_history (user_id, public_key, prev_hash, entry_hash, signature, changed_at) VALUES (?, ?, ?, ?, ?, ?)`,
		userID, publicKey, prev, hash, signature, at,
	)
	return err
}

// SetPublicKeyWithHistory commits the account key, signed transparency entry,
// and account security event together. A key must never become visible without
// the append-only history that clients use to detect unexpected key changes.
func (s *Store) SetPublicKeyWithHistory(user *User, publicKey, ip, keepSessionID string, sign func(entryHash string) string, initialBackup *KeyBackup) (string, bool, []string, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return "", false, nil, err
	}
	defer tx.Rollback()

	userID := user.ID
	var previousKeyValue sql.NullString
	if err := tx.QueryRow(`SELECT public_key FROM users WHERE id = ?`, userID).Scan(&previousKeyValue); err != nil {
		return "", false, nil, err
	}
	previousKey := previousKeyValue.String
	if previousKey != user.PublicKey {
		return "", false, nil, ErrPublicKeyChanged
	}
	if err := checkCurrentCredentials(tx, user, keepSessionID); err != nil {
		return "", false, nil, err
	}
	if initialBackup != nil {
		if previousKey != "" {
			return "", false, nil, ErrPublicKeyChanged
		}
		if _, err := readKeyBackup(tx, userID); err == nil {
			return "", false, nil, ErrPublicKeyChanged
		} else if err != ErrNotFound {
			return "", false, nil, err
		}
		if err := putKeyBackup(tx, userID, *initialBackup); err != nil {
			return "", false, nil, err
		}
	}
	if previousKey == publicKey {
		return previousKey, false, nil, tx.Commit()
	}

	var prevHash string
	err = tx.QueryRow(`SELECT entry_hash FROM user_key_history WHERE user_id = ? ORDER BY id DESC LIMIT 1`, userID).Scan(&prevHash)
	if err != nil && err != sql.ErrNoRows {
		return "", false, nil, err
	}
	at := time.Now().Unix()
	hash := keyHistoryHash(prevHash, userID, publicKey, at)
	signature := ""
	if sign != nil {
		signature = sign(hash)
	}
	if signature == "" {
		return "", false, nil, ErrKeyHistorySignerUnavailable
	}
	if _, err := tx.Exec(`UPDATE users SET public_key = ? WHERE id = ?`, publicKey, userID); err != nil {
		return "", false, nil, err
	}
	if _, err := tx.Exec(`INSERT INTO user_key_history (user_id, public_key, prev_hash, entry_hash, signature, changed_at) VALUES (?, ?, ?, ?, ?, ?)`, userID, publicKey, prevHash, hash, signature, at); err != nil {
		return "", false, nil, err
	}
	kind := "key.change"
	if previousKey == "" {
		kind = "key.publish"
	}
	if _, err := tx.Exec(`INSERT INTO security_events (user_id, kind, detail, ip, created_at) VALUES (?, ?, '', ?, ?)`, userID, kind, ip, at); err != nil {
		return "", false, nil, err
	}
	var revoked []string
	if previousKey != "" {
		if keepSessionID == "" {
			return "", false, nil, fmt.Errorf("current session is required to rotate the account key")
		}
		rows, err := tx.Query(`SELECT id FROM sessions WHERE user_id = ? AND id <> ?`, userID, keepSessionID)
		if err != nil {
			return "", false, nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return "", false, nil, errors.Join(err, rows.Close())
			}
			revoked = append(revoked, id)
		}
		if err := rows.Err(); err != nil {
			return "", false, nil, errors.Join(err, rows.Close())
		}
		if err := rows.Close(); err != nil {
			return "", false, nil, err
		}
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`, userID, keepSessionID); err != nil {
			return "", false, nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return "", false, nil, err
	}
	return previousKey, true, revoked, nil
}

func (s *Store) KeyHistory(userID int64) ([]KeyHistoryEvent, error) {
	rows, err := s.db.Query(
		`SELECT public_key, prev_hash, entry_hash, signature, changed_at FROM user_key_history WHERE user_id = ? ORDER BY id DESC LIMIT 100`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []KeyHistoryEvent
	for rows.Next() {
		var key, prevHash, entryHash, signature string
		var at int64
		if err := rows.Scan(&key, &prevHash, &entryHash, &signature, &at); err != nil {
			return nil, err
		}
		items = append(items, KeyHistoryEvent{PublicKey: key, PrevHash: prevHash, EntryHash: entryHash, Signature: signature, ChangedAt: time.Unix(at, 0)})
	}
	return items, rows.Err()
}

type KeyHistoryExportRow struct {
	UserID    int64
	PublicKey string
	PrevHash  string
	EntryHash string
	Signature string
	ChangedAt int64
}

func (s *Store) AllKeyHistory() ([]KeyHistoryExportRow, error) {
	rows, err := s.db.Query(`SELECT user_id, public_key, prev_hash, entry_hash, signature, changed_at FROM user_key_history ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []KeyHistoryExportRow
	for rows.Next() {
		var item KeyHistoryExportRow
		if err := rows.Scan(&item.UserID, &item.PublicKey, &item.PrevHash, &item.EntryHash, &item.Signature, &item.ChangedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

type UserKeyHead struct {
	ID        int64
	PublicKey string
}

func (s *Store) UsersMissingKeyHistory() ([]UserKeyHead, error) {
	rows, err := s.db.Query(`
		SELECT u.id, u.public_key FROM users u
		WHERE u.public_key <> '' AND NOT EXISTS (
			SELECT 1 FROM user_key_history h WHERE h.user_id = u.id
		)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UserKeyHead
	for rows.Next() {
		var item UserKeyHead
		if err := rows.Scan(&item.ID, &item.PublicKey); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

type UnsignedKeyHistoryEntry struct {
	ID        int64
	EntryHash string
}

func (s *Store) UnsignedKeyHistory() ([]UnsignedKeyHistoryEntry, error) {
	rows, err := s.db.Query(`SELECT id, entry_hash FROM user_key_history WHERE signature = ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UnsignedKeyHistoryEntry
	for rows.Next() {
		var item UnsignedKeyHistoryEntry
		if err := rows.Scan(&item.ID, &item.EntryHash); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Store) SetKeyHistorySignature(id int64, signature string) error {
	_, err := s.db.Exec(`UPDATE user_key_history SET signature = ? WHERE id = ?`, signature, id)
	return err
}
