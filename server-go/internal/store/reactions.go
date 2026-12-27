package store

import (
	"database/sql"
	"strings"
	"time"
)

type ReactionGroup struct {
	Emoji string
	Count int64
	Mine  bool
}

// ReactionsFor — реакции для набора сообщений: emoji, count, mine.
func (s *Store) ReactionsFor(kind string, messageIDs []int64, viewer int64) (map[int64][]map[string]any, error) {
	out := map[int64][]map[string]any{}
	if len(messageIDs) == 0 {
		return out, nil
	}
	placeholders := strings.TrimRight(strings.Repeat("?,", len(messageIDs)), ",")
	args := make([]any, 0, len(messageIDs)+1)
	args = append(args, kind)
	for _, id := range messageIDs {
		args = append(args, id)
	}
	rows, err := s.db.Query(`SELECT message_id, emoji, user_id FROM message_reactions WHERE kind = ? AND message_id IN (`+placeholders+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type group struct {
		emoji string
		count int64
		mine  bool
	}
	groups := map[int64]map[string]*group{}
	for rows.Next() {
		var messageID, userID int64
		var emoji string
		if err := rows.Scan(&messageID, &emoji, &userID); err != nil {
			return nil, err
		}
		if groups[messageID] == nil {
			groups[messageID] = map[string]*group{}
		}
		item := groups[messageID][emoji]
		if item == nil {
			item = &group{emoji: emoji}
			groups[messageID][emoji] = item
		}
		item.count++
		if userID == viewer {
			item.mine = true
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for messageID, byEmoji := range groups {
		list := make([]map[string]any, 0, len(byEmoji))
		for _, item := range byEmoji {
			list = append(list, map[string]any{"emoji": item.emoji, "count": item.count, "mine": item.mine})
		}
		out[messageID] = list
	}
	return out, nil
}

// ToggleReaction — поставить или снять смайлик, возвращает новое состояние.
func (s *Store) ToggleReaction(kind string, messageID, userID int64, emoji string) ([]map[string]any, error) {
	view, err := s.ToggleReactionViews(kind, messageID, userID, emoji)
	if err != nil {
		return nil, err
	}
	return view(userID), nil
}

// ToggleReactionViews reads one snapshot and keeps voter identities on the server.
// A broadcast must not use the sender's "mine" flag for other viewers.
func (s *Store) ToggleReactionViews(kind string, messageID, userID int64, emoji string) (func(int64) []map[string]any, error) {
	result, err := s.db.Exec(`INSERT INTO message_reactions (kind, message_id, user_id, emoji, created_at)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, message_id, user_id, emoji) DO NOTHING`,
		kind, messageID, userID, emoji, time.Now().UnixMilli())
	if err != nil {
		return nil, err
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}
	if inserted == 0 {
		if _, err := s.db.Exec(`DELETE FROM message_reactions WHERE kind = ? AND message_id = ? AND user_id = ? AND emoji = ?`,
			kind, messageID, userID, emoji); err != nil {
			return nil, err
		}
	}
	groups, err := s.ReactionUsers(kind, messageID)
	if err != nil {
		return nil, err
	}
	byUser := make(map[int64]map[string]bool)
	for _, group := range groups {
		for _, id := range group["userIds"].([]int64) {
			if byUser[id] == nil {
				byUser[id] = make(map[string]bool)
			}
			byUser[id][group["emoji"].(string)] = true
		}
	}
	return func(viewer int64) []map[string]any {
		list := make([]map[string]any, 0, len(groups))
		for _, group := range groups {
			key := group["emoji"].(string)
			list = append(list, map[string]any{"emoji": key, "count": int64(len(group["userIds"].([]int64))), "mine": byUser[viewer][key]})
		}
		return list
	}, nil
}

// ReactionUsers — кто поставил какие реакции (только для тех, кому видно).
func (s *Store) ReactionUsers(kind string, messageID int64) ([]map[string]any, error) {
	rows, err := s.db.Query(`SELECT emoji, user_id FROM message_reactions WHERE kind = ? AND message_id = ? ORDER BY created_at`, kind, messageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byEmoji := map[string][]int64{}
	order := []string{}
	for rows.Next() {
		var emoji string
		var userID int64
		if err := rows.Scan(&emoji, &userID); err != nil {
			return nil, err
		}
		if byEmoji[emoji] == nil {
			order = append(order, emoji)
		}
		byEmoji[emoji] = append(byEmoji[emoji], userID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	list := make([]map[string]any, 0, len(order))
	for _, emoji := range order {
		list = append(list, map[string]any{"emoji": emoji, "userIds": byEmoji[emoji]})
	}
	return list, nil
}

// ---------- пины ----------

func (s *Store) PinnedIDs(kind string, chatID int64) ([]int64, error) {
	rows, err := s.db.Query(`SELECT message_id FROM message_pins WHERE kind = ? AND chat_id = ? ORDER BY created_at`, kind, chatID)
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

func (s *Store) PinnedSet(kind string, chatID int64) (map[int64]bool, error) {
	ids, err := s.PinnedIDs(kind, chatID)
	if err != nil {
		return nil, err
	}
	set := make(map[int64]bool, len(ids))
	for _, id := range ids {
		set[id] = true
	}
	return set, nil
}

func (s *Store) AddPin(kind string, chatID, messageID, byID int64) error {
	_, err := s.db.Exec(`
		INSERT INTO message_pins (kind, chat_id, message_id, by_id, created_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (kind, message_id) DO NOTHING`, kind, chatID, messageID, byID, time.Now().UnixMilli())
	return err
}

func (s *Store) RemovePin(kind string, messageID int64) error {
	_, err := s.db.Exec(`DELETE FROM message_pins WHERE kind = ? AND message_id = ?`, kind, messageID)
	return err
}

// ---------- правка и удаление ----------

func (s *Store) SetMessageEnc(messageID int64, enc string) (*Message, error) {
	if _, err := s.db.Exec(`UPDATE room_messages SET enc = ?, edited_at = ? WHERE id = ?`, enc, time.Now().UnixMilli(), messageID); err != nil {
		return nil, err
	}
	return s.RoomMessageByID(messageID)
}

func (s *Store) DeleteMessage(messageID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var threadRoot sql.NullInt64
	if err := tx.QueryRow(`SELECT thread_root FROM room_messages WHERE id = ?`, messageID).Scan(&threadRoot); err != nil {
		return err
	}
	where, args := `id = ?`, []any{messageID}
	if !threadRoot.Valid {
		// A thread's replies are inaccessible without the root, so deleting the root
		// must remove the complete thread and its dependent reaction/pin rows atomically.
		where, args = `(id = ? OR thread_root = ?)`, []any{messageID, messageID}
	}
	for _, table := range []string{"message_reactions", "message_pins"} {
		if _, err := tx.Exec(`DELETE FROM `+table+` WHERE kind = 'room' AND message_id IN (SELECT id FROM room_messages WHERE `+where+`)`, args...); err != nil {
			return err
		}
	}
	result, err := tx.Exec(`DELETE FROM room_messages WHERE `+where, args...)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return sql.ErrNoRows
	}
	return tx.Commit()
}

func (s *Store) MessageRoom(messageID int64) (int64, int64, error) {
	var roomID, fromID int64
	err := s.db.QueryRow(`SELECT room_id, from_id FROM room_messages WHERE id = ?`, messageID).Scan(&roomID, &fromID)
	return roomID, fromID, err
}
