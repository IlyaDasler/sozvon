package main

import (
	"testing"
	"time"

	"sozvon/server/internal/realtime"
)

func TestOnlineResource(t *testing.T) {
	for _, resource := range []string{"vkv:live-219125124_456240269", "vkv:video5_2", "ya:artist/431935", "zv:artist/1975841/tracks", "vk:music/playlist/-500_12", "ya:playlists/12345678-2222-aaaa-bbbb-222222222222"} {
		if !validPlayback("", resource, 0, false) || validPlayback("synthetic01", resource, 0, false) || validPlayback("", resource, 0, true) || validPlayback("", resource, 1, false) {
			t.Fatal(resource)
		}
	}
	for _, bad := range []string{"vkv:video-1_2?hash=secret", "vkv:live01_2", "https://example.org", "ya:users/secret/playlists/3", "vk:music/playlist/-5_1_key", "zv:track/1?auth=x", "ya:artist/42/../tracks", "vk:artist/name#secret", "ya:playlists/lk.123", ""} {
		if validPlayback("", bad, 0, false) {
			t.Fatal(bad)
		}
	}
}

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

func TestFilmTransport(t *testing.T) {
	path := "film:https://cdn.example.org/show/part_1.mp4"
	if !validPlayback("", path, 2000, true) || !validPlayback("", path, 0, false) {
		t.Fatal("public film")
	}
	for _, input := range []string{path + "?key=private", "film:https://user@cdn.example.org/movie.mp4", "film:https://127.0.0.1/a.mp4", "film:https://example.org/../a.mp4", "film:https://example.org/page.html"} {
		if validPlayback("", input, 0, false) {
			t.Fatal("bad film resource")
		}
	}
	if validPlayback("abcdefghijk", path, 0, true) || validPlayback("", path, -1, true) {
		t.Fatal("invalid transport")
	}
}
