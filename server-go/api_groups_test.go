package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/config"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestDeleteHubEmojiAcceptsIDAndRemovesMedia(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("emoji-delete-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Emoji delete", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const mediaID = "abcdef0123456789abcdef0123456789"
	if err := st.AddHubEmoji(hub.ID, "custom", mediaID, owner.ID); err != nil {
		t.Fatal(err)
	}
	stored, err := st.HubByID(hub.ID)
	if err != nil || len(stored.Emojis) != 1 {
		t.Fatalf("hub emoji setup failed: emojis=%v err=%v", stored, err)
	}
	app := &server{store: st, cfg: config.Config{DataDir: root}, hub: realtime.NewHub()}
	if err := os.MkdirAll(app.mediaDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	mediaPath := filepath.Join(app.mediaDir(), mediaID+".webp")
	if err := os.WriteFile(mediaPath, []byte("webp"), 0o600); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodDelete, "/api/hubs/emoji/emojis/id", nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", strconv.FormatInt(hub.ID, 10))
	route.URLParams.Add("name", strconv.FormatInt(stored.Emojis[0].ID, 10))
	ctx := context.WithValue(request.Context(), userKey, owner)
	request = request.WithContext(context.WithValue(ctx, chi.RouteCtxKey, route))
	response := httptest.NewRecorder()
	app.hubEmoji(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("delete status = %d, want 200: %s", response.Code, response.Body.String())
	}
	updated, err := st.HubByID(hub.ID)
	if err != nil || len(updated.Emojis) != 0 {
		t.Fatalf("emoji remained after delete: emojis=%v err=%v", updated.Emojis, err)
	}
	if _, err := os.Stat(mediaPath); !os.IsNotExist(err) {
		t.Fatalf("emoji media should be removed, stat err=%v", err)
	}
}

func TestDeleteHubEmojiStillRejectsInvalidLegacyName(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("emoji-delete-invalid", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Emoji invalid", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, cfg: config.Config{DataDir: root}, hub: realtime.NewHub()}
	request := httptest.NewRequest(http.MethodDelete, "/api/hubs/emoji/emojis/invalid", nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", strconv.FormatInt(hub.ID, 10))
	route.URLParams.Add("name", "invalid!")
	ctx := context.WithValue(request.Context(), userKey, owner)
	request = request.WithContext(context.WithValue(ctx, chi.RouteCtxKey, route))
	response := httptest.NewRecorder()
	app.hubEmoji(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("invalid legacy delete status = %d, want 400: %s", response.Code, response.Body.String())
	}
}
