package store

import (
	"database/sql"
	"encoding/json"
)

const (
	CreatePlaylists = 1024
	UploadTracks    = 2048
	MusicRights     = CreatePlaylists | UploadTracks
	MaxTrackBytes   = 25 << 20
)

type Playlist struct {
	ID       int64          `json:"id"`
	Name     string         `json:"name"`
	Mine     bool           `json:"mine"`
	Tracks   []Track        `json:"tracks"`
	Links    []PlaylistLink `json:"links"`
	Revision int64          `json:"linksRevision"`
}
type PlaylistLink struct {
	Resource string `json:"resource"`
	Label    string `json:"label"`
}
type Track struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	Mine bool   `json:"mine"`
}

const musicAccess = `SELECT 1 FROM hubs h JOIN hub_members m ON m.hub_id=h.id
 JOIN hub_sovon so ON so.hub_id=h.id AND so.music=1
 LEFT JOIN hub_roles r ON r.hub_id=h.id AND r.id=m.role_id
 WHERE h.id=?1 AND m.user_id=?2 AND h.moderation_blocked_at=0 AND
 (h.owner_id=m.user_id OR ?3=0 OR
  ((?3 & 1024 = 0 OR (r.perms >= 0 AND r.perms & 256 <> 0)) AND
   (m.music_perms | CASE WHEN r.perms>0 THEN r.perms ELSE 0 END) & (?3 & ~1024) = (?3 & ~1024)))`

func (s *Store) MusicAllowed(hub, user, bit int64) bool {
	var ok bool
	return s.db.QueryRow("SELECT EXISTS("+musicAccess+")", hub, user, bit).Scan(&ok) == nil && ok
}
func musicChanged(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrNotFound
	}
	return nil
}
func (s *Store) SetMusicPermissions(hub, owner, user, bits int64) error {
	if bits & ^int64(MusicRights) != 0 || user == owner {
		return ErrNotFound
	}
	return musicChanged(s.db.Exec(`UPDATE hub_members SET music_perms=? WHERE hub_id=? AND user_id=?
 AND EXISTS(SELECT 1 FROM hubs WHERE id=? AND owner_id=? AND moderation_blocked_at=0)`, bits, hub, user, hub, owner))
}
func (s *Store) MusicLists(hub, user int64) ([]Playlist, error) {
	rows, err := s.db.Query(`SELECT p.id,p.name,p.owner_id=?2,COALESCE(t.id,0),COALESCE(t.name,''),COALESCE(t.author_id=?2,0),p.links,p.links_revision
 FROM hub_playlists p LEFT JOIN hub_tracks t ON t.list_id=p.id
 WHERE p.hub_id=?1 AND EXISTS(`+musicAccess+`) ORDER BY p.id,t.id`, hub, user, 0)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	lists := []Playlist{}
	for rows.Next() {
		var p Playlist
		var t Track
		var raw string
		if err := rows.Scan(&p.ID, &p.Name, &p.Mine, &t.ID, &t.Name, &t.Mine, &raw, &p.Revision); err != nil {
			return nil, err
		}
		if len(lists) == 0 || lists[len(lists)-1].ID != p.ID {
			if err := json.Unmarshal([]byte(raw), &p.Links); err != nil {
				return nil, err
			}
			p.Tracks = []Track{}
			lists = append(lists, p)
		}
		last := &lists[len(lists)-1]
		if t.ID != 0 {
			last.Tracks = append(last.Tracks, t)
		}
	}
	return lists, rows.Err()
}

// Contributors may append only. The list and hub owners can also reorder,
// rename and remove links. A stale editor must not overwrite newer changes.
func (s *Store) SavePlaylistLinks(hub, user, list, revision int64, links []PlaylistLink) error {
	if links == nil || revision < 0 {
		return ErrNotFound
	}
	var raw string
	var owner bool
	err := s.db.QueryRow(`SELECT p.links,p.owner_id=?2 OR h.owner_id=?2 FROM hub_playlists p JOIN hubs h ON h.id=p.hub_id
      WHERE p.hub_id=?1 AND p.id=?4 AND p.links_revision=?5 AND EXISTS(`+musicAccess+`)`, hub, user, 0, list, revision).Scan(&raw, &owner)
	if err != nil {
		return err
	}
	var before []PlaylistLink
	if err = json.Unmarshal([]byte(raw), &before); err != nil {
		return err
	}
	bit := int64(UploadTracks)
	if owner {
		counts := make(map[string]int)
		for _, link := range before {
			counts[link.Resource]++
		}
		bit = 0
		for _, link := range links {
			counts[link.Resource]--
			if counts[link.Resource] < 0 {
				bit = UploadTracks
				break
			}
		}
	}
	if !owner {
		if len(links) <= len(before) {
			return ErrNotFound
		}
		for i, link := range before {
			if links[i] != link {
				return ErrNotFound
			}
		}
	}
	data, err := json.Marshal(links)
	if err != nil {
		return err
	}
	return musicChanged(s.db.Exec(`UPDATE hub_playlists SET links=?6,links_revision=links_revision+1
      WHERE hub_id=?1 AND id=?4 AND links_revision=?5 AND EXISTS(`+musicAccess+`)
        AND (?7=0 OR owner_id=?2 OR EXISTS(SELECT 1 FROM hubs WHERE id=?1 AND owner_id=?2))`, hub, user, bit, list, revision, string(data), owner))
}
func (s *Store) CreatePlaylist(hub, user int64, name string) error {
	return s.CreatePlaylistWithLinks(hub, user, name, []PlaylistLink{})
}
func (s *Store) CreatePlaylistWithLinks(hub, user int64, name string, links []PlaylistLink) error {
	if links == nil {
		return ErrNotFound
	}
	data, err := json.Marshal(links)
	if err != nil {
		return err
	}
	// Import is a single creation. UploadTracks controls additions to
	// existing playlists, not the initial links of an admin's new list.
	return musicChanged(s.db.Exec(`INSERT INTO hub_playlists(hub_id,owner_id,name,links)
 SELECT ?1,?2,?4,?5 WHERE EXISTS(`+musicAccess+`) AND (SELECT COUNT(*) FROM hub_playlists WHERE hub_id=?1)<10`, hub, user, CreatePlaylists, name, string(data)))
}
func (s *Store) UploadTrack(hub, user, list int64, name, mime string, data []byte) error {
	if len(data) == 0 || len(data) > MaxTrackBytes {
		return ErrNotFound
	}
	return musicChanged(s.db.Exec(`INSERT INTO hub_tracks(list_id,author_id,name,mime,audio)
 SELECT ?4,?2,?5,?6,?7 WHERE EXISTS(`+musicAccess+`)
 AND EXISTS(SELECT 1 FROM hub_playlists WHERE id=?4 AND hub_id=?1)
 AND (SELECT COUNT(*) FROM hub_tracks WHERE list_id=?4)<20
 AND (SELECT COALESCE(SUM(length(audio)),0) FROM hub_tracks WHERE list_id=?4)+length(?7)<=67108864
 AND (SELECT COALESCE(SUM(length(audio)),0) FROM hub_tracks WHERE list_id IN (SELECT id FROM hub_playlists WHERE hub_id=?1))+length(?7)<=134217728`, hub, user, UploadTracks, list, name, mime, data))
}
func (s *Store) ReadMusic(hub, user, list, track int64) (string, []byte, error) {
	var mime string
	var data []byte
	err := s.db.QueryRow(`SELECT mime,audio FROM hub_tracks t JOIN hub_playlists p ON t.list_id=p.id
 WHERE p.hub_id=?1 AND p.id=?4 AND t.id=?5 AND EXISTS(`+musicAccess+`)`, hub, user, 0, list, track).Scan(&mime, &data)
	return mime, data, err
}
func (s *Store) DeleteMusic(hub, user, list, track int64) error {
	const editable = `SELECT id FROM hub_playlists WHERE hub_id=?1 AND id=?4 AND EXISTS(` + musicAccess + `)
 AND (owner_id=?2 OR EXISTS(SELECT 1 FROM hubs WHERE id=?1 AND owner_id=?2))`
	if track == 0 {
		return musicChanged(s.db.Exec("DELETE FROM hub_playlists WHERE id IN ("+editable+")", hub, user, 0, list))
	}
	return musicChanged(s.db.Exec(`DELETE FROM hub_tracks WHERE id=?5 AND list_id=?4 AND
 (list_id IN (`+editable+`) OR (author_id=?2 AND EXISTS(SELECT 1 FROM hub_playlists WHERE id=?4 AND hub_id=?1) AND EXISTS(`+musicAccess+`)))`, hub, user, 0, list, track))
}
