package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

type HubPack struct {
	ID     int64    `json:"id"`
	Kind   string   `json:"kind"`
	Name   string   `json:"name"`
	Count  int      `json:"count"`
	Labels []string `json:"labels,omitempty"`
}

const HubAdmin = 256
const ManagePacks = 512
const packAdmin = HubAdmin | ManagePacks

const packWriter = `SELECT 1 FROM hubs h
 JOIN hub_members m ON m.hub_id=h.id
 LEFT JOIN hub_roles r ON r.hub_id=h.id AND r.id=m.role_id
 WHERE h.id=? AND m.user_id=? AND h.moderation_blocked_at=0
 AND (m.user_id=h.owner_id OR (r.perms >= 0 AND r.perms & 768 = 768))`

func (s *Store) CanManagePacks(hub, user int64) (bool, error) {
	var ok bool
	err := s.db.QueryRow("SELECT EXISTS("+packWriter+")", hub, user).Scan(&ok)
	return ok, err
}

func (s *Store) IsHubAdminRole(hub, user int64) bool {
	var admin bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM hub_members m JOIN hub_roles r ON r.hub_id=m.hub_id AND r.id=m.role_id WHERE m.hub_id=? AND m.user_id=? AND r.perms & 256 <> 0)`, hub, user).Scan(&admin)
	return err != nil || admin
}

func (s *Store) OwnsHub(hub, user int64) bool {
	var owner int64
	return s.db.QueryRow("SELECT owner_id FROM hubs WHERE id=? AND moderation_blocked_at=0", hub).Scan(&owner) == nil && owner == user
}

// Keep the membership check inside the statement that publishes or removes the pack.
func (s *Store) PublishPack(hub, user int64, pack HubPack, data []byte) error {
	labels, err := json.Marshal(pack.Labels)
	if err != nil {
		return err
	}
	res, err := s.db.Exec(`INSERT INTO hub_packs(hub_id,kind,name,count,data,labels)
 SELECT ?,?,?,?,?,? WHERE EXISTS(`+packWriter+`)
 AND (SELECT COUNT(*) FROM hub_packs WHERE hub_id=?) < 24
 AND (SELECT COALESCE(SUM(length(data)),0) FROM hub_packs WHERE hub_id=?) + ? <= 134217728
 ON CONFLICT DO NOTHING`, hub, pack.Kind, pack.Name, pack.Count, data, string(labels), hub, user, hub, hub, len(data))
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}
func (s *Store) RemovePack(hub, user, id int64) error {
	res, err := s.db.Exec("DELETE FROM hub_packs WHERE id=? AND hub_id=? AND EXISTS("+packWriter+")", id, hub, hub, user)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}
func (s *Store) ReadPack(hub, user, id int64) ([]byte, error) {
	var data []byte
	err := s.db.QueryRow(`SELECT p.data FROM hub_packs p JOIN hub_members m ON m.hub_id=p.hub_id
 JOIN hubs h ON h.id=p.hub_id WHERE p.id=? AND p.hub_id=? AND m.user_id=? AND h.moderation_blocked_at=0`, id, hub, user).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return data, err
}
func (s *Store) hubPacks(hub int64) ([]HubPack, error) {
	rows, err := s.db.Query("SELECT id,kind,name,count,labels FROM hub_packs WHERE hub_id=? ORDER BY id", hub)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []HubPack{}
	for rows.Next() {
		var p HubPack
		var labels string
		if err := rows.Scan(&p.ID, &p.Kind, &p.Name, &p.Count, &labels); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(labels), &p.Labels); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, rows.Err()
}

func (s *Store) ValidHubReaction(room, user int64, token string) bool {
	parts := strings.Split(token, ":")
	if len(parts) < 2 || len(parts) > 3 {
		return false
	}
	id, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || id < 1 || strconv.FormatInt(id, 10) != parts[1] {
		return false
	}
	const member = ` FROM rooms r JOIN hub_members m ON m.hub_id=r.hub_id JOIN hubs h ON h.id=m.hub_id
 WHERE r.id=? AND m.user_id=? AND h.moderation_blocked_at=0 AND `
	var ok bool
	if len(parts) == 2 && parts[0] == "e" {
		err = s.db.QueryRow("SELECT EXISTS(SELECT 1"+member+"EXISTS(SELECT 1 FROM hub_emojis e WHERE e.hub_id=r.hub_id AND e.id=?))", room, user, id).Scan(&ok)
	} else if len(parts) == 3 && parts[0] == "p" {
		i, e := strconv.Atoi(parts[2])
		if e != nil || i < 0 || strconv.Itoa(i) != parts[2] {
			return false
		}
		err = s.db.QueryRow("SELECT EXISTS(SELECT 1"+member+"EXISTS(SELECT 1 FROM hub_packs p WHERE p.hub_id=r.hub_id AND p.kind='emoji' AND p.id=? AND p.count>?))", room, user, id, i).Scan(&ok)
	}
	return err == nil && ok
}
