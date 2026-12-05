package main

import (
	"testing"

	"sozvon/server/internal/realtime"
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
	manager.join(42, 7, conn, "p2p", false, false)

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
	manager.join(42, 7, conn, "p2p", false, false)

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
