package main

import (
	"regexp"
	"strings"
	"time"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

// Catalogue IDs and public film paths are validated here. The server never fetches media.
type onlinePlayback struct {
	Host     int64  `json:"host"`
	Resource string `json:"resource,omitempty"`
	Video    string `json:"video"`
	Track    string `json:"track,omitempty"`
	Before   string `json:"before,omitempty"`
	After    string `json:"after,omitempty"`
	Position int64  `json:"position"`
	Playing  bool   `json:"playing"`
	hub      int64
	updated  time.Time
}

var publicVideo = regexp.MustCompile(`^[a-zA-Z0-9_-]{11}$`)

var publicResource = regexp.MustCompile(`^(?:` +
	`vkv:(?:live|video|clip)-?[1-9][0-9]{0,18}_[1-9][0-9]{0,18}|` +
	`ya:(?:album/[0-9]{1,20}/track/[0-9]{1,20}|(?:album|track|podcast|episode|book)/[0-9]{1,20}|playlists/(?:[0-9]{1,20}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}))|` +
	`zv:(?:(?:track|release|playlist|podcast|episode|book|compilation|station)/[0-9]{1,20}|(?:release|playlist)/[0-9]{1,20}/tracks)|` +
	`(?:zv|ya):artist/[0-9]{1,20}(?:/(?:tracks|albums|popular|singles|similar|compilations|videos|also))?|zv:artist/[0-9]{1,20}/releases|` +
	`vk:(?:(?:music/(?:playlist|album|track)/|audio)-?[0-9]{1,20}_[0-9]{1,20}|(?:music/)?artist/[a-zA-Z0-9_-]{1,100}(?:/(?:tracks|albums))?)|` +
	`sp:(?:playlist|album|track|artist|episode|show)/[a-zA-Z0-9]{22})$`)

// Only plain public HTTPS paths. No query credentials, IP literals, ports or fragments.
var publicFilm = regexp.MustCompile(`^film:https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/(?:[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*/)*[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*\.(?i:mp4|webm|mov|ogv|m4v|mp3|wav|m4a|ogg|flac)$`)

var publicPagePath = regexp.MustCompile(`^sync:web:https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*/)*[A-Za-z0-9_~-][A-Za-z0-9._~-]*/?$`)
var privatePagePath = regexp.MustCompile(`(?i)(?:\.(?:localhost|local|lan|home\.arpa|internal|onion|invalid|test|example)/|/(?:oauth|auth|login|logout|reset|invite|token|key|password|admin|api|[\w-]{40,})(?:/|$))`)

// A track is a public catalogue number inside the active service, never a
// URL, access key, page title, or index in somebody else's playlist.
var musicTrack = regexp.MustCompile("^[0-9]{1,20}$")
var vkTrack = regexp.MustCompile("^-?[0-9]{1,20}_[0-9]{1,20}$")

func validOnlineTrack(resource, track string) bool {
	if track == "" {
		return true // Legacy clients and non-music playback.
	}
	switch {
	case strings.HasPrefix(resource, "sync:ya:"), strings.HasPrefix(resource, "sync:zv:"):
		return musicTrack.MatchString(track)
	case strings.HasPrefix(resource, "sync:vk:"):
		return vkTrack.MatchString(track)
	}
	return false
}

func validPlayback(video, resource string, position int64, playing bool) bool {
	if len(resource) <= 768 && publicFilm.MatchString(resource) {
		return video == "" && position >= 0 && position <= 86400000
	}
	if len(resource) > 8 && resource[:5] == "sync:" {
		page := len(resource) <= 749 && publicPagePath.MatchString(resource) && !privatePagePath.MatchString(resource)
		return video == "" && position >= 0 && position <= 86400000 && (page || (publicResource.MatchString(resource[5:]) && resource[5:8] != "sp:"))
	}
	if resource != "" {
		return video == "" && !playing && position == 0 && publicResource.MatchString(resource)
	}
	return publicVideo.MatchString(video) && position >= 0 && position <= 86400000
}

// Provider login stays on the participant's device. Relay only catalogue
// identifiers, scoped to the current room and track. The host checks its queue.
func (a *server) requestTrack(c *realtime.Conn, u *store.User, m map[string]any) {
	id, ok := number(m["roomId"])
	host, valid := number(m["host"])
	if !ok || !valid || host == u.ID || !a.userLimit(u.ID, "room-pick", 20, time.Minute) {
		return
	}
	resource, _ := m["resource"].(string)
	track, _ := m["track"].(string)
	next, _ := m["next"].(string)
	v := a.voice
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[id]
	if room == nil || !room.allowPick(u.ID, host, c, resource, track, next) {
		return
	}
	room.parts[host].conn.Send(map[string]any{"type": "room:pick", "roomId": id,
		"resource": resource, "track": track, "next": next})
}

func (r *voiceRoom) allowPick(user, host int64, c *realtime.Conn, resource, track, next string) bool {
	p := r.online
	return user != host && p != nil && track != "" && next != "" && next != track &&
		validOnlineTrack(resource, next) && r.allowTransport(user, host, c, !p.Playing, false, resource, "", track)
}

// A listener can ask the current publisher to pause/resume. The
// publisher reports the actual clock back through the normal state path.
func (a *server) requestTransport(c *realtime.Conn, u *store.User, m map[string]any) {
	id, ok := number(m["roomId"])
	host, valid := number(m["host"])
	play, flag := m["playing"].(bool)
	if !ok || !valid || !flag || host == u.ID || !a.userLimit(u.ID, "room-transport", 24, time.Minute) {
		return
	}
	local, _ := m["local"].(bool)
	resource, _ := m["resource"].(string)
	video, _ := m["video"].(string)
	track, _ := m["track"].(string)
	v := a.voice
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[id]
	if room == nil || !room.allowTransport(u.ID, host, c, play, local, resource, video, track) {
		return
	}
	room.parts[host].conn.Send(map[string]any{"type": "room:transport", "roomId": id, "playing": play,
		"local": local, "resource": resource, "video": video, "track": track})
}

func (r *voiceRoom) allowTransport(user, host int64, c *realtime.Conn, play, local bool, resource, video, track string) bool {
	from, to := r.parts[user], r.parts[host]
	if c == nil || from == nil || from.conn != c || to == nil || to.conn == nil || to.perms&2 == 0 {
		return false
	}
	if local {
		return resource == "" && video == "" && track == "" && !to.muted && to.music && play == to.musicPaused
	}
	p := r.online
	return p != nil && time.Since(p.updated) < 18*time.Second && p.Host == host && p.Playing != play &&
		p.Resource == resource && p.Video == video && p.Track == track &&
		(video != "" || strings.HasPrefix(resource, "film:") || strings.HasPrefix(resource, "sync:"))
}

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
		video, hasVideo := m["video"].(string)
		resource, hasResource := m["resource"].(string)
		track, hasTrack := m["track"].(string)
		if (!hasTrack && m["track"] != nil) || !validOnlineTrack(resource, track) {
			return
		}
		pos, valid := number(m["position"])
		playing, flag := m["playing"].(bool)
		if !ok || !valid || !flag || !hasVideo || (!hasResource && m["resource"] != nil) || !validPlayback(video, resource, pos, playing) {
			return
		}
		if !a.canPlayMusic(u.ID, c.SID, hub, id, true) {
			c.Send(map[string]any{"type": "room:online:denied", "roomId": id})
			return
		}
		next = &onlinePlayback{Host: u.ID, Video: video, Track: track, Resource: resource, Position: pos, Playing: playing, hub: hub, updated: time.Now()}
		// Adjacent IDs come from the host. A listener's service may sort the
		// same playlist differently or expose just a subset of the queue.
		if track != "" {
			if before, ok := m["before"].(string); ok && before != track && validOnlineTrack(resource, before) {
				next.Before = before
			}
			if after, ok := m["after"].(string); ok && after != track && validOnlineTrack(resource, after) {
				next.After = after
			}
		}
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
