package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestRoomQueue(t *testing.T) {
	sockets := make(chan *websocket.Conn, 1)
	ws := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		s, err := up.Upgrade(w, r, nil)
		if err == nil {
			sockets <- s
		}
	}))
	defer ws.Close()
	connect := func(id int64) (*realtime.Conn, *websocket.Conn) {
		client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ws.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		s := <-sockets
		t.Cleanup(func() { s.Close(); client.Close() })
		return realtime.NewConn(id, "test", s), client
	}
	read := func(client *websocket.Conn, kind string) map[string]any {
		t.Helper()
		var m map[string]any
		client.SetReadDeadline(time.Now().Add(2 * time.Second))
		if err := client.ReadJSON(&m); err != nil || m["type"] != kind {
			t.Fatalf("expected %s, got %v (%v)", kind, m, err)
		}
		return m
	}
	a := &server{voice: newVoiceManager(), limits: newLimiter()}
	v := a.voice
	host, hostWS := connect(1)
	guest, guestWS := connect(2)
	v.join(9, 1, host, "p2p", false, false, 3)
	v.join(9, 2, guest, "p2p", true, false, 1)
	const src = "sync:ya:album/10"
	idx := int64(0)
	p := &onlinePlayback{Host: 1, Resource: src, Audio: true, Track: "8", ActiveIndex: &idx, updated: time.Now()}
	if !v.setOnline(9, 1, host, p) {
		t.Fatal("host")
	}
	read(hostWS, "room:online")
	read(guestWS, "room:online")
	msg := map[string]any{"roomId": 9.0, "host": 1.0, "resource": src, "offset": 0.0, "total": 3.0,
		"entries": []any{map[string]any{"id": "8", "title": "Песня", "artist": "https://private/", "url": "secret"}}}
	u := &store.User{ID: 1}
	a.shareQueue(guest, u, msg)
	a.shareQueue(host, &store.User{ID: 2}, msg)
	msg["resource"] = "sync:ya:album/11"
	a.shareQueue(host, u, msg)
	msg["resource"] = src
	if p.queue != nil {
		t.Fatal("wrong connection, owner or resource accepted")
	}
	a.shareQueue(host, u, msg)
	msg["offset"] = 2.0
	a.shareQueue(host, u, msg)
	msg["offset"] = 1.5
	a.shareQueue(host, u, msg)
	if len(p.queue.ids) != 1 {
		t.Fatal("chunk gap or fractional offset")
	}
	msg["offset"] = 1.0
	msg["entries"] = []any{map[string]any{"id": "10"}, map[string]any{"id": "8"}}
	a.shareQueue(host, u, msg)
	checkQueue := func(client *websocket.Conn) {
		t.Helper()
		event := read(client, "room:queue")
		row := event["entries"].([]any)[0].(map[string]any)
		if event["offset"] != 0.0 || event["total"] != 3.0 || row["title"] != "Песня" || row["artist"] != "" || row["url"] != nil {
			t.Fatal("bad labels", event)
		}
		if read(client, "room:queue")["offset"] != 1.0 {
			t.Fatal("wrong order")
		}
	}
	checkQueue(guestWS)
	// No connected service, publisher permissions or microphone are needed.
	pick := map[string]any{"roomId": 9.0, "host": 1.0, "resource": src, "track": "8", "next": "8", "index": 1.0}
	visitor := &store.User{ID: 2}
	a.requestTrack(guest, visitor, pick)
	pick["index"] = 2.0
	a.requestTrack(guest, visitor, pick)
	if read(hostWS, "room:pick")["index"] != 2.0 {
		t.Fatal("duplicate id not resolved by index")
	}
	pick["next"] = "10"
	pick["index"] = 1.0
	a.requestTrack(guest, visitor, pick)
	if read(hostWS, "room:pick")["next"] != "10" {
		t.Fatal("pick")
	}
	pick["playing"] = true
	a.requestTransport(guest, visitor, pick)
	if read(hostWS, "room:transport")["playing"] != true {
		t.Fatal("resume")
	}
	next := &onlinePlayback{Host: 1, Resource: src, Audio: true, Track: "10", Playing: true, updated: time.Now()}
	if !v.setOnline(9, 1, host, next) || next.queue != p.queue {
		t.Fatal("lost queue on track change")
	}
	read(hostWS, "room:online")
	pick["track"] = "10"
	pick["playing"] = false
	a.requestTransport(guest, visitor, pick)
	if read(hostWS, "room:transport")["playing"] != false {
		t.Fatal("pause")
	}
	late, lateWS := connect(3)
	v.sendQueue(9, 3, late)
	v.join(9, 3, late, "p2p", true, false, 1)
	v.sendOnline(9)
	v.sendQueue(9, 3, late)
	read(lateWS, "room:online")
	checkQueue(lateWS)
	if !v.setOnline(9, 1, host, &onlinePlayback{Host: 1, Audio: true, Resource: "sync:ya:album/3", Track: "8", updated: time.Now()}) || v.room(9).online.queue != nil {
		t.Fatal("queue leaked to another album")
	}
}

func TestLargeRoomQueue(t *testing.T) {
	const resource = "sync:vk:music/playlist/-1_9"
	a := &server{voice: newVoiceManager(), limits: newLimiter()}
	host := realtime.NewConn(1, "host", nil)
	a.voice.join(9, 1, host, "p2p", false, false, 3)
	p := &onlinePlayback{Host: 1, Resource: resource, Track: "-1_8", Audio: true, updated: time.Now()}
	a.voice.setOnline(9, 1, host, p)
	if queueEntries(resource, []any{map[string]any{"id": "8"}}) != nil || queueEntries(resource, make([]any, 61)) != nil {
		t.Fatal("malformed chunk accepted")
	}
	rows := make([]any, queueChunkSize)
	for i := range rows {
		rows[i] = map[string]any{"id": "-1_8", "title": strings.Repeat("&", 96), "artist": strings.Repeat("🎵", 96)}
	}
	for _, s := range []string{strings.Repeat("&", 96), strings.Repeat("🎵", 96)} {
		raw, _ := json.Marshal(queueLabel(s))
		if len(raw) > 322 {
			t.Fatal("oversized escaped label")
		}
	}
	for i := 0; i < queueLimit; i += queueChunkSize {
		a.shareQueue(host, &store.User{ID: 1}, map[string]any{"roomId": 9.0, "host": 1.0, "resource": resource,
			"offset": float64(i), "total": float64(queueLimit), "entries": rows[:min(queueChunkSize, queueLimit-i)]})
	}
	if p.queue == nil || len(p.queue.ids) != queueLimit || len(p.queue.chunks) != 167 {
		t.Fatal("missing rows")
	}
}
