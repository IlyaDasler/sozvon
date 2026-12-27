package store

import (
	"database/sql"
	"errors"
	"time"
)

var ErrHubBanned = errors.New("user is banned from hub")

// ---------- участники канала ----------

func (s *Store) HubIsManager(hubID, userID int64) (bool, error) {
	var owner int64
	if err := s.db.QueryRow(`SELECT owner_id FROM hubs WHERE id = ? AND moderation_blocked_at = 0`, hubID).Scan(&owner); err != nil {
		return false, err
	}
	if owner == userID {
		return true, nil
	}
	var manager int
	err := s.db.QueryRow(`SELECT manager FROM hub_members WHERE hub_id = ? AND user_id = ?`, hubID, userID).Scan(&manager)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return manager != 0, err
}

func (s *Store) AddHubMember(hubID, userID int64) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO hub_members (hub_id, user_id, manager, created_at) VALUES (?, ?, 0, ?)`, hubID, userID, time.Now().UnixMilli())
	return err
}

// AddHubMemberWithRooms atomically adds a member to the hub, its public rooms,
// and optionally one explicitly selected room. The ban check shares the same
// transaction so a concurrent ban cannot be bypassed by a stale API check.
func (s *Store) AddHubMemberWithRooms(hubID, userID, extraRoomID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var banned int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM hub_bans WHERE hub_id = ? AND user_id = ?`, hubID, userID).Scan(&banned); err != nil {
		return err
	}
	if banned > 0 {
		return ErrHubBanned
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO hub_members (hub_id, user_id, manager, created_at) VALUES (?, ?, 0, ?)`, hubID, userID, time.Now().UnixMilli()); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	if _, err := tx.Exec(`INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) SELECT id, ?, ? FROM rooms WHERE hub_id = ? AND private = 0`, userID, now, hubID); err != nil {
		return err
	}
	if extraRoomID != 0 {
		var belongs int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM rooms WHERE id = ? AND hub_id = ?`, extraRoomID, hubID).Scan(&belongs); err != nil {
			return err
		}
		if belongs == 0 {
			return ErrNotFound
		}
		if _, err := tx.Exec(`INSERT INTO room_members (room_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT(room_id, user_id) DO UPDATE SET via_role=0`, extraRoomID, userID, now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RemoveHubMember — убирает из канала и из всех его комнат.
func (s *Store) RemoveHubMember(hubID, userID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM hub_members WHERE hub_id = ? AND user_id = ?`, hubID, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM room_members WHERE user_id = ? AND room_id IN (SELECT id FROM rooms WHERE hub_id = ?)`, userID, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_nicknames WHERE hub_id = ? AND user_id = ?`, hubID, userID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) SetHubManager(hubID, userID int64, manager bool) error {
	value := 0
	if manager {
		value = 1
	}
	_, err := s.db.Exec(`UPDATE hub_members SET manager = ? WHERE hub_id = ? AND user_id = ?`, value, hubID, userID)
	return err
}

func (s *Store) AssignHubRole(hubID, userID, roleID int64) error {
	var value any
	if roleID != 0 {
		value = roleID
	}
	_, err := s.db.Exec(`UPDATE hub_members SET role_id = ? WHERE hub_id = ? AND user_id = ?`, value, hubID, userID)
	return err
}

func (s *Store) SetHubNickname(hubID, userID int64, name string) error {
	if name == "" {
		_, err := s.db.Exec(`DELETE FROM hub_nicknames WHERE hub_id = ? AND user_id = ?`, hubID, userID)
		return err
	}
	_, err := s.db.Exec(`
		INSERT INTO hub_nicknames (hub_id, user_id, name) VALUES (?, ?, ?)
		ON CONFLICT (hub_id, user_id) DO UPDATE SET name = excluded.name`, hubID, userID, name)
	return err
}

// ---------- приглашения и баны канала ----------

func (s *Store) InviteToHub(hubID int64, byID int64, userIDs []int64) error {
	now := time.Now().UnixMilli()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, userID := range userIDs {
		// Проверка бана внутри той же транзакции: отдельный запрос ждал бы освобождения соединения
		var banned int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM hub_bans WHERE hub_id = ? AND user_id = ?`, hubID, userID).Scan(&banned); err != nil {
			return err
		}
		if banned > 0 {
			continue
		}
		var member int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM hub_members WHERE hub_id = ? AND user_id = ?`, hubID, userID).Scan(&member); err != nil {
			return err
		}
		if member > 0 {
			continue
		}
		if _, err := tx.Exec(`
			INSERT INTO hub_invites (hub_id, user_id, by_id, created_at) VALUES (?, ?, ?, ?)
			ON CONFLICT (hub_id, user_id) DO UPDATE SET by_id = excluded.by_id, created_at = excluded.created_at`,
			hubID, userID, byID, now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) AcceptHubInvite(hubID, userID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM hub_invites i JOIN hubs h ON h.id = i.hub_id
		WHERE i.hub_id = ? AND i.user_id = ? AND h.moderation_blocked_at = 0`, hubID, userID).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return ErrNotFound
	}
	var banned int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM hub_bans WHERE hub_id = ? AND user_id = ?`, hubID, userID).Scan(&banned); err != nil {
		return err
	}
	if banned > 0 {
		if _, err := tx.Exec(`DELETE FROM hub_invites WHERE hub_id = ? AND user_id = ?`, hubID, userID); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		return ErrHubBanned
	}
	if _, err := tx.Exec(`DELETE FROM hub_invites WHERE hub_id = ? AND user_id = ?`, hubID, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO hub_members (hub_id, user_id, manager, created_at) VALUES (?, ?, 0, ?)`, hubID, userID, time.Now().UnixMilli()); err != nil {
		return err
	}
	// В канале участник сразу попадает во все его публичные комнаты (как hubs.join в Node)
	if _, err := tx.Exec(`INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) SELECT id, ?, ? FROM rooms WHERE hub_id = ? AND private = 0`, userID, time.Now().UnixMilli(), hubID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) AddMemberToHubRooms(hubID, userID int64) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) SELECT id, ?, ? FROM rooms WHERE hub_id = ? AND private = 0`, userID, time.Now().UnixMilli(), hubID)
	return err
}

func (s *Store) DeclineHubInvite(hubID, userID int64) error {
	_, err := s.db.Exec(`DELETE FROM hub_invites WHERE hub_id = ? AND user_id = ?`, hubID, userID)
	return err
}

func (s *Store) BanFromHub(hubID, userID, byID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`
		INSERT INTO hub_bans (hub_id, user_id, by_id, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (hub_id, user_id) DO NOTHING`, hubID, userID, byID, time.Now().UnixMilli()); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_invites WHERE hub_id = ? AND user_id = ?`, hubID, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_members WHERE hub_id = ? AND user_id = ?`, hubID, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM room_members WHERE user_id = ? AND room_id IN (SELECT id FROM rooms WHERE hub_id = ?)`, userID, hubID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) UnbanFromHub(hubID, userID int64) error {
	_, err := s.db.Exec(`DELETE FROM hub_bans WHERE hub_id = ? AND user_id = ?`, hubID, userID)
	return err
}

// ---------- роли канала ----------

func (s *Store) CreateHubRole(hubID int64, name, color string, perms int64) (int64, error) {
	result, err := s.db.Exec(`INSERT INTO hub_roles (hub_id, name, color, perms, created_at) VALUES (?, ?, ?, ?, ?)`, hubID, name, color, perms, time.Now().UnixMilli())
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}

func (s *Store) UpdateHubRole(hubID, roleID int64, name, color *string, perms *int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists int
	if err := tx.QueryRow(`SELECT 1 FROM hub_roles WHERE id = ? AND hub_id = ?`, roleID, hubID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if name != nil {
		if _, err := tx.Exec(`UPDATE hub_roles SET name = ? WHERE id = ? AND hub_id = ?`, *name, roleID, hubID); err != nil {
			return err
		}
	}
	if color != nil {
		if _, err := tx.Exec(`UPDATE hub_roles SET color = ? WHERE id = ? AND hub_id = ?`, *color, roleID, hubID); err != nil {
			return err
		}
	}
	if perms != nil {
		if _, err := tx.Exec(`UPDATE hub_roles SET perms = ? WHERE id = ? AND hub_id = ?`, *perms, roleID, hubID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) DeleteHubRole(hubID, roleID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`DELETE FROM hub_roles WHERE id = ? AND hub_id = ?`, roleID, hubID)
	if err != nil {
		return err
	}
	if affected, err := result.RowsAffected(); err != nil {
		return err
	} else if affected == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec(`UPDATE hub_members SET role_id = NULL WHERE hub_id = ? AND role_id = ?`, hubID, roleID); err != nil {
		return err
	}
	return tx.Commit()
}

// ---------- комнаты ----------

func (s *Store) DeleteRoom(roomID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := deleteRoomMessagesAndReferencesTx(tx, roomID); err != nil {
		return err
	}
	result, err := tx.Exec(`DELETE FROM rooms WHERE id = ?`, roomID)
	if err != nil {
		return err
	}
	if affected, err := result.RowsAffected(); err != nil {
		return err
	} else if affected == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

func (s *Store) BanFromRoom(roomID, userID, byID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`
		INSERT INTO room_bans (room_id, user_id, by_id, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (room_id, user_id) DO NOTHING`, roomID, userID, byID, time.Now().UnixMilli()); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM room_members WHERE room_id = ? AND user_id = ?`, roomID, userID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) UnbanFromRoom(roomID, userID int64) error {
	_, err := s.db.Exec(`DELETE FROM room_bans WHERE room_id = ? AND user_id = ?`, roomID, userID)
	return err
}

func (s *Store) RemoveRoomMember(roomID, userID int64) error {
	_, err := s.db.Exec(`DELETE FROM room_members WHERE room_id = ? AND user_id = ?`, roomID, userID)
	return err
}

func (s *Store) AssignRoomRole(roomID, userID, roleID int64) error {
	var value any
	if roleID != 0 {
		value = roleID
	}
	_, err := s.db.Exec(`UPDATE room_members SET role_id = ? WHERE room_id = ? AND user_id = ?`, value, roomID, userID)
	return err
}

func (s *Store) EnsureRoomMember(roomID, userID int64) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) VALUES (?, ?, ?)`, roomID, userID, time.Now().UnixMilli())
	return err
}

func (s *Store) CreateRoomRole(roomID int64, name, color string, perms int64) (int64, error) {
	result, err := s.db.Exec(`INSERT INTO room_roles (room_id, name, color, perms, created_at) VALUES (?, ?, ?, ?, ?)`, roomID, name, color, perms, time.Now().UnixMilli())
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}

func (s *Store) DeleteRoomRole(roomID, roleID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`DELETE FROM room_roles WHERE id = ? AND room_id = ?`, roleID, roomID)
	if err != nil {
		return err
	}
	if affected, err := result.RowsAffected(); err != nil {
		return err
	} else if affected == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec(`UPDATE room_members SET role_id = NULL WHERE room_id = ? AND role_id = ?`, roomID, roleID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) UpdateRoomRole(roomID, roleID int64, name, color *string, perms *int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists int
	if err := tx.QueryRow(`SELECT 1 FROM room_roles WHERE id = ? AND room_id = ?`, roleID, roomID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if name != nil {
		if _, err := tx.Exec(`UPDATE room_roles SET name = ? WHERE id = ? AND room_id = ?`, *name, roleID, roomID); err != nil {
			return err
		}
	}
	if color != nil {
		if _, err := tx.Exec(`UPDATE room_roles SET color = ? WHERE id = ? AND room_id = ?`, *color, roleID, roomID); err != nil {
			return err
		}
	}
	if perms != nil {
		if _, err := tx.Exec(`UPDATE room_roles SET perms = ? WHERE id = ? AND room_id = ?`, *perms, roleID, roomID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) RoomOwner(roomID int64) (int64, error) {
	var owner int64
	err := s.db.QueryRow(`SELECT owner_id FROM rooms WHERE id = ?`, roomID).Scan(&owner)
	return owner, err
}

func (s *Store) HubRoleByID(hubID, roleID int64) (*RoleRow, error) {
	var role RoleRow
	err := s.db.QueryRow(`SELECT id, name, color, perms, created_at FROM hub_roles WHERE id = ? AND hub_id = ?`, roleID, hubID).
		Scan(&role.ID, &role.Name, &role.Color, &role.Perms, &role.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &role, nil
}

// RoomPerms uses channel roles for channel rooms and local roles for standalone rooms.
func (s *Store) RoomPerms(roomID, userID int64) (int64, error) {
	var ownerID, perms int64
	err := s.db.QueryRow(`
		SELECT r.owner_id, CASE WHEN h.owner_id = rm.user_id OR hm.manager = 1 THEN 511
		    ELSE COALESCE(hr.perms, rr.perms, r.default_perms) END
		FROM rooms r
		JOIN room_members rm ON rm.room_id = r.id AND rm.user_id = ?
		LEFT JOIN hubs h ON h.id = r.hub_id
		LEFT JOIN hub_members hm ON hm.hub_id = r.hub_id AND hm.user_id = rm.user_id
		LEFT JOIN hub_roles hr ON hr.id = hm.role_id AND hr.hub_id = r.hub_id
		LEFT JOIN room_roles rr ON r.hub_id IS NULL AND rr.id = rm.role_id AND rr.room_id = r.id
		WHERE r.id = ? AND `+roomAvailable, userID, roomID).Scan(&ownerID, &perms)
	if err != nil {
		return 0, err
	}
	if ownerID == userID || perms&256 != 0 {
		return 511, nil
	}
	return perms, nil
}

func (s *Store) IsHubBanned(hubID, userID int64) (bool, error) {
	var count int64
	err := s.db.QueryRow(`SELECT COUNT(*) FROM hub_bans WHERE hub_id = ? AND user_id = ?`, hubID, userID).Scan(&count)
	return count > 0, err
}
