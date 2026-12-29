package main

import (
	"testing"

	"sozvon/server/internal/store"
)

func TestRoomVideoBrowserTabLabel(t *testing.T) {
	a, host, hub := roomListFixture(t)
	a.limits = newLimiter()
	guest, err := a.store.CreateUser("listener", "hash", "Listener", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	room, err := a.store.CreateRoom(hub.ID, host.ID, "Video", "voice", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.store.AddHubMemberWithRooms(hub.ID, guest.ID, room.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.store.SetAssistant(hub.ID, host.ID, true, store.AssistantRole{AssistantRules: store.AssistantRules{Playlists: true}}); err != nil {
		t.Fatal(err)
	}
	connect := callDevices(t, a)
	h, g := connect(host.ID, "host"), connect(guest.ID, "guest")
	a.voice.joinWithVideo(room.ID, host.ID, h.Conn, "p2p", true, false, 7, true)
	a.voice.joinWithVideo(room.ID, guest.ID, g.Conn, "p2p", true, false, 1, true)
	const page = "sync:web:https://media.example.org/episode"
	msg := map[string]any{"roomId": float64(room.ID), "hub": float64(hub.ID), "roomVideo": true, "roomAudio": true,
		"video": "", "resource": page, "position": 500.0, "playing": false, "browserTab": true}
	check := func(want bool) {
		t.Helper()
		events := g.events(t)
		if len(events) != 1 || events[0]["type"] != "room:online" {
			t.Fatalf("unexpected events: %v", events)
		}
		data, _ := events[0]["playback"].(map[string]any)
		if flag, ok := data["browserTab"]; ok != want || ok && flag != true || data["playing"] != false || data["position"] != 500.0 {
			t.Fatalf("want browserTab=%v, got %v", want, data)
		}
	}
	a.controlOnline(h.Conn, host, msg)
	check(true)
	a.voice.sendOnline(room.ID)
	check(true)
	h.events(t)
	a.requestTransport(g.Conn, guest, map[string]any{"roomId": float64(room.ID), "host": float64(host.ID),
		"resource": page, "video": "", "track": "", "playing": true})
	if events := h.events(t); len(events) != 1 || events[0]["type"] != "room:transport" || events[0]["playing"] != true {
		t.Fatalf("unexpected resume request: %v", events)
	}
	for _, change := range []struct {
		field string
		value any
	}{
		{"browserTab", false}, {"browserTab", "true"}, {"browserTab", nil},
		{"roomVideo", false}, {"roomAudio", false}, {"duration", 60000.0},
		{"resource", "film:https://media.example.org/movie.mp4"},
	} {
		original := msg[change.field]
		if change.value == nil {
			delete(msg, change.field)
		} else {
			msg[change.field] = change.value
		}
		a.controlOnline(h.Conn, host, msg)
		check(false)
		msg[change.field] = original
	}
}
