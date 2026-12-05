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
	result, err := s.db.Exec(`
		INSERT INTO messages (from_id, to_id, text, created_at, attachments, preview, enc, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		fromID, toID, text, time.Now().UnixMilli(), attachments, preview, enc, replyTo)
	if err != nil {
		return nil, err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return nil, err
	}
	return s.DMByID(id)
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
	rows, err := s.db.Query(`
		SELECT `+dmColumns+` FROM messages
		WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)) AND id < ?
		ORDER BY id DESC LIMIT ?`, a, b, b, a, beforeID, limit)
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
	rows, err := s.db.Query(`SELECT `+dmColumns+` FROM messages
		WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)) AND id > ?
		ORDER BY id ASC LIMIT ?`, a, b, b, a, afterID, limit)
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
		SELECT m.from_id AS peer, MAX(m.id) AS last_id,
		       COALESCE((SELECT last_id FROM read_state WHERE user_id = ? AND conv = 'dm:' || m.from_id), ?) AS read_id
		FROM messages m
		WHERE m.to_id = ?
		GROUP BY m.from_id`, userID, dmBaseline, userID)
	if err != nil {
		return nil, err
	}
	// Сначала выбираем строки и закрываем набор: при одном соединении SQLite
	// вложенный COUNT внутри цикла ждёт освобождения соединения и вешает весь сервер
	type unreadRow struct {
		peer, lastID, readID int64
	}
	var pending []unreadRow
	for rows.Next() {
		var row unreadRow
		if err := rows.Scan(&row.peer, &row.lastID, &row.readID); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		if row.lastID > row.readID {
			pending = append(pending, row)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	list := []map[string]any{}
	for _, row := range pending {
		var count int64
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE from_id = ? AND to_id = ? AND id > ?`,
			row.peer, userID, row.readID).Scan(&count); err != nil {
			return nil, err
		}
		list = append(list, map[string]any{"peerId": row.peer, "count": count, "lastId": row.lastID, "lastRead": row.readID})
	}
	return list, nil
}

func (s *Store) MarkDMRead(userID, peerID int64) error {
	var lastID int64
	if err := s.db.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM messages WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)`,
		userID, peerID, peerID, userID).Scan(&lastID); err != nil {
		return err
	}
	_, err := s.db.Exec(`
		INSERT INTO read_state (user_id, conv, last_id) VALUES (?, ?, ?)
		ON CONFLICT (user_id, conv) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`,
		userID, "dm:"+strconv.FormatInt(peerID, 10), lastID)
	return err
}
