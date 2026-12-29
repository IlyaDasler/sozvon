package main

import (
	"bytes"
	"encoding/base64"
	"image/jpeg"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

// Catalogue IDs and public film paths are validated here. The server never fetches media.
type onlinePlayback struct {
	Host        int64      `json:"host"`
	Resource    string     `json:"resource,omitempty"`
	Video       string     `json:"video"`
	Track       string     `json:"track,omitempty"`
	ActiveIndex *int64     `json:"activeIndex,omitempty"`
	Before      string     `json:"before,omitempty"`
	After       string     `json:"after,omitempty"`
	Position    int64      `json:"position"`
	Playing     bool       `json:"playing"`
	Buffering   bool       `json:"buffering,omitempty"`
	RetryID     int64      `json:"retryId,omitempty"`
	StartFailed bool       `json:"startFailed,omitempty"`
	Audio       bool       `json:"roomAudio,omitempty"`
	RoomVideo   bool       `json:"roomVideo,omitempty"`
	BrowserTab  bool       `json:"browserTab,omitempty"`
	Duration    int64      `json:"duration,omitempty"`
	Card        *trackCard `json:"card,omitempty"`
	Cover       string     `json:"cover,omitempty"`
	hub         int64
	updated     time.Time
	queue       *roomQueue
}

// Only the current track's public display fields belong in a room snapshot.
// Never relay service URLs (some have signatures), playlist entries or HTML.
type trackCard struct {
	Title  string `json:"title,omitempty"`
	Artist string `json:"artist,omitempty"`
	Album  string `json:"album,omitempty"`
}

var privateLabel = regexp.MustCompile("(?i)https?:|[@<>/?=\\\\]|[a-z0-9_-]{28,}|[[:cntrl:]\u202a-\u202e\u2066-\u2069]")

func displayLabel(value any) string {
	s, _ := value.(string)
	if len(s) > 384 || utf8.RuneCountInString(s) > 96 || privateLabel.MatchString(s) {
		return ""
	}
	return strings.TrimSpace(s)
}

func (p *onlinePlayback) readCard(m map[string]any) {
	if !p.Audio || p.Track == "" {
		return
	}
	if fields, ok := m["card"].(map[string]any); ok {
		card := trackCard{displayLabel(fields["title"]), displayLabel(fields["artist"]), displayLabel(fields["album"])}
		if card != (trackCard{}) {
			p.Card = &card
		}
	}
	s, _ := m["cover"].(string)
	if len(s) > 16384 || !strings.HasPrefix(s, "/9j/") {
		return
	}
	raw, err := base64.StdEncoding.Strict().DecodeString(s)
	if err != nil {
		return
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	if err == nil && cfg.Width > 0 && cfg.Width <= 160 && cfg.Height > 0 && cfg.Height <= 160 {
		p.Cover = s
	}
}

var publicVideo = regexp.MustCompile(`^[a-zA-Z0-9_-]{11}$`)
var roomPlaylist = regexp.MustCompile(`^sync:ytlist:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$`)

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
	msg := map[string]any{"type": "room:pick", "roomId": id,
		"resource": resource, "track": track, "next": next}
	if raw, retry := m["retryId"]; retry {
		p := room.online
		index, ok := queueNumber(m["index"])
		id, valid := transportNumber(raw)
		if !ok || index >= queueLimit || p.ActiveIndex == nil || index != *p.ActiveIndex ||
			next != track || !valid || id != p.RetryID || !p.acceptsRetry(id) {
			return
		}
		msg["index"], msg["retryId"] = index, id
	} else if m["index"] != nil {
		index, ok := queueNumber(m["index"])
		if !ok || index >= queueLimit || !room.online.validIndex(index, next) {
			return
		}
		msg["index"] = index
	} else if track == next {
		return
	}
	room.parts[host].conn.Send(msg)
}

// Retry is scoped to the publisher's current attempt. It must not be
// interpreted as a normal queue pick, including for duplicate track IDs.
func (p *onlinePlayback) acceptsRetry(id int64) bool {
	return id >= 1 && id <= 2147483647 && strings.HasPrefix(p.Resource, "sync:ya:") &&
		p.Audio && p.Track != "" && p.Buffering && !p.Playing && p.Position == 0
}

func (r *voiceRoom) allowPick(user, host int64, c *realtime.Conn, resource, track, next string) bool {
	p := r.online
	return user != host && p != nil && track != "" && next != "" && (next != track || p.ActiveIndex != nil) &&
		validOnlineTrack(resource, next) && r.allowTransport(user, host, c, !p.canPause(), false, resource, "", track)
}

// A loading song has a pending Play, but its clock must not advance until
// the publisher confirms playback. Only Pause can cancel that pending Play.
func (p *onlinePlayback) canPause() bool {
	return p.Playing || p.Buffering
}

// A listener can ask the current publisher to pause/resume or seek. The
// publisher reports the actual clock back through the normal state path.
func (a *server) requestTransport(c *realtime.Conn, u *store.User, m map[string]any) {
	id, ok := transportNumber(m["roomId"])
	host, valid := transportNumber(m["host"])
	play, flag := m["playing"].(bool)
	raw, seeking := m["position"]
	if !ok || !valid || (!seeking && !flag) || host == u.ID {
		return
	}
	// Scrubbing must never exhaust the listener's pause/resume allowance.
	if seeking {
		if !a.userLimit(u.ID, "room-seek", 24, time.Minute) {
			return
		}
	} else if !a.userLimit(u.ID, "room-transport", 24, time.Minute) {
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
	if room == nil {
		return
	}
	if seeking {
		pos, valid := transportNumber(raw)
		if !valid || local || track != "" || !room.allowVideoSeek(u.ID, host, c, resource, video, pos) {
			return
		}
		// A seek never changes the playback state. Only the publisher can
		// confirm a new position in a subsequent room:online snapshot.
		room.parts[host].conn.Send(map[string]any{"type": "room:transport", "roomId": id, "host": host,
			"resource": resource, "video": video, "track": "", "position": pos, "playing": room.online.Playing})
		return
	}
	if !room.allowTransport(u.ID, host, c, play, local, resource, video, track) {
		return
	}
	room.parts[host].conn.Send(map[string]any{"type": "room:transport", "roomId": id, "playing": play,
		"local": local, "resource": resource, "video": video, "track": track})
}

func transportNumber(raw any) (int64, bool) {
	n, ok := number(raw)
	if f, float := raw.(float64); float && float64(n) != f {
		return 0, false
	}
	return n, ok
}

func (r *voiceRoom) allowVideoSeek(user, host int64, c *realtime.Conn, resource, video string, pos int64) bool {
	p := r.online
	return user != host && p != nil && p.RoomVideo && pos >= 0 && pos <= 86400000 &&
		(p.Duration == 0 || pos <= p.Duration) && r.allowTransport(user, host, c, !p.Playing, false, resource, video, "")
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
	return p != nil && time.Since(p.updated) < 18*time.Second && p.Host == host && p.canPause() != play &&
		(!p.RoomVideo || (from.roomVideo && to.roomVideo && to.perms&4 != 0)) &&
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
		relay, _ := m["roomVideo"].(bool)
		playlist := relay && video == "" && pos >= 0 && pos <= 86400000 && roomPlaylist.MatchString(resource)
		if !ok || !valid || !flag || !hasVideo || (!hasResource && m["resource"] != nil) || (!playlist && !validPlayback(video, resource, pos, playing)) {
			return
		}
		if !a.canPlayMusic(u.ID, c.SID, hub, id, true) {
			c.Send(map[string]any{"type": "room:online:denied", "roomId": id})
			return
		}
		next = &onlinePlayback{Host: u.ID, Video: video, Track: track, Resource: resource, Position: pos, Playing: playing, hub: hub, updated: time.Now()}
		// Adjacent IDs come from the host. A listener's service may sort the
		// same playlist differently or expose just a subset of the queue.
		if relay {
			// A music catalogue can have an empty track while it loads. It is
			// never a video source, even if the publisher sets roomVideo.
			if track != "" || !(playlist || video != "" || strings.HasPrefix(resource, "film:") ||
				strings.HasPrefix(resource, "sync:web:") || strings.HasPrefix(resource, "sync:vkv:")) {
				c.Send(map[string]any{"type": "room:online:denied", "roomId": id})
				return
			}
			next.RoomVideo = true
			next.Audio, _ = m["roomAudio"].(bool)
			if d, ok := transportNumber(m["duration"]); ok && d > 0 && d <= 86400000 {
				next.Duration = d
			}
			if next.Audio && next.Duration == 0 &&
				(strings.HasPrefix(resource, "sync:web:") || strings.HasPrefix(resource, "sync:vkv:")) {
				next.BrowserTab, _ = m["browserTab"].(bool)
			}
		} else if track != "" {
			next.Audio, _ = m["roomAudio"].(bool)
			if next.Audio && !playing {
				next.Buffering, _ = m["buffering"].(bool)
				if !next.Buffering {
					next.StartFailed, _ = m["startFailed"].(bool)
				}
			}
			if idx, ok := queueNumber(m["activeIndex"]); ok && idx < queueLimit && next.Audio {
				next.ActiveIndex = &idx
			}
			next.readCard(m)
			if d, ok := number(m["duration"]); next.Audio && ok && d > 0 && d <= 86400000 {
				next.Duration = d
			}
			if before, ok := m["before"].(string); ok && (before != track || next.ActiveIndex != nil) && validOnlineTrack(resource, before) {
				next.Before = before
			}
			if after, ok := m["after"].(string); ok && (after != track || next.ActiveIndex != nil) && validOnlineTrack(resource, after) {
				next.After = after
			}
		}
	}
	if raw, retry := m["retryId"]; retry {
		retryID, valid := transportNumber(raw)
		_, whole := transportNumber(m["position"])
		if !valid || !whole || next == nil || !next.acceptsRetry(retryID) {
			return
		}
		next.RetryID = retryID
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
	if next != nil && next.RoomVideo && (!p.roomVideo || p.perms&4 == 0) {
		return false
	}
	if room.online != nil && room.online.Host != user && time.Since(room.online.updated) < 18*time.Second {
		return false
	}
	if next == nil && (room.online == nil || room.online.Host != user) {
		return false
	}
	// Send artwork once on change and in full snapshots to late joiners.
	changed := true
	old := room.online
	sameSource := old != nil && next != nil && !old.RoomVideo && !next.RoomVideo && next.Audio && old.Audio && old.Host == next.Host &&
		old.Resource == next.Resource && time.Since(old.updated) < 18*time.Second
	if sameSource {
		next.queue = old.queue
	}
	if sameSource && old.Track == next.Track {
		if next.Card == nil {
			next.Card = old.Card
		}
		if next.Duration == 0 {
			next.Duration = old.Duration
		}
		if next.Cover == "" {
			next.Cover = old.Cover
		}
		changed = old.Cover != next.Cover
	}
	room.online = next
	room.broadcastOnlineLocked(id, changed)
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
	r.broadcastOnlineLocked(id, true)
}

func (r *voiceRoom) broadcastOnlineLocked(id int64, includeCover bool) {
	var data *onlinePlayback
	if r.online != nil {
		age := time.Since(r.online.updated)
		if age >= 18*time.Second {
			r.online = nil
		} else {
			snapshot := *r.online
			if !includeCover {
				snapshot.Cover = ""
			}
			if snapshot.Playing {
				snapshot.Position += age.Milliseconds()
			}
			data = &snapshot
		}
	}
	for _, p := range r.parts {
		if p.conn != nil {
			// A legacy player would open the service in its own browser.
			playback := data
			if data != nil && data.RoomVideo && !p.roomVideo {
				playback = nil
			}
			p.conn.Send(map[string]any{"type": "room:online", "roomId": id, "playback": playback})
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
