package livekit

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMediaTier(t *testing.T) {
	off := Options{}
	if off.Enabled() {
		t.Fatal("без настроек LiveKit должен быть выключен")
	}
	if off.MediaFor(10) != "p2p" {
		t.Fatal("без LiveKit всегда p2p")
	}
	on := Options{URL: "wss://lk", Key: "key", Secret: "secret", MinMembers: 3}
	if !on.Enabled() {
		t.Fatal("с настройками LiveKit должен быть включён")
	}
	if on.MediaFor(2) != "p2p" || on.MediaFor(3) != "sfu" {
		t.Fatalf("порог не сработал: %s, %s", on.MediaFor(2), on.MediaFor(3))
	}
}

func TestJoinGrant(t *testing.T) {
	opts := Options{URL: "wss://lk", Key: "key", Secret: "secret", MinMembers: 3}
	grant := opts.JoinGrant(7, 42, "Аня", true, true)
	if grant == nil || grant["url"] != "wss://lk" {
		t.Fatalf("пропуск: %+v", grant)
	}
	token, _ := grant["token"].(string)
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("не JWT: %s", token)
	}
	payload := DecodeUnverified(token)
	if payload["iss"] != "key" || payload["sub"] != "42" || payload["name"] != "Аня" {
		t.Fatalf("payload: %+v", payload)
	}
	video, _ := payload["video"].(map[string]any)
	if video["room"] != "sozvon-room-7" || video["roomJoin"] != true || video["canPublish"] != true {
		t.Fatalf("video: %+v", video)
	}
	sources, _ := video["canPublishSources"].([]any)
	if len(sources) < 3 {
		t.Fatalf("источники: %+v", sources)
	}
	// Подпись должна сходиться с секретом
	mac := hmac.New(sha256.New, []byte("secret"))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) != parts[2] {
		t.Fatal("подпись не совпала")
	}
}
func TestAdminToken(t *testing.T) {
	opts := Options{URL: "wss://lk", Key: "key", Secret: "secret", MinMembers: 3}
	token := opts.adminToken("sozvon-room-5", 60)
	payload := DecodeUnverified(token)
	if payload["iss"] != "key" {
		t.Fatalf("iss: %+v", payload)
	}
	video, _ := payload["video"].(map[string]any)
	if video["roomAdmin"] != true || video["room"] != "sozvon-room-5" {
		t.Fatalf("права администратора: %+v", video)
	}
}

func TestControlRequestsDoNotFollowRedirects(t *testing.T) {
	targetHits := 0
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		targetHits++
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer origin.Close()

	opts := Options{URL: "wss://media.example", APIURL: origin.URL, Key: "key", Secret: "secret", MinMembers: 1}
	if err := opts.RemoveParticipant(7, 42); err == nil {
		t.Fatal("redirect response unexpectedly succeeded")
	}
	if _, err := opts.ListRooms(); err != nil {
		t.Fatalf("ListRooms should report the non-redirect response status, got: %v", err)
	}
	if targetHits != 0 {
		t.Fatalf("redirect target received %d requests, want none", targetHits)
	}
}
