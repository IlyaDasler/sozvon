package main

import (
	"testing"
	"time"
)

func TestFailedStartOnListenerJoinAndResume(t *testing.T) {
	a, host, hub := roomListFixture(t)
	a.calls, a.limits = newCallManager(), newLimiter()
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
	connect := callDevices(t, a)
	h := connect(host.ID, "host")
	a.voice.join(room.ID, host.ID, h.Conn, "p2p", false, false, 3)
	const resource = "sync:ya:album/10"
	index := int64(1)
	p := &onlinePlayback{Host: host.ID, Resource: resource, Audio: true, Track: "9", ActiveIndex: &index,
		StartFailed: true, updated: time.Now()}
	if !a.voice.setOnline(room.ID, host.ID, h.Conn, p) {
		t.Fatal("host playback rejected")
	}
	a.shareQueue(h.Conn, host, map[string]any{
		"roomId": float64(room.ID), "host": float64(host.ID), "resource": resource, "offset": 0.0, "total": 2.0,
		"entries": []any{map[string]any{"id": "8"}, map[string]any{"id": "9"}},
	})
	// The renderer needs its join/resume acknowledgement before playback,
	// and that playback before the matching queue.
	check := func(d callDevice, ack string) {
		t.Helper()
		var messages []map[string]any
		for _, m := range d.events(t) {
			switch m["type"] {
			case "room:joined", "room:resumed", "room:online", "room:queue":
				messages = append(messages, m)
			}
		}
		if len(messages) != 3 || messages[0]["type"] != ack || messages[1]["type"] != "room:online" || messages[2]["type"] != "room:queue" {
			t.Fatalf("unexpected %s replay: %v", ack, messages)
		}
		s, _ := messages[1]["playback"].(map[string]any)
		if s["startFailed"] != true || s["buffering"] != nil || s["playing"] != false || s["position"] != 0.0 ||
			s["track"] != "9" || s["activeIndex"] != 1.0 || s["resource"] != resource || s["roomAudio"] != true {
			t.Fatalf("failed selection lost on %s: %v", ack, s)
		}
		q := messages[2]
		entries, _ := q["entries"].([]any)
		if q["resource"] != resource || len(entries) != 2 || entries[1].(map[string]any)["id"] != s["track"] {
			t.Fatalf("wrong queue on %s: %v", ack, q)
		}
	}
	msg := map[string]any{"roomId": float64(room.ID)}
	first := connect(guest.ID, "listener")
	a.roomJoin(first.Conn, guest, msg)
	check(first, "room:joined")
	a.voice.pause(guest.ID, first.Conn, time.Minute, func(int64, string) { t.Error("unexpected expiry") })
	defer a.voice.leave(room.ID, guest.ID)
	next := connect(guest.ID, first.SID)
	a.roomResume(next.Conn, guest, msg)
	check(next, "room:resumed")

	h.events(t) // Drain snapshots before checking commands from either connection.
	retry := map[string]any{"roomId": float64(room.ID), "host": float64(host.ID), "resource": resource,
		"track": "9", "video": "", "playing": true}
	a.requestTransport(first.Conn, guest, retry)
	if events := h.events(t); len(events) != 0 {
		t.Fatalf("old connection retried playback: %v", events)
	}
	a.requestTransport(next.Conn, guest, retry)
	if events := h.events(t); len(events) != 1 || events[0]["type"] != "room:transport" || events[0]["playing"] != true || events[0]["track"] != "9" {
		t.Fatalf("listener cannot retry the failed selection after reconnect: %v", events)
	}
}
