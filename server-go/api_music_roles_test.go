package main

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func TestMusicRoleAndDeviceScope(t *testing.T) {
	a, owner, hub := roomListFixture(t)
	a.limits = newLimiter()
	st := a.store
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "Music", "voice", false)
	must(err)
	member, err := st.CreateUser("presenter", "hash", "Presenter", "#123456")
	must(err)
	listener, err := st.CreateUser("listener", "hash", "Listener", "#123456")
	must(err)
	must(st.AddHubMemberWithRooms(hub.ID, member.ID, room.ID))
	must(st.AddHubMemberWithRooms(hub.ID, listener.ID, room.ID))
	speaker, err := st.CreateHubRole(hub.ID, "Speaker", "#123456", 3)
	must(err)
	dj, err := st.CreateHubRole(hub.ID, "DJ", "#123456", 3)
	must(err)
	listenOnly, err := st.CreateHubRole(hub.ID, "Listener", "#123456", 1)
	must(err)
	admin, err := st.CreateHubRole(hub.ID, "Admin", "#123456", store.HubAdmin)
	must(err)
	role := store.AssistantRole{Music: true, AssistantRules: store.AssistantRules{Playlists: true, DJRole: dj}}
	must(st.SetAssistant(hub.ID, owner.ID, true, role))
	must(st.AssignHubRole(hub.ID, member.ID, speaker))
	must(st.AssignHubRole(hub.ID, listener.ID, listenOnly))

	connect := callDevices(t, a)
	host := connect(member.ID, "desktop")
	a.voice.join(room.ID, member.ID, host.Conn, "p2p", false, false, 3)
	router := chi.NewRouter()
	router.Put("/hubs/{id}/music/import", a.musicLibrary)
	router.Post("/hubs/{id}/sovon/music", a.authorizeMusic)
	check := func(method, path, body, sid string, want int) {
		t.Helper()
		req := httptest.NewRequest(method, fmt.Sprintf("/hubs/%d/%s", hub.ID, path), strings.NewReader(body))
		ctx := context.WithValue(req.Context(), userKey, member)
		ctx = context.WithValue(ctx, sessionKey, &store.Session{ID: sid})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req.WithContext(ctx))
		if w.Code != want {
			t.Fatalf("%s %s (%s): got %d, want %d", method, path, sid, w.Code, want)
		}
	}
	importList := func(want int) {
		t.Helper()
		check("PUT", "music/import", `{"name":"Album","links":[{"resource":"ya:album/10"}]}`, host.SID, want)
	}
	start := func(sid string, want int) {
		t.Helper()
		check("POST", "sovon/music", fmt.Sprintf(`{"room":%d,"online":true}`, room.ID), sid, want)
	}
	start(host.SID, 403)
	importList(403)
	must(st.AssignHubRole(hub.ID, member.ID, admin))
	importList(200)
	start(host.SID, 200)
	must(st.AssignHubRole(hub.ID, member.ID, dj))
	importList(403)
	start(host.SID, 200)
	start("other-device", 403)
	role.Playlists = false
	must(st.SetAssistant(hub.ID, owner.ID, true, role))
	start(host.SID, 403)
	role.Playlists = true
	must(st.SetAssistant(hub.ID, owner.ID, true, role))

	// A listener changes devices while the DJ is playing. Only the active
	// connection may forward commands, even when both use the same account.
	old := connect(listener.ID, "old")
	current := connect(listener.ID, "current")
	a.voice.join(room.ID, listener.ID, old.Conn, "p2p", true, false, 1)
	const resource = "sync:ya:album/10"
	a.controlOnline(host.Conn, member, map[string]any{
		"roomId": float64(room.ID), "hub": float64(hub.ID), "video": "", "resource": resource,
		"track": "8", "position": 0.0, "playing": true, "roomAudio": true,
	})
	for _, d := range []callDevice{host, old} {
		if events := d.events(t); len(events) != 1 || events[0]["type"] != "room:online" || events[0]["playback"] == nil {
			t.Fatalf("missing playback on %s: %v", d.SID, events)
		}
	}
	a.voice.join(room.ID, listener.ID, current.Conn, "p2p", true, false, 1)
	command := map[string]any{"roomId": float64(room.ID), "host": float64(member.ID),
		"resource": resource, "track": "8", "next": "9", "playing": false}
	commands := func(d callDevice) []map[string]any {
		t.Helper()
		a.requestTrack(d.Conn, listener, command)
		a.requestTransport(d.Conn, listener, command)
		return host.events(t)
	}
	if events := commands(old); len(events) != 0 {
		t.Fatalf("replaced device controlled playback: %v", events)
	}
	events := commands(current)
	if len(events) != 2 || events[0]["type"] != "room:pick" || events[0]["next"] != "9" ||
		events[1]["type"] != "room:transport" || events[1]["playing"] != false || events[1]["track"] != "8" {
		t.Fatalf("expected track selection and pause from active listener: %v", events)
	}

	// Both roles have identical voice permissions. Losing just the DJ role
	// revokes the existing broadcast and prevents a new start.
	must(st.AssignHubRole(hub.ID, member.ID, speaker))
	a.recheckOnline(hub.ID)
	start(host.SID, 403)
	for _, d := range []callDevice{host, current} {
		if events := d.events(t); len(events) != 1 || events[0]["type"] != "room:online" || events[0]["playback"] != nil {
			t.Fatalf("missing stop on %s: %v", d.SID, events)
		}
	}
}
