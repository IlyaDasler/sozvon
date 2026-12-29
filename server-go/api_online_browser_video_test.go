package main

import (
	"testing"

	"sozvon/server/internal/store"
)

func TestRoomBrowserVideoPauseAndResumeAcrossDevices(t *testing.T) {
	for _, resource := range []string{"sync:web:https://mover.uz/watch/SMmJDVGa", "sync:vkv:video-221726329_456240666", "sync:vkv:live-1_2", "sync:vkv:clip1_2"} {
		t.Run(resource, func(t *testing.T) {
			a, host, hub := roomListFixture(t)
			a.limits = newLimiter()
			room, err := a.store.CreateRoom(hub.ID, host.ID, "Video", "voice", false)
			if err != nil {
				t.Fatal(err)
			}
			if err := a.store.SetAssistant(hub.ID, host.ID, true, store.AssistantRole{AssistantRules: store.AssistantRules{Playlists: true}}); err != nil {
				t.Fatal(err)
			}
			// Only the app account and voice membership are required. No
			// provider identity or playlist permissions for either viewer.
			connect := callDevices(t, a)
			h := connect(host.ID, "host")
			a.voice.joinWithVideo(room.ID, host.ID, h.Conn, "p2p", true, false, 7, true)
			listener := func(name string) (*store.User, callDevice) {
				t.Helper()
				user, err := a.store.CreateUser(name, "hash", name, "#123456")
				if err != nil {
					t.Fatal(err)
				}
				if err := a.store.AddHubMemberWithRooms(hub.ID, user.ID, room.ID); err != nil {
					t.Fatal(err)
				}
				device := connect(user.ID, name)
				a.voice.joinWithVideo(room.ID, user.ID, device.Conn, "p2p", true, false, 1, true)
				return user, device
			}
			guest, first := listener("listener")
			snapshot := func(device callDevice, playing bool) {
				t.Helper()
				events := device.events(t)
				if len(events) != 1 || events[0]["type"] != "room:online" {
					t.Fatalf("unexpected events: %v", events)
				}
				p, _ := events[0]["playback"].(map[string]any)
				if p["resource"] != resource || p["browserTab"] != true || p["roomAudio"] != true ||
					p["roomVideo"] != true || p["playing"] != playing || p["host"] != float64(host.ID) {
					t.Fatalf("unexpected browser snapshot: %v", p)
				}
			}
			msg := map[string]any{"roomId": float64(room.ID), "hub": float64(hub.ID), "resource": resource,
				"roomVideo": true, "roomAudio": true, "browserTab": true, "duration": 0.0, "position": 500.0,
				"video": "", "track": "", "playing": true}
			a.controlOnline(h.Conn, host, msg)
			snapshot(h, true)
			snapshot(first, true)
			cmd := map[string]any{"roomId": float64(room.ID), "host": float64(host.ID),
				"resource": resource, "video": "", "track": ""}
			request := func(user *store.User, device callDevice, play bool) {
				t.Helper()
				cmd["playing"] = play
				a.requestTransport(device.Conn, user, cmd)
				events := h.events(t)
				if len(events) != 1 || events[0]["type"] != "room:transport" || events[0]["playing"] != play {
					t.Fatalf("unexpected transport request: %v", events)
				}
				msg["playing"] = play
				a.controlOnline(h.Conn, host, msg)
				snapshot(h, play)
			}
			request(guest, first, false)
			snapshot(first, false)
			late, second := listener("late")
			a.voice.sendOnline(room.ID)
			snapshot(h, false)
			snapshot(first, false)
			snapshot(second, false)
			// An unrelated session of the same account has no control.
			extra := connect(guest.ID, "extra-device")
			cmd["playing"] = true
			a.requestTransport(extra.Conn, guest, cmd)
			if events := h.events(t); len(events) != 0 {
				t.Fatalf("accepted command from another device: %v", events)
			}
			request(late, second, true)
			snapshot(first, true)
			snapshot(second, true)
		})
	}
}
