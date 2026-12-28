package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"
)

// Личные сообщения между двумя людьми.

type DMMessage struct {
	ID          int64
	FromID      int64
	ToID        int64
	Text        string
	CreatedAt   int64
	Attachments string
	Preview     string
	Enc         string
	ReplyTo     *int64
	EditedAt    *int64
	ThreadRoot  *int64
	MentionAll  bool
}

func scanDM(row interface{ Scan(...any) error }) (*DMMessage, error) {
	var message DMMessage
	var replyTo, editedAt, threadRoot sql.NullInt64
	var attachments, preview, enc sql.NullString
	var mentionAll int
	err := row.Scan(&message.ID, &message.FromID, &message.ToID, &message.Text, &message.CreatedAt,
		&attachments, &preview, &enc, &replyTo, &editedAt, &threadRoot, &mentionAll)
	if err != nil {
		return nil, err
	}
	message.Attachments = attachments.String
	message.Preview = preview.String
	message.Enc = enc.String
	if replyTo.Valid {
		value := replyTo.Int64
		message.ReplyTo = &value
	}
	if editedAt.Valid {
		value := editedAt.Int64
		message.EditedAt = &value
	}
	if threadRoot.Valid {
		value := threadRoot.Int64
		message.ThreadRoot = &value
	}
	message.MentionAll = mentionAll != 0
	return &message, nil
}

const dmColumns = `id, from_id, to_id, text, created_at, attachments, preview, enc, reply_to, edited_at, thread_root, mention_all`

var ErrDMMessageKeyCopyUnavailable = errors.New("dm message has no key copy for this user")

func (s *Store) InsertDM(fromID, toID int64, text, attachments, preview, enc string, replyTo *int64) (*DMMessage, error) {
	message, _, err := s.InsertDMOnce(fromID, toID, text, attachments, preview, enc, replyTo, "")
	return message, err
}

func (s *Store) InsertDMOnce(fromID, toID int64, text, attachments, preview, enc string, replyTo *int64, sendID string) (*DMMessage, bool, error) {
	// Only persist a send once its acknowledgement can be read. Use the same
	// transaction for both reads because the store has a single connection.
	tx, err := s.db.Begin()
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`
		INSERT INTO messages (from_id, to_id, text, created_at, attachments, preview, enc, reply_to, send_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''))
		ON CONFLICT(from_id, to_id, send_id) WHERE send_id IS NOT NULL DO NOTHING`,
		fromID, toID, text, time.Now().UnixMilli(), attachments, preview, enc, replyTo, sendID)
	if err != nil {
		return nil, false, err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return nil, false, err
	}
	var row *sql.Row
	if changed == 0 {
		row = tx.QueryRow(`SELECT `+dmColumns+` FROM messages WHERE from_id=? AND to_id=? AND send_id=?`, fromID, toID, sendID)
	} else {
		id, err := result.LastInsertId()
		if err != nil {
			return nil, false, err
		}
		row = tx.QueryRow(`SELECT `+dmColumns+` FROM messages WHERE id = ?`, id)
	}
	message, err := scanDM(row)
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return message, changed != 0, nil
}

func (s *Store) DMByID(id int64) (*DMMessage, error) {
	row := s.db.QueryRow(`SELECT `+dmColumns+` FROM messages WHERE id = ?`, id)
	message, err := scanDM(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return message, nil
}

func (s *Store) DMHistory(a, b int64, beforeID int64, limit int) ([]*DMMessage, error) {
	if beforeID == 0 {
		beforeID = 1 << 62
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	// SQLite объединяет два упорядоченных прохода по messages_pair без сортировки всего диалога.
	rows, err := s.db.Query(`
		SELECT `+dmColumns+` FROM messages WHERE from_id = ? AND to_id = ? AND id < ?
		UNION ALL
		SELECT `+dmColumns+` FROM messages WHERE from_id = ? AND to_id = ? AND id < ? AND ? <> ?
		ORDER BY id DESC LIMIT ?`, a, b, beforeID, b, a, beforeID, a, b, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []*DMMessage
	for rows.Next() {
		message, err := scanDM(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, message)
	}
	// Как в Node: отдаём по возрастанию
	for left, right := 0, len(list)-1; left < right; left, right = left+1, right-1 {
		list[left], list[right] = list[right], list[left]
	}
	return list, rows.Err()
}

// DMHistoryAfter pages a conversation in chronological order from an exclusive
// message-ID cursor for bounded background history migrations.
func (s *Store) DMHistoryAfter(a, b, afterID int64, limit int) ([]*DMMessage, error) {
	if afterID < 0 {
		afterID = 0
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.Query(`
		SELECT `+dmColumns+` FROM messages WHERE from_id = ? AND to_id = ? AND id > ?
		UNION ALL
		SELECT `+dmColumns+` FROM messages WHERE from_id = ? AND to_id = ? AND id > ? AND ? <> ?
		ORDER BY id ASC LIMIT ?`, a, b, afterID, b, a, afterID, a, b, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []*DMMessage
	for rows.Next() {
		message, err := scanDM(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, message)
	}
	return list, rows.Err()
}

func (s *Store) SetDMEnc(id int64, enc string) (*DMMessage, error) {
	if _, err := s.db.Exec(`UPDATE messages SET enc = ?, text = '', edited_at = ? WHERE id = ?`, enc, time.Now().UnixMilli(), id); err != nil {
		return nil, err
	}
	return s.DMByID(id)
}

// AddDMMessageAccountCopy appends a recipient-only, account-wrapped copy of a
// legacy device ratchet key. The server stores the opaque sealed value only.
func (s *Store) AddDMMessageAccountCopy(messageID, userID int64, deviceHash, sealedKey string) error {
	for attempt := 0; attempt < 5; attempt++ {
		message, err := s.DMByID(messageID)
		if err != nil {
			return err
		}
		if message.ToID != userID || message.Enc == "" {
			return ErrDMMessageKeyCopyUnavailable
		}
		var envelope map[string]json.RawMessage
		if err := json.Unmarshal([]byte(message.Enc), &envelope); err != nil {
			return err
		}
		var version int
		if err := json.Unmarshal(envelope["v"], &version); err != nil || version != 3 {
			return ErrDMMessageKeyCopyUnavailable
		}
		var deviceCopies []struct {
			UserID     int64  `json:"userId"`
			DeviceHash string `json:"deviceHash"`
		}
		if err := json.Unmarshal(envelope["copies"], &deviceCopies); err != nil {
			return err
		}
		hasDeviceCopy := false
		for _, copy := range deviceCopies {
			if copy.DeviceHash == deviceHash && (copy.UserID == 0 || copy.UserID == userID) {
				hasDeviceCopy = true
				break
			}
		}
		if !hasDeviceCopy {
			return ErrDMMessageKeyCopyUnavailable
		}
		var copies []struct {
			UserID     int64  `json:"userId"`
			DeviceHash string `json:"deviceHash"`
			SealedKey  string `json:"sealedKey"`
		}
		if raw := envelope["accountCopies"]; len(raw) != 0 && string(raw) != "null" {
			if err := json.Unmarshal(raw, &copies); err != nil {
				return err
			}
		}
		for _, copy := range copies {
			if copy.UserID == userID && copy.DeviceHash == deviceHash {
				return nil
			}
		}
		if len(copies) >= 64 {
			return ErrDMMessageKeyCopyUnavailable
		}
		copies = append(copies, struct {
			UserID     int64  `json:"userId"`
			DeviceHash string `json:"deviceHash"`
			SealedKey  string `json:"sealedKey"`
		}{userID, deviceHash, sealedKey})
		raw, err := json.Marshal(copies)
		if err != nil {
			return err
		}
		envelope["accountCopies"] = raw
		updated, err := json.Marshal(envelope)
		if err != nil {
			return err
		}
		result, err := s.db.Exec(`UPDATE messages SET enc = ? WHERE id = ? AND to_id = ? AND enc = ?`, string(updated), messageID, userID, message.Enc)
		if err != nil {
			return err
		}
		changed, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if changed == 1 {
			return nil
		}
	}
	return errors.New("dm message key copy update conflicted repeatedly")
}

func (s *Store) DeleteDM(id int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, table := range []string{"message_reactions", "message_pins"} {
		if _, err := tx.Exec(`DELETE FROM `+table+` WHERE kind = 'dm' AND message_id = ?`, id); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`DELETE FROM messages WHERE id = ?`, id); err != nil {
		return err
	}
	return tx.Commit()
}

func dmAttachmentJSON(raw string) []map[string]any {
	if raw == "" {
		return []map[string]any{}
	}
	var list []map[string]any
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return []map[string]any{}
	}
	return list
}

// DMPinnedIDs — закреплённые сообщения переписки.
func (s *Store) DMPinnedIDs(a, b int64) ([]int64, error) {
	rows, err := s.db.Query(`
		SELECT p.message_id FROM message_pins p
		JOIN messages m ON m.id = p.message_id
		WHERE p.kind = 'dm' AND ((m.from_id = ? AND m.to_id = ?) OR (m.from_id = ? AND m.to_id = ?))
		ORDER BY p.created_at`, a, b, b, a)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// UnreadDM — непрочитанные личные переписки: [{peerId,count,lastId}].
// Считаем только входящие: свои сообщения непрочитанными быть не могут.
func (s *Store) UnreadDM(userID int64) ([]map[string]any, error) {
	dmBaseline, _ := s.ReadBaseline()
	rows, err := s.db.Query(`
		SELECT m.from_id, COUNT(*), MAX(m.id), COALESCE(rs.last_id, ?)
		FROM messages m
		LEFT JOIN read_state rs ON rs.user_id = ? AND rs.conv = 'dm:' || m.from_id
		WHERE m.to_id = ? AND m.id > COALESCE(rs.last_id, ?)
		GROUP BY m.from_id`, dmBaseline, userID, userID, dmBaseline)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var peer, count, lastID, readID int64
		if err := rows.Scan(&peer, &count, &lastID, &readID); err != nil {
			return nil, err
		}
		list = append(list, map[string]any{"peerId": peer, "count": count, "lastId": lastID, "lastRead": readID})
	}
	return list, rows.Err()
}

func (s *Store) MarkDMRead(userID, peerID int64) error {
	_, err := s.MarkDMReadThrough(userID, peerID, 0)
	return err
}

func (s *Store) MarkDMReadThrough(userID, peerID, lastID int64) (int64, error) {
	if lastID == 0 {
		if err := s.db.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM messages WHERE from_id = ? AND to_id = ?`,
			peerID, userID).Scan(&lastID); err != nil {
			return 0, err
		}
	} else {
		var found bool
		if err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM messages WHERE id = ? AND from_id = ? AND to_id = ?)`, lastID, peerID, userID).Scan(&found); err != nil {
			return 0, err
		}
		if !found {
			return 0, ErrNotFound
		}
	}
	_, err := s.db.Exec(`
		INSERT INTO read_state (user_id, conv, last_id) VALUES (?, ?, ?)
		ON CONFLICT (user_id, conv) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`,
		userID, "dm:"+strconv.FormatInt(peerID, 10), lastID)
	return lastID, err
}
