package main

import (
	"testing"
	"time"

	"sozvon/server/internal/realtime"
)

func TestCallResumeBeforeOldSocketCloses(t *testing.T) {
	manager := newCallManager()
	old := realtime.NewConn(7, "desktop", nil)
	next := realtime.NewConn(7, "desktop", nil)
	manager.create("test", 7, old)
	if got := manager.resume("test", 7, next); got != "ok" {
		t.Fatalf("same device returned before TCP timeout: %s", got)
	}
	if manager.resume("test", 7, old) != "elsewhere" {
		t.Fatal("late packet moved the call back to the old socket")
	}
	if _, paused := manager.pause(old, time.Hour, func(string, int64, int) {}); paused {
		t.Fatal("late socket close paused the restored call")
	}
}

func TestCallReconnectFollowsAnsweringDevice(t *testing.T) {
	manager := newCallManager()
	old := realtime.NewConn(7, "desktop", nil)
	idle := realtime.NewConn(7, "browser", nil)
	next := realtime.NewConn(7, "desktop", nil)
	manager.create("test", 7, old)
	expired := make(chan int, 1)
	timeout := func(_ string, _ int64, remaining int) { expired <- remaining }
	if _, ok := manager.pause(idle, time.Hour, timeout); ok {
		t.Fatal("idle device interrupted an active call")
	}
	if _, ok := manager.pause(old, time.Hour, timeout); !ok {
		t.Fatal("lost the active device's reconnect window")
	}
	if got := manager.resume("test", 7, idle); got != "elsewhere" {
		t.Fatalf("unrelated device resumed call: %s", got)
	}
	if got := manager.resume("test", 7, next); got != "ok" {
		t.Fatalf("resume: %s", got)
	}
	if _, ok := manager.pause(old, time.Hour, timeout); ok {
		t.Fatal("old connection paused the new one")
	}
	app := &server{calls: manager, hub: realtime.NewHub()}
	app.leaveCall("test", 7, old, "hangup")
	if !manager.busy(7) {
		t.Fatal("stale hangup ended the call")
	}
	if _, ok := manager.pause(next, 0, timeout); !ok {
		t.Fatal("second pause failed")
	}
	select {
	case remaining := <-expired:
		if remaining != 0 {
			t.Fatal("wrong number of members")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("disconnected device remained in call")
	}
	if got := manager.resume("test", 7, next); got != "missing" {
		t.Fatalf("expired session resumed: %s", got)
	}
}
