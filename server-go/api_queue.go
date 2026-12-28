package main

import (
	"time"
	"unicode/utf8"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

const queueLimit = 10000
const queueChunkSize = 60

type queueEntry struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Artist string `json:"artist"`
}

// Keep only the current host's public catalogue labels in memory. A queue
// is never included in the playback clock or in a channel-wide event.
type roomQueue struct {
	total  int64
	ids    []string
	chunks []realtime.PreparedEvent
}

func queueNumber(value any) (int64, bool) {
	n, ok := number(value)
	if f, isFloat := value.(float64); isFloat && f != float64(n) {
		return 0, false
	}
	return n, ok && n >= 0 && n <= queueLimit
}

func (p *onlinePlayback) validIndex(i int64, next string) bool {
	if p.ActiveIndex != nil && *p.ActiveIndex == i {
		return false
	}
	if p.queue == nil || int64(len(p.queue.ids)) != p.queue.total {
		return next != p.Track
	}
	return i >= 0 && i < p.queue.total && p.queue.ids[i] == next
}

// Keep even a full 10,000-row replay below the 8 MiB outbound budget,
// including JSON escapes for punctuation and multi-byte characters.
func queueLabel(value any) string {
	label := displayLabel(value)
	budget := 320
	for i, r := range label {
		switch r {
		case '&', '\u2028', '\u2029':
			budget -= 6
		case '"':
			budget -= 2
		default:
			budget -= utf8.RuneLen(r)
		}
		if budget < 0 {
			return label[:i]
		}
	}
	return label
}

func queueEntries(resource string, raw any) []queueEntry {
	rows, ok := raw.([]any)
	if !ok || len(rows) == 0 || len(rows) > queueChunkSize {
		return nil
	}
	clean := make([]queueEntry, len(rows))
	for i, raw := range rows {
		row, _ := raw.(map[string]any)
		id, _ := row["id"].(string)
		if id == "" || !validOnlineTrack(resource, id) {
			return nil
		}
		clean[i] = queueEntry{id, queueLabel(row["title"]), queueLabel(row["artist"])}
	}
	return clean
}

func (a *server) shareQueue(c *realtime.Conn, u *store.User, m map[string]any) {
	id, ok := number(m["roomId"])
	host, _ := number(m["host"])
	resource, _ := m["resource"].(string)
	offset, offsetOK := queueNumber(m["offset"])
	total, totalOK := queueNumber(m["total"])
	if !ok || id <= 0 || host != u.ID || !offsetOK || !totalOK || offset >= total ||
		!a.userLimit(u.ID, "room-queue", 400, 10*time.Second) {
		return
	}
	rows := queueEntries(resource, m["entries"])
	if len(rows) == 0 || offset+int64(len(rows)) > total {
		return
	}
	chunk := realtime.PrepareEvent(map[string]any{"type": "room:queue", "roomId": id, "host": host,
		"resource": resource, "offset": offset, "total": total, "entries": rows})
	v := a.voice
	v.mu.Lock()
	defer v.mu.Unlock()
	r := v.rooms[id]
	if r == nil || !r.queueHost(host, c, resource) {
		return
	}
	p := r.online
	if offset == 0 {
		p.queue = &roomQueue{total: total}
	}
	q := p.queue
	if q == nil || total != q.total || int64(len(q.ids)) != offset || len(q.chunks) >= 250 {
		return
	}
	for _, row := range rows {
		q.ids = append(q.ids, row.ID)
	}
	q.chunks = append(q.chunks, chunk)
	if int64(len(q.ids)) == total {
		for user, part := range r.parts {
			if user != host && part.conn != nil {
				p.sendQueue(part.conn)
			}
		}
	}
}

func (r *voiceRoom) queueHost(host int64, c *realtime.Conn, resource string) bool {
	p := r.online
	h := r.parts[host]
	return c != nil && h != nil && h.conn == c && h.perms&2 != 0 && p != nil && p.Host == host &&
		p.Audio && !p.RoomVideo && p.Resource == resource && time.Since(p.updated) < 18*time.Second
}

// Replay on join/resume only, after the room's current playback snapshot.
func (v *voiceManager) sendQueue(id, user int64, c *realtime.Conn) {
	v.mu.Lock()
	defer v.mu.Unlock()
	r := v.rooms[id]
	if r == nil || c == nil || r.parts[user] == nil || r.parts[user].conn != c {
		return
	}
	p := r.online
	if p != nil && p.Host != user && time.Since(p.updated) < 18*time.Second {
		p.sendQueue(c)
	}
}

func (p *onlinePlayback) sendQueue(c *realtime.Conn) {
	q := p.queue
	if q == nil || int64(len(q.ids)) != q.total {
		return
	}
	for _, chunk := range q.chunks {
		chunk.SendTo(c)
	}
}
