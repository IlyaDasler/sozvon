package store

import "database/sql"

const (
	CreatePlaylists = 1024
	UploadTracks    = 2048
	MusicRights     = CreatePlaylists | UploadTracks
	MaxTrackBytes   = 25 << 20
)

type Playlist struct {
	ID     int64   `json:"id"`
	Name   string  `json:"name"`
	Mine   bool    `json:"mine"`
	Tracks []Track `json:"tracks"`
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
 (h.owner_id=m.user_id OR ?3=0 OR (m.music_perms | CASE WHEN r.perms>0 THEN r.perms ELSE 0 END) & ?3 = ?3)`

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
	rows, err := s.db.Query(`SELECT p.id,p.name,p.owner_id=?2,COALESCE(t.id,0),COALESCE(t.name,''),COALESCE(t.author_id=?2,0)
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
		if err := rows.Scan(&p.ID, &p.Name, &p.Mine, &t.ID, &t.Name, &t.Mine); err != nil {
			return nil, err
		}
		if len(lists) == 0 || lists[len(lists)-1].ID != p.ID {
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
func (s *Store) CreatePlaylist(hub, user int64, name string) error {
	return musicChanged(s.db.Exec(`INSERT INTO hub_playlists(hub_id,owner_id,name)
 SELECT ?1,?2,?4 WHERE EXISTS(`+musicAccess+`) AND (SELECT COUNT(*) FROM hub_playlists WHERE hub_id=?1)<10`, hub, user, CreatePlaylists, name))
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
