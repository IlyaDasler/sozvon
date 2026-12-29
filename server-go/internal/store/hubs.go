package store

import (
	"database/sql"
	"errors"
	"strings"
	"time"
)

type RoleRow struct {
	ID        int64
	Name      string
	Color     string
	Perms     int64
	CreatedAt int64
}

type HubMember struct {
	MusicPerms int64
	User       *User
	Manager    bool
	RoleID     *int64
	Nickname   *string
	JoinedAt   int64
}

type GroupRow struct {
	ID   int64
	Name string
}

type EmojiRow struct {
	ID        int64
	Name      string
	File      string
	CreatedBy int64
}

type HubRow struct {
	ID               int64
	Name             string
	OwnerID          int64
	IconColor        string
	Icon             string
	Cover            string
	CreatedAt        int64
	Privacy          string
	DefaultPerms     int64
	ReactionsVisible bool
	Roles            []RoleRow
	Members          []HubMember
	Groups           []GroupRow
	Emojis           []EmojiRow
	Packs            []HubPack
	Sovon            *AssistantRole
	Invited          []*User
	Bans             []*User
}

type RoomMember struct {
	User         *User
	RoleID       *int64
	Nickname     *string
	TimeoutUntil *int64
}

type RoomRow struct {
	ID           int64
	Name         string
	Kind         string
	HubID        *int64
	GroupID      *int64
	Private      bool
	Privacy      string
	Position     int64
	OwnerID      int64
	CreatedAt    int64
	DefaultPerms int64
	Background   string
	Roles        []RoleRow
	Members      []RoomMember
	Bans         []*User
}

const adminRoleName = "Администратор"
const adminRoleColor = "#e5484d"
const adminRolePerms = packAdmin

func (s *Store) CreateHub(ownerID int64, name, iconColor string) (*HubRow, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	result, err := tx.Exec(
		`INSERT INTO hubs (name, owner_id, icon_color, created_at, default_perms) VALUES (?, ?, ?, ?, 511)`,
		name, ownerID, iconColor, now,
	)
	if err != nil {
		return nil, err
	}
	hubID, err := result.LastInsertId()
	if err != nil {
		return nil, err
	}
	// Как в Node: у нового канала сразу есть роль администратора
	if _, err := tx.Exec(
		`INSERT INTO hub_roles (hub_id, name, color, perms, created_at) VALUES (?, ?, ?, ?, ?)`,
		hubID, adminRoleName, adminRoleColor, adminRolePerms, now,
	); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(
		`INSERT INTO hub_members (hub_id, user_id, manager, created_at) VALUES (?, ?, 0, ?)`,
		hubID, ownerID, now,
	); err != nil {
		return nil, err
	}
	// Как в Node: при создании канала сразу появляются голосовая и общий чат
	if _, err := createRoomTx(tx, hubID, ownerID, "Голосовая", "voice", false, true); err != nil {
		return nil, err
	}
	if _, err := createRoomTx(tx, hubID, ownerID, "Общий чат", "text", false, true); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.HubByID(hubID)
}

func (s *Store) CreateRoom(hubID, ownerID int64, name, kind string, private bool) (*RoomRow, error) {
	return s.CreateRoomWithMembers(hubID, ownerID, name, kind, private, !private, nil, nil)
}

// CreateRoomWithMembers persists the room, optional group, and invited members
// together so callers never report success for a partially-created room.
func (s *Store) CreateRoomWithMembers(hubID, ownerID int64, name, kind string, private, everyone bool, groupID *int64, memberIDs []int64) (*RoomRow, error) {
	return s.createRoomWithAccess(hubID, ownerID, name, kind, private, everyone, groupID, memberIDs, nil, false)
}

func (s *Store) CreateChannelRoom(hubID, ownerID int64, name, kind string, private bool, groupID *int64, memberIDs, roleIDs []int64) (*RoomRow, error) {
	return s.createRoomWithAccess(hubID, ownerID, name, kind, private, !private, groupID, memberIDs, roleIDs, true)
}

func (s *Store) createRoomWithAccess(hubID, ownerID int64, name, kind string, private, everyone bool, groupID *int64, memberIDs, roleIDs []int64, checkHub bool) (*RoomRow, error) {
	if !private && len(roleIDs) > 0 {
		return nil, ErrNotFound
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	id, err := createRoomTx(tx, hubID, ownerID, name, kind, private, everyone)
	if err != nil {
		return nil, err
	}
	if groupID != nil {
		result, err := tx.Exec(`UPDATE rooms SET group_id = ? WHERE id = ? AND hub_id = ? AND EXISTS (SELECT 1 FROM room_groups WHERE id = ? AND hub_id = ?)`, *groupID, id, hubID, *groupID, hubID)
		if err != nil {
			return nil, err
		}
		if affected, err := result.RowsAffected(); err != nil || affected != 1 {
			if err != nil {
				return nil, err
			}
			return nil, errors.New("room group does not belong to channel")
		}
	}
	seen := map[int64]struct{}{ownerID: {}}
	for _, memberID := range memberIDs {
		if _, exists := seen[memberID]; exists {
			continue
		}
		seen[memberID] = struct{}{}
		if checkHub {
			var count int
			if err := tx.QueryRow("SELECT COUNT(*) FROM hub_members WHERE hub_id=? AND user_id=?", hubID, memberID).Scan(&count); err != nil {
				return nil, err
			}
			if count == 0 {
				return nil, ErrNotFound
			}
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) VALUES (?, ?, ?)`, id, memberID, time.Now().UnixMilli()); err != nil {
			return nil, err
		}
	}
	if len(roleIDs) > 0 {
		roles := map[int64]bool{}
		for _, roleID := range roleIDs {
			if roles[roleID] {
				continue
			}
			roles[roleID] = true
			result, err := tx.Exec("INSERT INTO room_access_roles(room_id,role_id) SELECT ?,id FROM hub_roles WHERE id=? AND hub_id=?", id, roleID, hubID)
			if err != nil {
				return nil, err
			}
			if n, err := result.RowsAffected(); err != nil {
				return nil, err
			} else if n != 1 {
				return nil, ErrNotFound
			}
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO room_members(room_id,user_id,created_at,via_role)
 SELECT ?,hm.user_id,?,1 FROM hub_members hm JOIN room_access_roles ar ON ar.role_id=hm.role_id AND ar.room_id=? WHERE hm.hub_id=?`, id, time.Now().UnixMilli(), id, hubID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.RoomByID(id)
}

// CreateLegacyRoom — комната старых версий: только создатель и позванные, без всех участников канала.
func (s *Store) CreateLegacyRoom(hubID, ownerID int64, name, kind string, private bool) (*RoomRow, error) {
	return s.CreateRoomWithMembers(hubID, ownerID, name, kind, private, false, nil, nil)
}

func createRoomTx(tx *sql.Tx, hubID, ownerID int64, name, kind string, private bool, everyone bool) (int64, error) {
	now := time.Now().UnixMilli()
	var position int64
	if err := tx.QueryRow(`SELECT COALESCE(MAX(position), 0) + 1 FROM rooms WHERE hub_id = ?`, hubID).Scan(&position); err != nil {
		return 0, err
	}
	forum := kind == "forum"
	if forum {
		kind = "text"
	}
	privateValue := 0
	if private {
		privateValue = 1
	}
	// Права по умолчанию: как в Node — у комнаты права канала (иначе писать некому)
	perms := int64(511)
	if err := tx.QueryRow(`SELECT default_perms FROM hubs WHERE id = ?`, hubID).Scan(&perms); err != nil {
		perms = 31
	}
	result, err := tx.Exec(
		`INSERT INTO rooms (name, kind, owner_id, created_at, hub_id, position, private, default_perms, privacy, forum) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		name, kind, ownerID, now, hubID, position, privateValue, perms, "public", forum,
	)
	if err != nil {
		return 0, err
	}
	roomID, err := result.LastInsertId()
	if err != nil {
		return 0, err
	}
	roleResult, err := tx.Exec(
		`INSERT INTO room_roles (room_id, name, color, perms, created_at) VALUES (?, ?, ?, ?, ?)`,
		roomID, adminRoleName, adminRoleColor, HubAdmin, now,
	)
	if err != nil {
		return 0, err
	}
	roleID, _ := roleResult.LastInsertId()
	if _, err := tx.Exec(
		`INSERT INTO room_members (room_id, user_id, role_id, created_at) VALUES (?, ?, ?, ?)`,
		roomID, ownerID, roleID, now,
	); err != nil {
		return 0, err
	}
	// Все участники канала сразу в комнате, но только если комната не приватная
	if everyone && !private {
		if _, err := tx.Exec(
			`INSERT OR IGNORE INTO room_members (room_id, user_id, created_at) SELECT ?, user_id, ? FROM hub_members WHERE hub_id = ?`,
			roomID, now, hubID,
		); err != nil {
			return 0, err
		}
	}
	return roomID, nil
}

func (s *Store) HubByID(id int64) (*HubRow, error) {
	var hub HubRow
	var icon sql.NullString
	err := s.db.QueryRow(
		`SELECT id, name, owner_id, icon_color, icon, created_at, default_perms, reactions_visible, privacy, COALESCE(cover,'') FROM hubs WHERE id = ? AND moderation_blocked_at = 0`, id,
	).Scan(&hub.ID, &hub.Name, &hub.OwnerID, &hub.IconColor, &icon, &hub.CreatedAt, &hub.DefaultPerms, &hub.ReactionsVisible, &hub.Privacy, &hub.Cover)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	hub.Icon = icon.String
	if err := s.fillHub(&hub); err != nil {
		return nil, err
	}
	return &hub, nil
}

func (s *Store) HubIDsOf(userID int64) ([]int64, error) {
	rows, err := s.db.Query(`
		SELECT h.id FROM hubs h JOIN hub_members m ON m.hub_id = h.id
		WHERE m.user_id = ? AND h.moderation_blocked_at = 0 ORDER BY h.created_at, h.id`, userID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	return ids, nil
}

func (s *Store) HubsOf(userID int64) ([]*HubRow, error) {
	ids, err := s.HubIDsOf(userID)
	if err != nil {
		return nil, err
	}
	list := make([]*HubRow, 0, len(ids))
	for _, id := range ids {
		hub, err := s.HubByID(id)
		if err != nil {
			return nil, err
		}
		list = append(list, hub)
	}
	return list, nil
}

func (s *Store) hubRoles(id int64) ([]RoleRow, error) {
	rows, err := s.db.Query(`SELECT id, name, color, perms, created_at FROM hub_roles WHERE hub_id = ? ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var roles []RoleRow
	for rows.Next() {
		var role RoleRow
		if err := rows.Scan(&role.ID, &role.Name, &role.Color, &role.Perms, &role.CreatedAt); err != nil {
			return nil, err
		}
		roles = append(roles, role)
	}
	return roles, rows.Err()
}

func (s *Store) HubRoomPolicy(id int64) ([]RoleRow, []*User, error) {
	roles, err := s.hubRoles(id)
	if err != nil {
		return nil, nil, err
	}
	bans, err := s.hubUsers(`SELECT `+publicProfileColumns+` FROM hub_bans b JOIN users u ON u.id = b.user_id WHERE b.hub_id = ?`, id)
	return roles, bans, err
}

func (s *Store) fillHub(hub *HubRow) error {
	var err error
	hub.Roles, hub.Bans, err = s.HubRoomPolicy(hub.ID)
	if err != nil {
		return err
	}

	// участники + ник внутри канала
	rows, err := s.db.Query(`
		SELECT `+publicProfileColumns+`, m.manager, m.role_id, n.name, m.created_at, m.music_perms
		FROM hub_members m
		JOIN users u ON u.id = m.user_id
		LEFT JOIN hub_nicknames n ON n.hub_id = m.hub_id AND n.user_id = m.user_id
		WHERE m.hub_id = ? ORDER BY m.created_at`, hub.ID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var member HubMember
		var manager int
		var roleID sql.NullInt64
		var nickname sql.NullString
		var joined int64
		user, err := scanPublicProfile(rows, &manager, &roleID, &nickname, &joined, &member.MusicPerms)
		if err != nil {
			return errors.Join(err, rows.Close())
		}
		member.User = user
		member.Manager = manager != 0
		if roleID.Valid {
			value := roleID.Int64
			member.RoleID = &value
		}
		if nickname.Valid {
			value := nickname.String
			member.Nickname = &value
		}
		member.JoinedAt = joined
		hub.Members = append(hub.Members, member)
	}
	if err := rows.Err(); err != nil {
		return errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return err
	}

	// группы
	rows, err = s.db.Query(`SELECT id, name FROM room_groups WHERE hub_id = ? ORDER BY id`, hub.ID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var group GroupRow
		if err := rows.Scan(&group.ID, &group.Name); err != nil {
			return errors.Join(err, rows.Close())
		}
		hub.Groups = append(hub.Groups, group)
	}
	if err := rows.Err(); err != nil {
		return errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return err
	}

	// эмодзи
	rows, err = s.db.Query(`SELECT id, name, file, created_by FROM hub_emojis WHERE hub_id = ? ORDER BY id`, hub.ID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var emoji EmojiRow
		if err := rows.Scan(&emoji.ID, &emoji.Name, &emoji.File, &emoji.CreatedBy); err != nil {
			return errors.Join(err, rows.Close())
		}
		hub.Emojis = append(hub.Emojis, emoji)
	}
	if err := rows.Err(); err != nil {
		return errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return err
	}

	hub.Sovon, err = s.Assistant(hub.ID)
	if err != nil {
		return err
	}
	hub.Packs, err = s.hubPacks(hub.ID)
	if err != nil {
		return err
	}
	hub.Invited, err = s.hubUsers(`SELECT `+publicProfileColumns+` FROM hub_invites i JOIN users u ON u.id = i.user_id WHERE i.hub_id = ?`, hub.ID)
	return err
}

func (s *Store) hubUsers(query string, id int64) ([]*User, error) {
	rows, err := s.db.Query(query, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]*User, 0)
	for rows.Next() {
		user, err := scanPublicProfile(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, user)
	}
	return list, rows.Err()
}

func (s *Store) RoomsOf(userID int64) ([]*RoomRow, error) {
	rows, err := s.db.Query(`
		SELECT r.id FROM rooms r
		JOIN hub_members m ON m.hub_id = r.hub_id
		WHERE m.user_id = ? AND `+roomAvailable+`
		  AND (r.private = 0 OR EXISTS (
			SELECT 1 FROM room_members rm WHERE rm.room_id = r.id AND rm.user_id = m.user_id
		  ))
		ORDER BY r.position, r.id`, userID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	list := make([]*RoomRow, 0, len(ids))
	for _, id := range ids {
		room, err := s.RoomByID(id)
		if err != nil {
			return nil, err
		}
		list = append(list, room)
	}
	return list, nil
}

func (s *Store) RoomByID(id int64) (*RoomRow, error) {
	var room RoomRow
	var hubID, groupID sql.NullInt64
	var background sql.NullString
	err := s.db.QueryRow(`
		SELECT id, name, CASE WHEN forum = 1 THEN 'forum' ELSE kind END, hub_id, group_id, private, COALESCE(position, 0), owner_id, created_at, default_perms, background, privacy
		FROM rooms r WHERE id = ? AND `+roomAvailable, id,
	).Scan(&room.ID, &room.Name, &room.Kind, &hubID, &groupID, &room.Private, &room.Position, &room.OwnerID, &room.CreatedAt, &room.DefaultPerms, &background, &room.Privacy)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if hubID.Valid {
		value := hubID.Int64
		room.HubID = &value
	}
	if groupID.Valid {
		value := groupID.Int64
		room.GroupID = &value
	}
	room.Background = background.String

	rows, err := s.db.Query(`SELECT id, name, color, perms, created_at FROM room_roles WHERE room_id = ? ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var role RoleRow
		if err := rows.Scan(&role.ID, &role.Name, &role.Color, &role.Perms, &role.CreatedAt); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		room.Roles = append(room.Roles, role)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	// Участники комнаты — только room_members; при вступлении в канал туда добавляются все
	rows, err = s.db.Query(`
		SELECT `+publicProfileColumns+`, COALESCE(hm.role_id, rm.role_id), rm.timeout_until, n.name
		FROM room_members rm
		JOIN users u ON u.id = rm.user_id
		LEFT JOIN rooms r ON r.id = rm.room_id
		LEFT JOIN hub_members hm ON hm.hub_id = r.hub_id AND hm.user_id = rm.user_id
		LEFT JOIN hub_nicknames n ON n.hub_id = r.hub_id AND n.user_id = rm.user_id
		WHERE rm.room_id = ? ORDER BY rm.created_at`, id)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var member RoomMember
		var roleID, timeout sql.NullInt64
		var nickname sql.NullString
		user, err := scanPublicProfile(rows, &roleID, &timeout, &nickname)
		if err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		member.User = user
		if roleID.Valid {
			value := roleID.Int64
			member.RoleID = &value
		}
		if timeout.Valid {
			value := timeout.Int64
			member.TimeoutUntil = &value
		}
		if nickname.Valid {
			value := nickname.String
			member.Nickname = &value
		}
		room.Members = append(room.Members, member)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	room.Bans, err = s.hubUsers(`SELECT `+publicProfileColumns+` FROM room_bans b JOIN users u ON u.id = b.user_id WHERE b.room_id = ?`, id)
	if err != nil {
		return nil, err
	}
	return &room, nil
}

func (s *Store) UpdateRoomName(id int64, name string) error {
	_, err := s.db.Exec(`UPDATE rooms SET name = ? WHERE id = ?`, name, id)
	return err
}

func (s *Store) IsHubMember(hubID, userID int64) (bool, error) {
	var exists int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM hub_members m JOIN hubs h ON h.id = m.hub_id
		WHERE m.hub_id = ? AND m.user_id = ? AND h.moderation_blocked_at = 0`, hubID, userID).Scan(&exists)
	return exists > 0, err
}

type HubInvite struct {
	HubID       int64
	HubName     string
	IconColor   string
	MemberCount int64
	From        *User
	CreatedAt   int64
}

func (s *Store) RenameHub(id int64, name string) error {
	_, err := s.db.Exec(`UPDATE hubs SET name = ? WHERE id = ?`, name, id)
	return err
}

// UpdateHubSettings applies one API patch in a single SQL statement so a failed
// write cannot leave a channel with only some of the requested settings changed.
func (s *Store) UpdateHubSettings(id int64, name, iconColor, privacy *string, reactionsVisible *bool) error {
	sets := make([]string, 0, 4)
	args := make([]any, 0, 5)
	if name != nil {
		sets = append(sets, "name = ?")
		args = append(args, *name)
	}
	if iconColor != nil {
		sets = append(sets, "icon_color = ?")
		args = append(args, *iconColor)
	}
	if privacy != nil {
		sets = append(sets, "privacy = ?")
		args = append(args, *privacy)
	}
	if reactionsVisible != nil {
		sets = append(sets, "reactions_visible = ?")
		value := 0
		if *reactionsVisible {
			value = 1
		}
		args = append(args, value)
	}
	if len(sets) == 0 {
		return nil
	}
	args = append(args, id)
	result, err := s.db.Exec(`UPDATE hubs SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
	if err != nil {
		return err
	}
	if affected, err := result.RowsAffected(); err != nil {
		return err
	} else if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) HubInvitesOf(userID int64) ([]HubInvite, error) {
	rows, err := s.db.Query(`
		SELECT `+publicProfileColumns+`, i.hub_id, h.name, h.icon_color, i.created_at,
		       (SELECT COUNT(*) FROM hub_members m WHERE m.hub_id = i.hub_id)
		FROM hub_invites i JOIN hubs h ON h.id = i.hub_id JOIN users u ON u.id=i.by_id
		WHERE i.user_id = ? AND h.moderation_blocked_at = 0 ORDER BY i.created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []HubInvite
	for rows.Next() {
		var invite HubInvite
		invite.From, err = scanPublicProfile(rows, &invite.HubID, &invite.HubName, &invite.IconColor, &invite.CreatedAt, &invite.MemberCount)
		if err != nil {
			return nil, err
		}
		list = append(list, invite)
	}
	return list, rows.Err()
}

// RoomMemberIDs — кто получает события комнаты.
func (s *Store) RoomMemberIDs(roomID int64) ([]int64, error) {
	rows, err := s.db.Query(`SELECT m.user_id FROM room_members m JOIN rooms r ON r.id = m.room_id WHERE m.room_id = ? AND `+roomAvailable, roomID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	return ids, nil
}

// RoomsOfHub — все комнаты канала (для рассылки room:updated при вступлении).
func (s *Store) RoomsOfHub(hubID int64) ([]*RoomRow, error) {
	rows, err := s.db.Query(`SELECT id FROM rooms r WHERE hub_id = ? AND `+roomAvailable+` ORDER BY position, id`, hubID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	list := make([]*RoomRow, 0, len(ids))
	for _, id := range ids {
		room, err := s.RoomByID(id)
		if err != nil {
			return nil, err
		}
		list = append(list, room)
	}
	return list, nil
}

// DeleteHub — канал со всем содержимым (создатель удаляет насовсем).
func (s *Store) DeleteHub(hubID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	roomIDs, err := hubRoomIDs(tx, hubID)
	if err != nil {
		return err
	}
	for _, roomID := range roomIDs {
		if err := deleteRoomMessagesAndReferencesTx(tx, roomID); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`DELETE FROM room_members WHERE room_id IN (SELECT id FROM rooms WHERE hub_id = ?)`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM room_roles WHERE room_id IN (SELECT id FROM rooms WHERE hub_id = ?)`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM room_bans WHERE room_id IN (SELECT id FROM rooms WHERE hub_id = ?)`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM rooms WHERE hub_id = ?`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_members WHERE hub_id = ?`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_invites WHERE hub_id = ?`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_bans WHERE hub_id = ?`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_roles WHERE hub_id = ?`, hubID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM hub_nicknames WHERE hub_id = ?`, hubID); err != nil {
		return err
	}
	result, err := tx.Exec(`DELETE FROM hubs WHERE id = ?`, hubID)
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

func hubRoomIDs(tx *sql.Tx, hubID int64) ([]int64, error) {
	rows, err := tx.Query(`SELECT id FROM rooms WHERE hub_id = ?`, hubID)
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

// Message reactions and pins intentionally have no message foreign key, so room
// deletion must remove them explicitly before SQLite cascades the messages.
func deleteRoomMessagesAndReferencesTx(tx *sql.Tx, roomID int64) error {
	if _, err := tx.Exec(`DELETE FROM message_reactions WHERE kind = 'room' AND message_id IN (SELECT id FROM room_messages WHERE room_id = ?)`, roomID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM message_pins WHERE kind = 'room' AND (chat_id = ? OR message_id IN (SELECT id FROM room_messages WHERE room_id = ?))`, roomID, roomID); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM room_messages WHERE room_id = ?`, roomID)
	return err
}

func (s *Store) UpdateRoomDefaultPerms(roomID, perms int64) error {
	_, err := s.db.Exec(`UPDATE rooms SET default_perms = ? WHERE id = ?`, perms, roomID)
	return err
}

// RoleGrants returns the affected room and user pairs for live revocation.
func (s *Store) RoleGrants(hubID, userID, roleID int64) ([][2]int64, error) {
	rows, err := s.db.Query(`SELECT rm.room_id,rm.user_id FROM room_members rm JOIN rooms r ON r.id=rm.room_id
 JOIN hub_members hm ON hm.hub_id=r.hub_id AND hm.user_id=rm.user_id
 WHERE r.hub_id=? AND rm.via_role=1 AND (?=0 OR rm.user_id=?) AND (?=0 OR hm.role_id=?)`, hubID, userID, userID, roleID, roleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var grants [][2]int64
	for rows.Next() {
		var pair [2]int64
		if err := rows.Scan(&pair[0], &pair[1]); err != nil {
			return nil, err
		}
		grants = append(grants, pair)
	}
	return grants, rows.Err()
}

func (s *Store) AddRoomMember(roomID, userID int64) error {
	_, err := s.db.Exec(`INSERT INTO room_members (room_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT(room_id, user_id) DO UPDATE SET via_role=0`, roomID, userID, time.Now().UnixMilli())
	return err
}
func (s *Store) RoomRoleByID(roomID, roleID int64) (*RoleRow, error) {
	var role RoleRow
	err := s.db.QueryRow(`SELECT id, name, color, perms, created_at FROM room_roles WHERE id = ? AND room_id = ?`, roleID, roomID).
		Scan(&role.ID, &role.Name, &role.Color, &role.Perms, &role.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &role, nil
}

func (s *Store) SetHubReactionsVisible(hubID int64, visible bool) error {
	value := 0
	if visible {
		value = 1
	}
	_, err := s.db.Exec(`UPDATE hubs SET reactions_visible = ? WHERE id = ?`, value, hubID)
	return err
}

func (s *Store) SetHubIconColor(hubID int64, color string) error {
	_, err := s.db.Exec(`UPDATE hubs SET icon_color = ? WHERE id = ?`, color, hubID)
	return err
}

func (s *Store) SetHubIcon(hubID int64, icon string) error {
	_, err := s.db.Exec(`UPDATE hubs SET icon = ? WHERE id = ?`, nullIfEmpty(icon), hubID)
	return err
}

func (s *Store) SetHubCover(hubID int64, cover string) error {
	_, err := s.db.Exec(`UPDATE hubs SET cover = ? WHERE id = ?`, nullIfEmpty(cover), hubID)
	return err
}
