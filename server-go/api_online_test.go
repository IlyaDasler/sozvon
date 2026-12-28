package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	"strings"
	"testing"
	"time"

	"sozvon/server/internal/realtime"
)

func TestRoomCardScope(t *testing.T) {
	makeCover := func(w int) string {
		var b bytes.Buffer
		if err := jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, w, 64)), nil); err != nil {
			t.Fatal(err)
		}
		return base64.StdEncoding.EncodeToString(b.Bytes())
	}
	cover := makeCover(128)
	fields := map[string]any{"title": "Thunder", "artist": "Imagine Dragons", "album": "Evolve", "url": "https://private/"}
	p := onlinePlayback{Host: 1, Resource: "sync:zv:artist/888840", Track: "14", Audio: true, updated: time.Now()}
	for _, bad := range []string{"https://example.org/a", "/9j/bad", makeCover(161), strings.Repeat("x", 16385)} {
		p.readCard(map[string]any{"cover": bad})
		if p.Cover != "" {
			t.Fatal("invalid image accepted")
		}
	}
	for _, bad := range []string{"https://example.org/a", "token=secret", "a@b", "<img>", "a\n", "\u202e", strings.Repeat("ю", 97)} {
		if displayLabel(bad) != "" {
			t.Fatal("unsafe label")
		}
	}
	packet := map[string]any{"cover": cover, "card": fields}
	var other onlinePlayback
	other.readCard(packet)
	if other.Card != nil || other.Cover != "" {
		t.Fatal("non music")
	}
	p.readCard(packet)
	if p.Card == nil || *p.Card != (trackCard{"Thunder", "Imagine Dragons", "Evolve"}) || p.Cover != cover {
		t.Fatal("card dropped")
	}
	v := newVoiceManager()
	h := realtime.NewConn(1, "a", nil)
	v.join(5, 1, h, "p2p", false, false, 3)
	if !v.setOnline(5, 1, h, &p) {
		t.Fatal("start")
	}
	next := p
	next.Card = nil
	next.Cover = ""
	if !v.setOnline(5, 1, h, &next) || next.Cover != cover || next.Card == nil {
		t.Fatal("lost while paused")
	}
	for _, different := range []onlinePlayback{{Track: "15", Resource: p.Resource}, {Track: p.Track, Resource: "sync:ya:album/3"}} {
		different.Audio = true
		different.Host = 1
		if !v.setOnline(5, 1, h, &p) || !v.setOnline(5, 1, h, &different) || different.Card != nil || different.Cover != "" {
			t.Fatal("stale card")
		}
	}
}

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

func TestSharedPlayers(t *testing.T) {
	for _, key := range []string{"sync:web:https://media.example.org/episodes/1/", "sync:ya:artist/431935", "sync:vk:music/playlist/-500_12", "sync:zv:artist/1975841/tracks", "sync:vkv:live-219125124_456240269", "film:https://example.com/song.mp3"} {
		if !validPlayback("", key, 12000, true) || !validPlayback("", key, 12000, false) || validPlayback("", key, -1, false) || validPlayback("synthetic01", key, 12000, true) {
			t.Fatal(key)
		}
	}
	for _, key := range []string{"sync:web:https://server.internal/page", "sync:web:https://example.org/login", "sync:web:https://example.org/watch?token=x", "sync:web:https://127.0.0.1/a", "sync:a", "sync:vk:music/playlist/-500_12_private", "sync:https://example.com/", "sync:ya:artist/1?token=abc", "sync:sync:zv:track/1"} {
		if validPlayback("", key, 500, true) {
			t.Fatal(key)
		}
	}
}
func TestOnlineTrackIsScopedToService(t *testing.T) {
	for _, resource := range []string{"sync:ya:album/1", "sync:zv:playlist/8", "sync:vk:music/playlist/-1_5"} {
		id, other := "123", "-17_456"
		if resource == "sync:vk:music/playlist/-1_5" {
			id, other = other, id
		}
		if !validOnlineTrack(resource, id) || !validOnlineTrack(resource, "") {
			t.Fatal(resource)
		}
		for _, bad := range []string{other, id + "_key", id + "?token=1", "https://example.org/", "123456789012345678901", "1\n"} {
			if validOnlineTrack(resource, bad) {
				t.Fatal(resource, bad)
			}
		}
	}
	for _, resource := range []string{"", "sync:web:https://example.org/page", "sync:vkv:clip1_2", "ya:track/1", "film:https://example.org/video.mp4"} {
		if validOnlineTrack(resource, "1") {
			t.Fatal(resource)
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

func TestRoomTransportScope(t *testing.T) {
	v := newVoiceManager()
	h, l := realtime.NewConn(1, "h", nil), realtime.NewConn(2, "l", nil)
	v.join(9, 1, h, "p2p", false, false, 3)
	v.join(9, 2, l, "p2p", false, false, 1)
	const src = "sync:vk:music/playlist/-5_4"
	p := &onlinePlayback{Host: 1, Resource: src, Track: "-5_8", Playing: true, updated: time.Now()}
	if !v.setOnline(9, 1, h, p) {
		t.Fatal("host")
	}
	r := v.room(9)
	if !r.allowTransport(2, 1, l, false, false, src, "", p.Track) ||
		r.allowTransport(2, 1, h, false, false, src, "", p.Track) ||
		r.allowTransport(2, 1, l, false, false, src, "", "-5_9") ||
		r.allowTransport(2, 1, l, true, false, src, "", p.Track) ||
		r.allowTransport(3, 1, l, false, false, src, "", p.Track) {
		t.Fatal("bad transport scope")
	}
	if !r.allowPick(2, 1, l, src, p.Track, "-5_9") ||
		r.allowPick(2, 1, h, src, p.Track, "-5_9") ||
		r.allowPick(3, 1, l, src, p.Track, "-5_9") ||
		r.allowPick(2, 1, l, src, "-5_3", "-5_9") ||
		r.allowPick(2, 1, l, src, p.Track, "42") ||
		r.allowPick(2, 1, l, src, p.Track, p.Track) ||
		r.allowPick(2, 1, l, src, p.Track, "https://example.org") {
		t.Fatal("wrong room, track or service for selection")
	}
	p.updated = time.Now().Add(-time.Minute)
	if r.allowPick(2, 1, l, src, p.Track, "-5_9") {
		t.Fatal("expired selection")
	}
	if r.allowTransport(2, 1, l, false, false, src, "", p.Track) {
		t.Fatal("expired")
	}
	r.parts[1].music = true
	r.parts[1].musicPaused = true
	if !r.allowTransport(2, 1, l, true, true, "", "", "") || r.allowTransport(2, 1, l, true, true, src, "", "") {
		t.Fatal("local")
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
