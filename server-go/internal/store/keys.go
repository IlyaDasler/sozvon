package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// ---------- ключи переписки ----------

func (s *Store) ConvEpoch(conv string) (int64, error) {
	var epoch sql.NullInt64
	err := s.db.QueryRow(`SELECT MAX(epoch) FROM conv_keys WHERE conv = ?`, conv).Scan(&epoch)
	return epoch.Int64, err
}

func (s *Store) ConvKeyMine(conv string, userID, epoch int64) (string, error) {
	var sealed string
	err := s.db.QueryRow(`SELECT sealed FROM conv_keys WHERE conv = ? AND epoch = ? AND user_id = ?`, conv, epoch, userID).Scan(&sealed)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return sealed, err
}

func (s *Store) ConvKeyRecipientHash(conv string, userID, epoch int64) (string, error) {
	var keyHash string
	err := s.db.QueryRow(`SELECT recipient_key_hash FROM conv_keys WHERE conv = ? AND epoch = ? AND user_id = ?`, conv, epoch, userID).Scan(&keyHash)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return keyHash, err
}

// Only return the public field needed to check the recipients. A single
// bound JSON array also works for rooms larger than SQLite's parameter limit.
func (s *Store) ConvPublicKeys(members []int64) (map[int64]string, error) {
	ids, err := json.Marshal(members)
	if err != nil {
		return nil, err
	}
	return s.keyFields(`SELECT id, coalesce(public_key, '') FROM users WHERE id IN (SELECT value FROM json_each(?))`, string(ids))
}

func (s *Store) ConvKeyHolders(conv string, epoch int64) (map[int64]string, error) {
	return s.keyFields(`SELECT user_id, recipient_key_hash FROM conv_keys WHERE conv = ? AND epoch = ?`, conv, epoch)
}

func (s *Store) keyFields(query string, args ...any) (map[int64]string, error) {
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	values := make(map[int64]string)
	for rows.Next() {
		var id int64
		var value string
		if err := rows.Scan(&id, &value); err != nil {
			return nil, err
		}
		values[id] = value
	}
	return values, rows.Err()
}

func (s *Store) AddConvKeys(conv string, epoch int64, byID int64, sealed map[int64]string, recipientHashes map[int64]string) (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	changed := false
	now := time.Now().UnixMilli()
	for userID, envelope := range sealed {
		keyHash := recipientHashes[userID]
		result, err := tx.Exec(`
			INSERT INTO conv_keys (conv, epoch, user_id, sealed, by_id, created_at, recipient_key_hash) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (conv, epoch, user_id) DO UPDATE SET sealed = excluded.sealed, recipient_key_hash = excluded.recipient_key_hash
			WHERE conv_keys.recipient_key_hash != excluded.recipient_key_hash`,
			conv, epoch, userID, envelope, byID, now, keyHash)
		if err != nil {
			return false, err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return false, err
		}
		changed = changed || n > 0
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return changed, nil
}

// ConvKeysMine — все версии ключа, запечатанные для этого человека: {epoch: sealed}
func (s *Store) ConvKeysMine(conv string, userID int64) (map[string]string, error) {
	rows, err := s.db.Query(`SELECT epoch, sealed FROM conv_keys WHERE conv = ? AND user_id = ?`, conv, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var epoch int64
		var sealed string
		if err := rows.Scan(&epoch, &sealed); err != nil {
			return nil, err
		}
		key := ""
		for value := epoch; value > 0; value /= 10 {
			key = string(rune('0'+value%10)) + key
		}
		if key == "" {
			key = "0"
		}
		out[key] = sealed
	}
	return out, rows.Err()
}
