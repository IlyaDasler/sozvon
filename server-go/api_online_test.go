package main

import (
	"testing"
	"time"

	"sozvon/server/internal/realtime"
)

func TestOnlineVoiceSession(t *testing.T) {
	v := newVoiceManager()
	host := realtime.NewConn(1, "a", nil)
	listener := realtime.NewConn(2, "b", nil)
	v.join(5, 1, host, "p2p", false, false, 3)
	v.join(5, 2, listener, "p2p", false, false, 3)
	next := &onlinePlayback{Host: 1, Video: "synthetic01", Playing: true, updated: time.Now()}
	if v.setOnline(5, 1, realtime.NewConn(1, "a", nil), next) || v.setOnline(9, 1, host, next) {
		t.Fatal("unrelated connection")
	}
	if !v.setOnline(5, 1, host, next) {
		t.Fatal("start")
	}
	if v.setOnline(5, 2, listener, nil) || v.setOnline(5, 2, listener, &onlinePlayback{Host: 2, updated: time.Now()}) {
		t.Fatal("another host took over")
	}
	v.changePermissions(5, 1, 1)
	if v.room(5).online != nil || v.setOnline(5, 1, host, next) {
		t.Fatal("revocation")
	}
	v.changePermissions(5, 1, 3)
	if !v.setOnline(5, 1, host, next) {
		t.Fatal("resume")
	}
	v.leave(5, 1)
	if v.room(5).online != nil {
		t.Fatal("retained after leave")
	}
	for _, bad := range []string{"", "https://bad", "foo?bar=baz", "abc/defghij"} {
		if publicVideo.MatchString(bad) {
			t.Fatal("invalid provider id")
		}
	}
}
