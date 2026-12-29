package main

import (
	"maps"
	"testing"

	"sozvon/server/internal/store"
)

func TestRoomYandexRetry(t *testing.T) {
	a, host, hub := roomListFixture(t)
	a.limits = newLimiter()
	guest, err := a.store.CreateUser("listener", "hash", "Listener", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	room, err := a.store.CreateRoom(hub.ID, host.ID, "Music", "voice", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.store.AddHubMemberWithRooms(hub.ID, guest.ID, room.ID); err != nil {
		t.Fatal(err)
	}
	role := store.AssistantRole{Music: true, AssistantRules: store.AssistantRules{Playlists: true}}
	if err := a.store.SetAssistant(hub.ID, host.ID, true, role); err != nil {
		t.Fatal(err)
	}
	connect := callDevices(t, a)
	h, g, old := connect(host.ID, "host"), connect(guest.ID, "guest"), connect(guest.ID, "old")
	a.voice.join(room.ID, host.ID, h.Conn, "p2p", false, false, 3)
	a.voice.join(room.ID, guest.ID, old.Conn, "p2p", true, false, 1)
	a.voice.join(room.ID, guest.ID, g.Conn, "p2p", true, false, 1)
	const resource = "sync:ya:album/10"
	pub := map[string]any{"roomId": float64(room.ID), "hub": float64(hub.ID), "video": "", "resource": resource,
		"track": "8", "roomAudio": true, "position": 0.0, "buffering": true, "playing": false, "activeIndex": 3.0, "retryId": 1.0}
	send := func() {
		t.Helper()
		a.controlOnline(h.Conn, host, pub)
		for _, d := range []callDevice{h, g} {
			events := d.events(t)
			if len(events) != 1 || events[0]["type"] != "room:online" {
				t.Fatalf("missing online snapshot: %v", events)
			}
			data, _ := events[0]["playback"].(map[string]any)
			if data["retryId"] != pub["retryId"] {
				t.Fatalf("wrong retry ID: %v", data)
			}
		}
	}
	send()
	for _, invalid := range []struct {
		key   string
		value any
	}{
		{"retryId", nil}, {"retryId", 0.0}, {"retryId", 1.25}, {"retryId", "1"}, {"retryId", 2147483648.0},
		{"track", ""}, {"playing", true}, {"buffering", false}, {"roomAudio", false},
		{"resource", "sync:zv:release/10"}, {"position", 1.0}, {"position", 0.5},
	} {
		m := maps.Clone(pub)
		m[invalid.key] = invalid.value
		a.controlOnline(h.Conn, host, m)
		if got := g.events(t); len(got) != 0 {
			t.Fatalf("published invalid %v: %v", invalid, got)
		}
	}
	pub["retryId"] = 2147483647.0
	send()
	pick := map[string]any{"roomId": float64(room.ID), "host": float64(host.ID), "resource": resource, "track": "8", "next": "8", "index": 3.0, "retryId": pub["retryId"]}
	a.requestTrack(old.Conn, guest, pick)
	if got := h.events(t); len(got) != 0 {
		t.Fatalf("replaced device retried: %v", got)
	}
	for _, invalid := range []struct {
		key   string
		value any
	}{
		{"retryId", nil}, {"retryId", 1.0}, {"retryId", 2147483647.5}, {"retryId", "2147483647"},
		{"next", "9"}, {"track", "9"}, {"index", nil}, {"index", 3.5}, {"index", 2.0},
	} {
		m := maps.Clone(pick)
		m[invalid.key] = invalid.value
		a.requestTrack(g.Conn, guest, m)
		if got := h.events(t); len(got) != 0 {
			t.Fatalf("relayed invalid %v: %v", invalid, got)
		}
	}
	a.requestTrack(g.Conn, guest, pick)
	if got := h.events(t); len(got) != 1 || got[0]["type"] != "room:pick" || got[0]["retryId"] != pub["retryId"] || got[0]["index"] != 3.0 || got[0]["next"] != "8" {
		t.Fatalf("missing retry: %v", got)
	}
	delete(pub, "retryId")
	pub["buffering"] = false
	pub["playing"] = true
	send()
	a.requestTrack(g.Conn, guest, pick)
	delete(pick, "retryId")
	a.requestTrack(g.Conn, guest, pick)
	if got := h.events(t); len(got) != 0 {
		t.Fatalf("reselected active row: %v", got)
	}
	pick["index"], pick["next"] = 4.0, "9"
	a.requestTrack(g.Conn, guest, pick)
	if got := h.events(t); len(got) != 1 || got[0]["retryId"] != nil || got[0]["next"] != "9" {
		t.Fatalf("ordinary pick: %v", got)
	}
}
