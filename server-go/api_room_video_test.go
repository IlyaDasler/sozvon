package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestRoomVideoRelay(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "relay"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	host, _ := st.CreateUser("videohost", "hash", "Host", "#123456")
	guest, _ := st.CreateUser("videoguest", "hash", "Guest", "#123456")
	hub, _ := st.CreateHub(host.ID, "Channel", "#123456")
	room, err := st.CreateRoom(hub.ID, host.ID, "Watch", "voice", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMemberWithRooms(hub.ID, guest.ID, room.ID); err != nil {
		t.Fatal(err)
	}
	v := newVoiceManager()
	a := server{store: st, voice: v, limits: newLimiter()}
	sockets := make(chan *websocket.Conn, 1)
	ws := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		s, err := up.Upgrade(w, r, nil)
		if err == nil {
			sockets <- s
		}
	}))
	defer ws.Close()
	dial := func(id int64) (*realtime.Conn, *websocket.Conn) {
		client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ws.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		s := <-sockets
		t.Cleanup(func() { s.Close(); client.Close() })
		return realtime.NewConn(id, "test", s), client
	}
	connect := func(id int64, perms int64, capable bool) (*realtime.Conn, *websocket.Conn) {
		c, client := dial(id)
		v.joinWithVideo(room.ID, id, c, "p2p", true, false, perms, capable)
		return c, client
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
	h, hWS := connect(host.ID, 7, true)
	g, gWS := connect(guest.ID, 1, true)
	legacy, oldWS := connect(guest.ID+1, 7, false)
	msg := map[string]any{"roomId": float64(room.ID), "hub": float64(hub.ID), "roomVideo": true, "roomAudio": true,
		"video": "abcdefghijk", "position": 500.0, "playing": false, "duration": 30000.0}
	a.controlOnline(h, host, msg)
	read(hWS, "room:online:denied")
	if err := st.SetAssistant(hub.ID, host.ID, true, store.AssistantRole{AssistantRules: store.AssistantRules{Playlists: true}}); err != nil {
		t.Fatal(err)
	}
	// Shared audio reports loading independently of pause. The flag must
	// never stick to a later snapshot or cross over to a video relay.
	{
		music := map[string]any{"roomId": float64(room.ID), "hub": float64(hub.ID), "video": "",
			"resource": "sync:ya:album/1", "track": "12", "position": 0.0, "playing": false, "roomAudio": true, "buffering": true}
		a.controlOnline(g, guest, music)
		read(gWS, "room:online:denied")
		check := func(t *testing.T, buffering bool) {
			t.Helper()
			for _, socket := range []*websocket.Conn{hWS, gWS, oldWS} {
				data := read(socket, "room:online")["playback"].(map[string]any)
				flag, present := data["buffering"]
				wantFailure := music["startFailed"] == true && music["roomAudio"] == true && music["playing"] == false && !buffering
				if failed, sent := data["startFailed"]; sent != wantFailure || sent && failed != true {
					t.Fatalf("unexpected start failure: %v, want %v", data, wantFailure)
				}
				if present != buffering || present && flag != true || data["playing"] != music["playing"] || data["track"] != music["track"] {
					t.Fatalf("unexpected music state: %v", data)
				}
			}
		}
		a.controlOnline(h, host, music)
		check(t, true)
		v.sendOnline(room.ID) // The same snapshot is sent to late joiners.
		check(t, true)
		control := map[string]any{"roomId": float64(room.ID), "host": float64(host.ID),
			"resource": music["resource"], "video": "", "track": "11", "playing": false}
		a.requestTransport(g, guest, control) // A late pause for the previous row.
		control["track"], control["playing"] = "12", true
		a.requestTransport(g, guest, control) // A second Play must not restart a pending transfer.
		control["playing"] = false
		a.requestTransport(g, guest, control)
		if got := read(hWS, "room:transport"); got["playing"] != false || got["track"] != "12" {
			t.Fatalf("expected a pause only for the loading track: %v", got)
		}
		// Until the host acknowledges the pause, buffering remains authoritative.
		control["next"] = "13"
		a.requestTrack(g, guest, control)
		if got := read(hWS, "room:pick"); got["next"] != "13" || got["track"] != "12" {
			t.Fatalf("cannot switch tracks while loading: %v", got)
		}
		music["buffering"] = false
		a.controlOnline(h, host, music)
		check(t, false)
		a.requestTransport(g, guest, control) // Now a duplicate pause.
		control["playing"] = true
		a.requestTransport(g, guest, control)
		if got := read(hWS, "room:transport"); got["playing"] != true || got["track"] != "12" {
			t.Fatalf("expected resume after confirmed pause: %v", got)
		}
		music["buffering"] = true
		music["playing"] = true
		a.controlOnline(h, host, music)
		check(t, false)
		music["playing"] = false
		for _, flag := range []any{false, "true", 1.0, true} {
			music["buffering"] = flag
			a.controlOnline(h, host, music)
			check(t, flag == true)
		}
		delete(music, "buffering")
		a.controlOnline(h, host, music)
		check(t, false)
		music["roomAudio"], music["buffering"] = false, true
		a.controlOnline(h, host, music)
		check(t, false)
		// 4.0.1 supports room video, but its music button only knows playing.
		// Use the original wire shape and the same connected listener for
		// both sides of the rolling update. Only the host confirms playback.
		legacyToggle := func(playing bool) {
			a.requestTransport(g, guest, map[string]any{
				"roomId": float64(room.ID), "host": float64(host.ID), "resource": music["resource"],
				"video": "", "track": music["track"], "playing": !playing,
			})
		}
		expectTransport := func(t *testing.T, play bool) {
			t.Helper()
			got := read(hWS, "room:transport")
			if got["playing"] != play || got["track"] != music["track"] || got["resource"] != music["resource"] {
				t.Fatalf("unexpected legacy transport: %v", got)
			}
		}
		t.Run("ListenerRetriesAfterFailedStart", func(t *testing.T) {
			music["roomAudio"], music["buffering"], music["playing"] = true, false, false
			music["startFailed"] = true
			a.controlOnline(h, host, music)
			check(t, false)
			v.sendOnline(room.ID)
			check(t, false)
			legacyToggle(false)
			expectTransport(t, true)
			music["buffering"] = true
			a.controlOnline(h, host, music)
			check(t, true)
			music["buffering"], music["playing"] = false, true
			a.controlOnline(h, host, music)
			check(t, false)
			music["playing"], music["roomAudio"] = false, false
			a.controlOnline(h, host, music)
			check(t, false)
			music["roomAudio"], music["startFailed"] = true, "true"
			a.controlOnline(h, host, music)
			check(t, false)
			delete(music, "startFailed")
		})
		t.Run("LegacyListenerDuringBuffering", func(t *testing.T) {
			music["roomAudio"], music["buffering"], music["playing"] = true, true, false
			a.controlOnline(h, host, music)
			check(t, true)
			legacyToggle(false)
			// The next frame must be the unchanged snapshot on every socket.
			// A forwarded Play would appear first on the host's ordered socket.
			v.sendOnline(room.ID)
			check(t, true)
			music["playing"], music["buffering"] = true, false
			a.controlOnline(h, host, music)
			check(t, false)
			legacyToggle(true)
			expectTransport(t, false)
			v.sendOnline(room.ID)
			check(t, false)
			music["playing"] = false
			a.controlOnline(h, host, music)
			check(t, false)
			legacyToggle(false)
			expectTransport(t, true)
		})
		t.Run("LegacyHostOmitsBuffering", func(t *testing.T) {
			music["roomAudio"], music["buffering"], music["playing"] = true, true, false
			a.controlOnline(h, host, music)
			check(t, true)
			// The same source and row must not inherit a previous loading flag.
			delete(music, "buffering")
			a.controlOnline(h, host, music)
			check(t, false)
			legacyToggle(false)
			expectTransport(t, true)
			music["playing"] = true
			a.controlOnline(h, host, music)
			check(t, false)
			legacyToggle(true)
			expectTransport(t, false)
			music["playing"] = false
			a.controlOnline(h, host, music)
			check(t, false)
		})
		a.controlOnline(h, host, map[string]any{"roomId": float64(room.ID), "stop": true})
		for _, socket := range []*websocket.Conn{hWS, gWS, oldWS} {
			read(socket, "room:online")
		}
	}
	msg["buffering"] = true
	for _, src := range []string{"sync:ya:album/1", "sync:zv:artist/1/tracks", "sync:vk:music/playlist/-1_2"} {
		msg["video"], msg["resource"] = "", src
		a.controlOnline(h, host, msg)
		read(hWS, "room:online:denied")
		if v.room(room.ID).online != nil {
			t.Fatalf("music catalogue became a video source: %s", src)
		}
	}
	for _, src := range []string{"", "film:https://example.org/a.mp4", "sync:vkv:clip1_2", "sync:ytlist:00000000-0000-4000-8000-000000000001", "sync:web:https://example.org/movie/42"} {
		video := ""
		if src == "" {
			video = "abcdefghijk"
		}
		msg["video"], msg["resource"] = video, src
		a.controlOnline(h, host, msg)
		read(hWS, "room:online")
		data := read(gWS, "room:online")["playback"].(map[string]any)
		if data["roomVideo"] != true || data["roomAudio"] != true || data["buffering"] != nil || data["duration"] != 30000.0 || data["video"] != video || data["position"] != 500.0 {
			t.Fatal("snapshot", data)
		}
		if read(oldWS, "room:online")["playback"] != nil {
			t.Fatal("legacy viewer should not open service")
		}
		r := v.room(room.ID)
		if r.queueHost(host.ID, h, src) || r.allowVideoSeek(guest.ID+1, host.ID, legacy, src, video, 10) ||
			r.allowVideoSeek(guest.ID, host.ID, h, src, video, 10) || r.allowVideoSeek(guest.ID, host.ID, g, src+"x", video, 10) ||
			r.allowVideoSeek(guest.ID, host.ID, g, src, video+"x", 10) || r.allowVideoSeek(guest.ID, guest.ID+1, g, src, video, 10) {
			t.Fatal("accepted out-of-scope transport")
		}
		cmd := map[string]any{"roomId": float64(room.ID), "host": float64(host.ID), "resource": src, "video": video}
		for _, pos := range []float64{-1, 23.5, 30001, 10000} {
			cmd["position"] = pos
			a.requestTransport(g, guest, cmd)
		}
		seek := read(hWS, "room:transport")
		if seek["position"] != 10000.0 || seek["playing"] != false || seek["host"] != float64(host.ID) || r.online.Position != 500 {
			t.Fatal("seek must preserve pause and await host acknowledgement", seek)
		}
		delete(cmd, "position")
		cmd["playing"] = true
		a.requestTransport(g, guest, cmd)
		if read(hWS, "room:transport")["playing"] != true {
			t.Fatal("resume")
		}
	}
	// Rapid scrubbing is rate limited independently from play and pause.
	for i := 0; i < 30; i++ {
		a.requestTransport(g, guest, map[string]any{"roomId": float64(room.ID), "host": float64(host.ID),
			"resource": msg["resource"], "video": msg["video"], "position": -1.0})
	}
	a.requestTransport(g, guest, map[string]any{"roomId": float64(room.ID), "host": float64(host.ID),
		"resource": msg["resource"], "video": msg["video"], "playing": true})
	if read(hWS, "room:transport")["playing"] != true {
		t.Fatal("seeking must not disable transport")
	}
	// A paused socket cannot revive its stream, including when a delayed
	// disconnect or stop arrives after the same account has reconnected.
	old := h
	v.pause(host.ID, old, time.Hour, func(int64, string) { t.Error("unexpected expiry") })
	v.sendOnline(room.ID)
	if read(gWS, "room:online")["playback"] != nil || read(oldWS, "room:online")["playback"] != nil {
		t.Fatal("stale playback after disconnect")
	}
	if v.setOnline(room.ID, host.ID, old, &onlinePlayback{Host: host.ID, RoomVideo: true}) {
		t.Fatal("disconnected publisher restarted video")
	}
	h, hWS = dial(host.ID)
	if v.resume(room.ID, host.ID, h) != "ok" || v.resume(room.ID, host.ID, old) != "elsewhere" {
		t.Fatal("only the current connection may resume")
	}
	a.controlOnline(h, host, msg)
	read(hWS, "room:online")
	read(gWS, "room:online")
	read(oldWS, "room:online")
	v.pause(host.ID, old, time.Hour, func(int64, string) { t.Error("stale timer") })
	if v.setOnline(room.ID, host.ID, old, nil) || v.room(room.ID).online == nil {
		t.Fatal("superseded connection interrupted current video")
	}
	v.changePermissions(room.ID, host.ID, 3)
	if v.room(room.ID).online != nil {
		t.Fatal("revocation")
	}
	a.controlOnline(h, host, msg)
	read(hWS, "room:online:denied")
}

func TestRoomVideoPublishDisconnectRace(t *testing.T) {
	v := newVoiceManager()
	for i := 0; i < 50; i++ {
		host := realtime.NewConn(1, "session", nil)
		v.joinWithVideo(9, 1, host, "p2p", false, false, 7, true)
		done := make(chan struct{})
		go func() {
			defer close(done)
			v.setOnline(9, 1, host, &onlinePlayback{Host: 1, RoomVideo: true, Audio: true,
				Resource: "sync:vkv:video-1_2", Playing: true, updated: time.Now()})
		}()
		v.pause(1, host, time.Hour, func(int64, string) { t.Error("unexpected expiry") })
		<-done
		if v.room(9).online != nil || v.participant(9, 1).conn != nil {
			t.Fatal("a racing publication survived host disconnect")
		}
		v.leave(9, 1)
	}
}
