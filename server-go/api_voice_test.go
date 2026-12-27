package main

import (
	"testing"
	"time"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestVoiceParticipantsStableOrder(t *testing.T) {
	v := newVoiceManager()
	// Разный joinedAt и разный порядок в map: список должен идти по времени входа.
	v.rooms[7] = &voiceRoom{media: "p2p", startedAt: 1, parts: map[int64]*voiceParticipant{
		30: {joinedAt: 3000},
		10: {joinedAt: 1000},
		20: {joinedAt: 2000},
	}}
	got := v.participants(7)
	if len(got) != 3 {
		t.Fatalf("участников %d, ждали 3", len(got))
	}
	want := []int64{10, 20, 30}
	for i, id := range want {
		if got[i]["userId"] != id {
			t.Fatalf("порядок: got %v, want %v", []any{got[0]["userId"], got[1]["userId"], got[2]["userId"]}, want)
		}
	}
}

func TestVoiceParticipantsEmpty(t *testing.T) {
	v := newVoiceManager()
	if len(v.participants(1)) != 0 {
		t.Fatal("в пустой комнате не должно быть участников")
	}
}

func TestVoiceParticipantReturnsDetachedSnapshot(t *testing.T) {
	manager := newVoiceManager()
	conn := &realtime.Conn{UserID: 7}
	manager.join(42, 7, conn, "p2p", false, false, 31)

	snapshot := manager.participant(42, 7)
	if snapshot == nil || snapshot.conn != conn {
		t.Fatal("participant snapshot did not include the current connection")
	}
	snapshot.conn = nil
	snapshot.screen = true

	current := manager.participant(42, 7)
	if current == nil || current.conn != conn || current.screen {
		t.Fatal("mutating a participant snapshot changed manager state")
	}
}

func TestVoicePreviewChecksAndUpdatesUnderManagerLock(t *testing.T) {
	manager := newVoiceManager()
	conn := &realtime.Conn{UserID: 7}
	otherConn := &realtime.Conn{UserID: 8}
	manager.join(42, 7, conn, "p2p", false, false, 31)

	if manager.setPreview(42, 7, conn, "image") {
		t.Fatal("preview was accepted before screen sharing started")
	}
	manager.mu.Lock()
	manager.rooms[42].parts[7].screen = true
	manager.mu.Unlock()
	if manager.setPreview(42, 7, otherConn, "image") {
		t.Fatal("preview was accepted from a stale connection")
	}
	if !manager.setPreview(42, 7, conn, "image") {
		t.Fatal("active screen share preview was rejected")
	}
	if got, ok := manager.preview(42, 7); !ok || got != "image" {
		t.Fatalf("preview() = (%q, %v), want image,true", got, ok)
	}
	manager.mu.Lock()
	manager.rooms[42].parts[7].screen = false
	manager.mu.Unlock()
	if _, ok := manager.preview(42, 7); ok {
		t.Fatal("preview remained visible after screen sharing stopped")
	}
}

func TestVoiceExpiryWaitsForMediaCleanup(t *testing.T) {
	v := newVoiceManager()
	guest := &realtime.Conn{UserID: 7}
	v.join(42, 7, guest, "sfu", false, false, 31)
	v.join(42, 8, &realtime.Conn{UserID: 8}, "sfu", false, false, 31)
	done := make(chan struct{})
	v.pause(7, guest, 0, func(roomID int64, media string) {
		defer close(done)
		if roomID != 42 || media != "sfu" || v.roomOf(7) != 0 || v.roomOf(8) != 42 {
			t.Error("expired the wrong media session")
		}
		if lock := v.transition(7); lock.TryLock() {
			lock.Unlock()
			t.Error("new connection could race media cleanup")
		}
		if lock := v.transition(8); !lock.TryLock() {
			t.Error("other participant blocked")
		} else {
			lock.Unlock()
		}
	})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("voice expiry did not run")
	}
}

func TestVoiceResumeCannotReplaceAnotherDevice(t *testing.T) {
	v := newVoiceManager()
	owner := realtime.NewConn(7, "desktop", nil)
	spare := realtime.NewConn(7, "web", nil)
	v.join(42, 7, owner, "sfu", false, false, 31)
	defer v.leave(42, 7)
	v.pause(7, owner, time.Hour, func(int64, string) { t.Error("unexpected expiry") })
	if v.resume(42, 7, spare) != "elsewhere" {
		t.Fatal("automatic resume transferred the conversation to another device")
	}
	if part := v.participant(42, 7); part.conn != nil || part.timer == nil {
		t.Fatal("rejected resume changed the pending connection")
	}
	if v.resume(43, 7, spare) != "elsewhere" || v.resume(42, 7, owner) != "ok" {
		t.Fatal("late reconnect should not trigger an automatic join on the spare device")
	}
	if v.resume(42, 7, spare) != "elsewhere" || v.participant(42, 7).conn != owner {
		t.Fatal("active conversation was moved")
	}
	next := realtime.NewConn(7, "desktop", nil)
	if v.resume(42, 7, next) != "ok" || v.resume(42, 7, owner) != "elsewhere" {
		t.Fatal("old connection overtook a newer one")
	}
	v.leave(42, 7)
	if v.resume(42, 7, owner) != "missing" {
		t.Fatal("rejoin should be allowed after expiry")
	}
}

func TestVoiceLateStateAndReconnect(t *testing.T) {
	v := newVoiceManager()
	first := &realtime.Conn{UserID: 7}
	next := &realtime.Conn{UserID: 7}
	v.join(42, 7, first, "sfu", false, false, 31)
	v.pause(7, first, time.Hour, func(int64, string) { t.Error("unexpected expiry") })
	if v.resume(42, 7, next) != "ok" {
		t.Fatal("resume failed")
	}
	if v.updateState(42, 7, first, map[string]any{"screen": true}) {
		t.Fatal("stale connection changed state")
	}
	v.leave(42, 7)
	if v.updateState(42, 7, next, map[string]any{"screen": true}) {
		t.Fatal("state accepted after leave")
	}
}

func TestVoiceRestrictionsFollowMembership(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("voice-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	guest, err := st.CreateUser("voice-guest", "", "Guest", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Voice", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMemberWithRooms(hub.ID, guest.ID, 0); err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Chat", "voice", false, true, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	a := &server{store: st, voice: newVoiceManager(), hub: realtime.NewHub(), calls: newCallManager()}
	conn := &realtime.Conn{UserID: guest.ID}
	msg := map[string]any{"roomId": float64(room.ID)}
	a.roomJoin(conn, guest, msg)
	if a.voice.roomOf(guest.ID) != room.ID {
		t.Fatal("room join failed")
	}
	if err := st.UpdateRoomDefaultPerms(room.ID, 1); err != nil {
		t.Fatal(err)
	}
	a.refreshVoicePermissions(room.ID)
	a.roomState(conn, guest, map[string]any{"roomId": float64(room.ID), "muted": false, "screen": true, "video": true})
	state := a.voice.participant(room.ID, guest.ID)
	if state == nil || !state.muted || state.video || state.screen {
		t.Fatal("voice state inconsistent with role")
	}
	if perms, reason := a.voicePermissions(room.ID, owner.ID); reason != "" || perms&7 != 7 {
		t.Fatal("owner lost rights")
	}
	a.voice.pause(guest.ID, conn, time.Hour, func(int64, string) { t.Error("unexpected expiry") })
	if err := st.SetRoomTimeout(room.ID, guest.ID, 60); err != nil {
		t.Fatal(err)
	}
	a.roomResume(conn, guest, msg)
	if a.voice.roomOf(guest.ID) != 0 {
		t.Fatal("user with timeout resumed")
	}
	a.roomJoin(conn, guest, msg)
	if a.voice.roomOf(guest.ID) != 0 {
		t.Fatal("user with timeout joined")
	}
	if err := st.ClearRoomTimeout(room.ID, guest.ID); err != nil {
		t.Fatal(err)
	}
	a.roomJoin(conn, guest, msg)
	if a.voice.roomOf(guest.ID) != room.ID {
		t.Fatal("cleared timeout still blocks join")
	}
	a.disconnectHubVoice(hub.ID+1, guest.ID, "banned")
	if a.voice.roomOf(guest.ID) != room.ID {
		t.Fatal("another channel affected current voice")
	}
	a.disconnectHubVoice(hub.ID, guest.ID, "banned")
	if a.voice.roomOf(guest.ID) != 0 {
		t.Fatal("channel removal left voice active")
	}
}
