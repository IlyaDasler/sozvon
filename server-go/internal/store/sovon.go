package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

type AssistantRules struct {
	GuestRole  int64  `json:"guestRole"`
	DJRole     int64  `json:"djRole"`
	DJEveryone bool   `json:"djEveryone"`
	Replies    bool   `json:"replies"`
	Cloud      bool   `json:"cloud"`
	AdminOnly  bool   `json:"adminOnly"`
	Playlists  bool   `json:"playlists"`
	Links      bool   `json:"links"`
	Repeats    bool   `json:"repeats"`
	Words      string `json:"words"`
}

func (r AssistantRules) Valid() bool {
	if (r.DJEveryone && r.DJRole != 0) || r.DJRole < 0 || r.GuestRole < 0 || (r.GuestRole != 0 && !r.AdminOnly) || (!r.Replies && (r.Cloud || r.AdminOnly)) || utf8.RuneCountInString(r.Words) > 500 {
		return false
	}
	words := strings.Split(r.Words, ",")
	if len(words) > 30 {
		return false
	}
	for _, w := range words {
		if utf8.RuneCountInString(strings.TrimSpace(w)) > 48 {
			return false
		}
	}
	return true
}

type AssistantRole struct {
	AssistantRules
	Music bool `json:"music"`
}

func (s *Store) Assistant(hub int64) (*AssistantRole, error) {
	var role AssistantRole
	var rules string
	err := s.db.QueryRow("SELECT music,rules FROM hub_sovon WHERE hub_id=?", hub).Scan(&role.Music, &rules)
	if err == nil {
		err = json.Unmarshal([]byte(rules), &role.AssistantRules)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &role, nil
}

func (s *Store) SetAssistant(hub, owner int64, enabled bool, role AssistantRole) error {
	if !role.Valid() {
		return errors.New("invalid assistant rules")
	}
	for _, id := range []int64{role.GuestRole, role.DJRole} {
		if id != 0 {
			if _, err := s.HubRoleByID(hub, id); err != nil {
				return ErrNotFound
			}
		}
	}
	rules, err := json.Marshal(role.AssistantRules)
	if err != nil {
		return err
	}
	const owns = "SELECT id FROM hubs WHERE id=? AND owner_id=? AND moderation_blocked_at=0"
	var result sql.Result

	if enabled {
		result, err = s.db.Exec("INSERT INTO hub_sovon(hub_id,music,rules) SELECT id,?,? FROM hubs WHERE id=? AND owner_id=? AND moderation_blocked_at=0 ON CONFLICT(hub_id) DO UPDATE SET music=excluded.music,rules=excluded.rules", role.Music, string(rules), hub, owner)
	} else {
		result, err = s.db.Exec("DELETE FROM hub_sovon WHERE hub_id IN ("+owns+")", hub, owner)
	}
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}

func (s *Store) CanLeadAssistant(hub, user, delegate int64) bool {
	return s.assistantMember(hub, user, delegate, false)
}

func (s *Store) CanHostMusic(hub, user int64, role AssistantRules) bool {
	return s.assistantMember(hub, user, role.DJRole, role.DJEveryone)
}

func (s *Store) assistantMember(hub, user, delegate int64, everyone bool) bool {
	var ok bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM hubs h JOIN hub_members m ON m.hub_id=h.id
 LEFT JOIN hub_roles r ON r.hub_id=h.id AND r.id=m.role_id WHERE h.id=? AND m.user_id=?
 AND h.moderation_blocked_at=0 AND (? OR h.owner_id=m.user_id OR m.manager=1 OR r.perms & 256 <> 0 OR (r.id=? AND r.id>0)))`, hub, user, everyone, delegate).Scan(&ok)
	return err == nil && ok
}
