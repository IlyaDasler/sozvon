package livekit

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestRoomVideoPermissions(t *testing.T) {
	applied := make(chan []any, 1)
	ws := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var data struct {
			Permission struct {
				Sources []any `json:"canPublishSources"`
			} `json:"permission"`
		}
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			w.WriteHeader(400)
			return
		}
		applied <- data.Permission.Sources
		w.WriteHeader(200)
	}))
	defer ws.Close()
	o := Options{URL: "wss://lk", APIURL: ws.URL, Key: "fixture", Secret: "test"}
	for _, speak := range []bool{false, true} {
		for _, video := range []bool{false, true} {
			token := o.JoinGrant(1, 2, "test", speak, video)["token"].(string)
			grant := DecodeUnverified(token)["video"].(map[string]any)["canPublishSources"].([]any)
			if err := o.UpdateSources(1, 2, speak, video); err != nil {
				t.Fatal(err)
			}
			update := <-applied
			if slices.Contains(grant, any("unknown")) != (speak && video) || slices.Contains(update, any("UNKNOWN")) != (speak && video) ||
				slices.Contains(grant, any("camera")) != video || slices.Contains(update, any("SCREEN_SHARE")) != video ||
				slices.Contains(grant, any("microphone")) != speak {
				t.Fatal("bad permissions", grant, update)
			}
		}
	}
}
