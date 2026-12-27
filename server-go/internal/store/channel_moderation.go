package store

import (
	"fmt"
	"time"
)

// roomAvailable includes the parent hub so its rooms cannot be opened independently.
const roomAvailable = `r.moderation_blocked_at = 0 AND NOT EXISTS (
	SELECT 1 FROM hubs h WHERE h.id = r.hub_id AND h.moderation_blocked_at <> 0)`

func (s *Store) SetChannelBlocked(kind string, id int64, blocked bool) error {
	var timestamp int64
	if blocked {
		timestamp = time.Now().UnixMilli()
	}
	var statement string
	switch kind {
	case "hub":
		statement = `UPDATE hubs SET moderation_blocked_at = ? WHERE id = ?`
	case "room":
		statement = `UPDATE rooms SET moderation_blocked_at = ? WHERE id = ?`
	default:
		return fmt.Errorf("invalid channel kind")
	}
	result, err := s.db.Exec(statement, timestamp, id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func (s *Store) ChannelAvailable(kind string, id int64) (bool, error) {
	var statement string
	switch kind {
	case "hub":
		statement = `SELECT EXISTS(SELECT 1 FROM hubs WHERE id = ? AND moderation_blocked_at = 0)`
	case "room":
		statement = `SELECT EXISTS(SELECT 1 FROM rooms r WHERE r.id = ? AND ` + roomAvailable + `)`
	default:
		return false, fmt.Errorf("invalid channel kind")
	}
	var available bool
	err := s.db.QueryRow(statement, id).Scan(&available)
	return available, err
}

func (s *Store) RoomsAndMembersForModeration(kind string, id int64) ([]int64, []int64, error) {
	var rooms []int64
	var members []int64
	readIDs := func(query string, dest *[]int64) error {
		rows, err := s.db.Query(query, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var value int64
			if err := rows.Scan(&value); err != nil {
				return err
			}
			*dest = append(*dest, value)
		}
		return rows.Err()
	}
	if kind == "hub" {
		if err := readIDs(`SELECT id FROM rooms WHERE hub_id = ?`, &rooms); err != nil {
			return nil, nil, err
		}
		return rooms, members, readIDs(`SELECT user_id FROM hub_members WHERE hub_id = ?`, &members)
	}
	if kind == "room" {
		err := readIDs(`SELECT user_id FROM room_members WHERE room_id = ?`, &members)
		return []int64{id}, members, err
	}
	return nil, nil, fmt.Errorf("invalid channel kind")
}
