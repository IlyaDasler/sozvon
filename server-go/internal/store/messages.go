package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"
)

var ErrRoomMessageKeyCopyUnavailable = errors.New("room message has no key copy for this user")

// AddRoomMessageAccountCopy adds an account-key-encrypted copy for a member who
// can already decrypt a legacy v4 device copy. The compare-and-swap update keeps
// concurrent devices from overwriting each other's opaque key copies.
func (s *Store) AddRoomMessageAccountCopy(roomID, messageID, userID int64, sealedKey string) error {
	for attempt := 0; attempt < 5; attempt++ {
		message, err := s.RoomMessageByID(messageID)
		if err != nil {
			return err
		}
		if message.RoomID != roomID {
			return ErrNotFound
		}
		var envelope map[string]json.RawMessage
		if err := json.Unmarshal([]byte(message.Enc), &envelope); err != nil {
			return err
		}
		var version int
		if err := json.Unmarshal(envelope["v"], &version); err != nil || version != 4 {
			return ErrRoomMessageKeyCopyUnavailable
		}
		var copies []struct {
			UserID int64 `json:"userId"`
		}
		if err := json.Unmarshal(envelope["copies"], &copies); err != nil {
			return err
		}
		hasDeviceCopy := false
		for _, copy := range copies {
			if copy.UserID == userID {
				hasDeviceCopy = true
				break
			}
		}
		if !hasDeviceCopy {
			return ErrRoomMessageKeyCopyUnavailable
		}
		var accountCopies []struct {
			UserID    int64  `json:"userId"`
			SealedKey string `json:"sealedKey"`
		}
		if raw := envelope["accountCopies"]; len(raw) != 0 && string(raw) != "null" {
			if err := json.Unmarshal(raw, &accountCopies); err != nil {
				return err
			}
		}
		for _, copy := range accountCopies {
			if copy.UserID == userID {
				return nil
			}
		}
		accountCopies = append(accountCopies, struct {
			UserID    int64  `json:"userId"`
			SealedKey string `json:"sealedKey"`
		}{UserID: userID, SealedKey: sealedKey})
		raw, err := json.Marshal(accountCopies)
		if err != nil {
			return err
		}
		envelope["accountCopies"] = raw
		updated, err := json.Marshal(envelope)
		if err != nil {
			return err
		}
		result, err := s.db.Exec(`UPDATE room_messages SET enc = ? WHERE id = ? AND room_id = ? AND enc = ?`, string(updated), messageID, roomID, message.Enc)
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
	return errors.New("room message key copy update conflicted repeatedly")
}

type Message struct {
	ID          int64
	RoomID      int64
	FromID      int64
	Text        string
	Attachments string
	Preview     string
	Enc         string
	ReplyTo     *int64
	MentionAll  bool
	ThreadRoot  *int64
	EditedAt    *int64
	CreatedAt   int64
	Replies     int64
	RootFrom    *int64
}

const messageColumns = `id, room_id, from_id, text, created_at, attachments, preview, enc, reply_to, edited_at, thread_root, mention_all`

// countReplies: для корня считаем ответы по thread_root = id, для ответа — по его корню
const repliesExpr = `(SELECT COUNT(*) FROM room_messages r2
	WHERE r2.thread_root = COALESCE(room_messages.thread_root, room_messages.id))`

const rootFromExpr = `(SELECT r3.from_id FROM room_messages r3 WHERE r3.id = room_messages.thread_root)`

func scanMessage(row interface{ Scan(...any) error }) (*Message, error) {
	var message Message
	var attachments, preview, enc sql.NullString
	var replyTo, editedAt, threadRoot sql.NullInt64
	var mentionAll int
	var replies int64
	var rootFrom sql.NullInt64
	err := row.Scan(
		&message.ID, &message.RoomID, &message.FromID, &message.Text, &message.CreatedAt,
		&attachments, &preview, &enc, &replyTo, &editedAt, &threadRoot, &mentionAll,
		&replies, &rootFrom,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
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
	if rootFrom.Valid {
		value := rootFrom.Int64
		message.RootFrom = &value
	}
	message.MentionAll = mentionAll != 0
	message.Replies = replies
	return &message, nil
}

func (s *Store) CreateRoomMessage(roomID, fromID int64, text string, mentionAll bool, threadRoot, replyTo *int64) (*Message, error) {
	return s.CreateRoomMessageWithData(roomID, fromID, text, mentionAll, threadRoot, replyTo, "", "", "")
}

// CreateRoomMessageWithData persists the message body and its metadata in one
// insert so an encrypted message can never be acknowledged without its envelope.
func (s *Store) CreateRoomMessageWithData(roomID, fromID int64, text string, mentionAll bool, threadRoot, replyTo *int64, attachments, preview, enc string) (*Message, error) {
	message, _, err := s.CreateRoomMessageOnce(roomID, fromID, text, mentionAll, threadRoot, replyTo, attachments, preview, enc, "")
	return message, err
}

func (s *Store) CreateRoomMessageOnce(roomID, fromID int64, text string, mentionAll bool, threadRoot, replyTo *int64, attachments, preview, enc, sendID string) (*Message, bool, error) {
	mention := 0
	if mentionAll {
		mention = 1
	}
	result, err := s.db.Exec(
		`INSERT INTO room_messages (room_id, from_id, text, created_at, attachments, preview, enc, thread_root, reply_to, mention_all, send_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''))
		ON CONFLICT(from_id, room_id, send_id) WHERE send_id IS NOT NULL DO NOTHING`,
		roomID, fromID, text, time.Now().UnixMilli(), attachments, preview, enc, threadRoot, replyTo, mention, sendID,
	)
	if err != nil {
		return nil, false, err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return nil, false, err
	}
	if changed == 0 {
		message, err := scanMessage(s.db.QueryRow(`SELECT `+messageColumns+`, `+repliesExpr+`, `+rootFromExpr+`
			FROM room_messages WHERE from_id=? AND room_id=? AND send_id=? AND thread_root IS ?`, fromID, roomID, sendID, threadRoot))
		return message, false, err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return nil, false, err
	}
	message, err := s.RoomMessageByID(id)
	return message, true, err
}

func (s *Store) RoomMessageByID(id int64) (*Message, error) {
	row := s.db.QueryRow(`SELECT `+messageColumns+`, `+repliesExpr+`, `+rootFromExpr+` FROM room_messages WHERE id = ?`, id)
	return scanMessage(row)
}

// RoomMessages — лента комнаты: только корневые сообщения, от старых к новым.
func (s *Store) RoomMessages(roomID int64, limit int, before *int64) ([]*Message, error) {
	return s.roomMessages(roomID, limit, before, nil, false)
}

// RoomMessagesForHistory includes thread replies in the same ID-ordered page
// stream as root messages. It is used by background account-key recovery; the
// regular room feed intentionally remains root-only.
func (s *Store) RoomMessagesForHistory(roomID int64, limit int, before *int64) ([]*Message, error) {
	return s.roomMessages(roomID, limit, before, nil, true)
}

// RoomMessagesAfter returns the next page of top-level messages in reading order.
func (s *Store) RoomMessagesAfter(roomID, after int64, limit int) ([]*Message, error) {
	return s.roomMessages(roomID, limit, nil, &after, false)
}

func (s *Store) roomMessages(roomID int64, limit int, before, after *int64, includeThreads bool) ([]*Message, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	query := `SELECT ` + messageColumns + `, ` + repliesExpr + `, ` + rootFromExpr + `
		FROM room_messages WHERE room_id = ?`
	if !includeThreads {
		query += ` AND thread_root IS NULL`
	}
	args := []any{roomID}
	if before != nil {
		query += ` AND id < ?`
		args = append(args, *before)
	}
	if after != nil {
		query += ` AND id > ? ORDER BY id ASC LIMIT ?`
		args = append(args, *after)
	} else {
		query += ` ORDER BY id DESC LIMIT ?`
	}
	args = append(args, limit)
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list, err := collectMessages(rows)
	if err != nil || after != nil {
		return list, err
	}
	// Переворачиваем: клиенту нужен хронологический порядок
	for left, right := 0, len(list)-1; left < right; left, right = left+1, right-1 {
		list[left], list[right] = list[right], list[left]
	}
	return list, nil
}

func (s *Store) ThreadMessages(roomID, rootID int64) ([]*Message, error) {
	rows, err := s.db.Query(
		`SELECT `+messageColumns+`, `+repliesExpr+`, `+rootFromExpr+`
		 FROM room_messages WHERE room_id = ? AND (id = ? OR thread_root = ?) ORDER BY id`,
		roomID, rootID, rootID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return collectMessages(rows)
}

func collectMessages(rows *sql.Rows) ([]*Message, error) {
	var list []*Message
	for rows.Next() {
		message, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, message)
	}
	return list, rows.Err()
}

func (s *Store) RoomLastActivity(roomID int64) int64 {
	var last sql.NullInt64
	_ = s.db.QueryRow(`SELECT MAX(created_at) FROM room_messages WHERE room_id = ?`, roomID).Scan(&last)
	return last.Int64
}

func (s *Store) IsRoomMember(roomID, userID int64) (bool, error) {
	var exists int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM room_members m JOIN rooms r ON r.id = m.room_id
		WHERE m.room_id = ? AND m.user_id = ? AND `+roomAvailable, roomID, userID).Scan(&exists)
	if err != nil {
		return false, err
	}
	return exists > 0, nil
}

// ReadBaseline — до какого id считать прочитанным там, где человек ещё ничего не отмечал
// (значения, зафиксированные при появлении счётчиков; на свежей базе — нули).
func (s *Store) ReadBaseline() (dm, room int64) {
	row := s.db.QueryRow(`SELECT dm, room FROM read_baseline LIMIT 1`)
	if err := row.Scan(&dm, &room); err != nil {
		return 0, 0
	}
	return dm, room
}

// RoomNewestMessageID — самый новый id в комнате, включая ответы в тредах:
// отметка прочтения должна закрывать и их, иначе тред навсегда остаётся «непрочитанным».
func (s *Store) RoomNewestMessageID(roomID int64) (int64, error) {
	var id int64
	err := s.db.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM room_messages WHERE room_id = ?`, roomID).Scan(&id)
	return id, err
}

// UnreadRooms — комнаты с сообщениями после отметки прочтения (свои сообщения не считаем).
func (s *Store) UnreadRooms(userID int64) ([]map[string]any, error) {
	_, baseline := s.ReadBaseline()
	rows, err := s.db.Query(`
		SELECT r.id, COUNT(m.id) AS unread, MAX(m.id) AS last_id, COALESCE(rs.last_id, ?) AS read_id
		FROM rooms r
		JOIN room_messages m ON m.room_id = r.id AND m.from_id <> ?
		LEFT JOIN read_state rs ON rs.user_id = ? AND rs.conv = 'room:' || r.id
		WHERE r.id IN (SELECT room_id FROM room_members WHERE user_id = ?) AND `+roomAvailable+`
		AND m.id > COALESCE(rs.last_id, ?)
		GROUP BY r.id
		ORDER BY last_id DESC`, baseline, userID, userID, userID, baseline)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var roomID, unread, lastID, readID int64
		if err := rows.Scan(&roomID, &unread, &lastID, &readID); err != nil {
			return nil, err
		}
		list = append(list, map[string]any{"roomId": roomID, "count": unread, "lastId": lastID, "lastRead": readID})
	}
	return list, rows.Err()
}
func (s *Store) MarkRoomRead(userID, roomID, lastID int64) error {
	_, err := s.db.Exec(`
		INSERT INTO read_state (user_id, conv, last_id) VALUES (?, ?, ?)
		ON CONFLICT (user_id, conv) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`,
		userID, "room:"+strconv.FormatInt(roomID, 10), lastID)
	return err
}

func (s *Store) SetMessageAttachments(messageID int64, attachments string) (*Message, error) {
	if _, err := s.db.Exec(`UPDATE room_messages SET attachments = ? WHERE id = ?`, attachments, messageID); err != nil {
		return nil, err
	}
	return s.RoomMessageByID(messageID)
}

func (s *Store) SetMessageEnvelope(messageID int64, enc string) (*Message, error) {
	if _, err := s.db.Exec(`UPDATE room_messages SET enc = ? WHERE id = ?`, enc, messageID); err != nil {
		return nil, err
	}
	return s.RoomMessageByID(messageID)
}

func (s *Store) SetMessagePreview(messageID int64, preview string) (*Message, error) {
	if _, err := s.db.Exec(`UPDATE room_messages SET preview = ? WHERE id = ?`, preview, messageID); err != nil {
		return nil, err
	}
	return s.RoomMessageByID(messageID)
}
