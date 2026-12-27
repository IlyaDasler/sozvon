package store

// Группы комнат и смайлики канала.

func (s *Store) CreateRoomGroup(hubID int64, name string, roomIDs []int64) (int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT INTO room_groups (hub_id, name) VALUES (?, ?)`, hubID, name)
	if err != nil {
		return 0, err
	}
	groupID, err := result.LastInsertId()
	if err != nil {
		return 0, err
	}
	for _, roomID := range roomIDs {
		if _, err := tx.Exec(`UPDATE rooms SET group_id = ? WHERE id = ? AND hub_id = ?`, groupID, roomID, hubID); err != nil {
			return 0, err
		}
	}
	return groupID, tx.Commit()
}

func (s *Store) RenameRoomGroup(groupID int64, name string) error {
	_, err := s.db.Exec(`UPDATE room_groups SET name = ? WHERE id = ?`, name, groupID)
	return err
}

func (s *Store) DeleteRoomGroup(hubID, groupID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE rooms SET group_id = NULL WHERE hub_id = ? AND group_id = ?`, hubID, groupID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM room_groups WHERE id = ? AND hub_id = ?`, groupID, hubID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SetRoomGroup(roomID int64, groupID *int64) error {
	var value any
	if groupID != nil {
		value = *groupID
	}
	_, err := s.db.Exec(`UPDATE rooms SET group_id = ? WHERE id = ?`, value, roomID)
	return err
}

// DeleteRoomGroupIfEmpty удаляет группу, если в ней не осталось комнат.
func (s *Store) DeleteRoomGroupIfEmpty(hubID, groupID int64) error {
	_, err := s.db.Exec(`DELETE FROM room_groups WHERE id = ? AND hub_id = ? AND NOT EXISTS (SELECT 1 FROM rooms WHERE group_id = ?)`, groupID, hubID, groupID)
	return err
}

func (s *Store) AddHubEmoji(hubID int64, name, file string, byID int64) error {
	res, err := s.db.Exec(`INSERT INTO hub_emojis (hub_id,name,file,created_by)
 SELECT ?,?,?,? WHERE EXISTS(`+packWriter+`) AND (SELECT COUNT(*) FROM hub_emojis WHERE hub_id=?)<50`, hubID, name, file, byID, hubID, byID, hubID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}

func (s *Store) DeleteHubEmoji(hubID, user int64, name string) (string, error) {
	var file string
	err := s.db.QueryRow("DELETE FROM hub_emojis WHERE hub_id=? AND name=? AND EXISTS("+packWriter+") RETURNING file", hubID, name, hubID, user).Scan(&file)
	return file, err
}

func (s *Store) DeleteHubEmojiByID(hubID, user, emojiID int64) (string, error) {
	var file string
	err := s.db.QueryRow("DELETE FROM hub_emojis WHERE hub_id=? AND id=? AND EXISTS("+packWriter+") RETURNING file", hubID, emojiID, hubID, user).Scan(&file)
	return file, err
}
