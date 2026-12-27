package main

import (
	"regexp"
	"time"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

// Only the current public video is shared. Never accept a URL, playlist or raw player messages.
type onlinePlayback struct {
	Host     int64  `json:"host"`
	Video    string `json:"video"`
	Position int64  `json:"position"`
	Playing  bool   `json:"playing"`
	hub      int64
	updated  time.Time
}

var publicVideo = regexp.MustCompile(`^[a-zA-Z0-9_-]{11}$`)

func (a *server) controlOnline(c *realtime.Conn, u *store.User, m map[string]any) {
	id, ok := number(m["roomId"])
	if !ok || id <= 0 {
		return
	}
	stop, _ := m["stop"].(bool)
	var next *onlinePlayback
	if !stop {
		if !a.userLimit(u.ID, "online-control", 180, time.Minute) {
			return
		}
		hub, ok := number(m["hub"])
		video, _ := m["video"].(string)
		pos, valid := number(m["position"])
		playing, flag := m["playing"].(bool)
		if !ok || !valid || !flag || pos < 0 || pos > 86400000 || !publicVideo.MatchString(video) {
			return
		}
		if !a.canPlayMusic(u.ID, c.SID, hub, id, true) {
			c.Send(map[string]any{"type": "room:online:denied", "roomId": id})
			return
		}
		next = &onlinePlayback{Host: u.ID, Video: video, Position: pos, Playing: playing, hub: hub, updated: time.Now()}
	}
	if !a.voice.setOnline(id, u.ID, c, next) && !stop {
		c.Send(map[string]any{"type": "room:online:denied", "roomId": id})
	}
}

func (v *voiceManager) setOnline(id, user int64, c *realtime.Conn, next *onlinePlayback) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[id]
	if room == nil {
		return false
	}
	p := room.parts[user]
	if p == nil || p.conn != c || c == nil || (next != nil && (p.perms&2 == 0 || next.Host != user)) {
		return false
	}
	if room.online != nil && room.online.Host != user && time.Since(room.online.updated) < 18*time.Second {
		return false
	}
	if next == nil && (room.online == nil || room.online.Host != user) {
		return false
	}
	room.online = next
	room.sendOnlineLocked(id)
	return true
}

func (v *voiceManager) sendOnline(id int64) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if r := v.rooms[id]; r != nil {
		r.sendOnlineLocked(id)
	}
}

func (r *voiceRoom) sendOnlineLocked(id int64) {
	var data *onlinePlayback
	if r.online != nil {
		age := time.Since(r.online.updated)
		if age >= 18*time.Second {
			r.online = nil
		} else {
			snapshot := *r.online
			if snapshot.Playing {
				snapshot.Position += age.Milliseconds()
			}
			data = &snapshot
		}
	}
	for _, p := range r.parts {
		if p.conn != nil {
			p.conn.Send(map[string]any{"type": "room:online", "roomId": id, "playback": data})
		}
	}
}

// Revoke immediately on a channel configuration or membership change, without
// holding the voice lock during database reads.
func (a *server) recheckOnline(hub int64) {
	v := a.voice
	if v == nil {
		return
	}
	v.mu.Lock()
	check := map[int64]*onlinePlayback{}
	for id, r := range v.rooms {
		if r.online != nil && r.online.hub == hub {
			check[id] = r.online
		}
	}
	v.mu.Unlock()
	for id, o := range check {
		part := v.participant(id, o.Host)
		if part != nil && a.canPlayMusic(o.Host, part.sid, hub, id, true) {
			continue
		}
		v.mu.Lock()
		if r := v.rooms[id]; r != nil && r.online == o {
			r.online = nil
			r.sendOnlineLocked(id)
		}
		v.mu.Unlock()
	}
}
