package main

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/config"
	"sozvon/server/internal/store"
)

func TestSelfBannerURLUsesLegacyCompatibleRoute(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("legacy-banner-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const legacyBanner = "0123456789abcdef0123456789abcdef.jpg"
	if err := st.SetUserBanner(user.ID, legacyBanner); err != nil {
		t.Fatal(err)
	}
	user, err = st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}

	app := &server{store: st}
	self, err := app.self(user)
	if err != nil {
		t.Fatal(err)
	}
	if self.BannerURL == nil || *self.BannerURL != "/api/banners/"+legacyBanner {
		t.Fatalf("self banner URL = %v, want /api/banners/%s", self.BannerURL, legacyBanner)
	}

	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "banners"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "banners", legacyBanner), []byte("legacy image"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.cfg = config.Config{DataDir: root}
	request := httptest.NewRequest(http.MethodGet, "/api/banners/"+legacyBanner, nil)
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("name", legacyBanner)
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx))
	response := httptest.NewRecorder()
	app.serveBanner(response, request)
	if response.Code != http.StatusOK || response.Body.String() != "legacy image" {
		t.Fatalf("legacy banner response = %d %q, want 200 legacy image", response.Code, response.Body.String())
	}
}

func TestPublicImageRoutesRejectSymlinkedFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks requires Windows developer mode or elevated privileges")
	}
	root := t.TempDir()
	dataDir := filepath.Join(root, "data")
	secret := filepath.Join(root, "secret.txt")
	if err := os.WriteFile(secret, []byte("private server data"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"avatars", "banners", "wallpapers"} {
		if err := os.MkdirAll(filepath.Join(dataDir, dir), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	avatarName := "0123456789abcdef0123456789abcdef.webp"
	bannerName := "0123456789abcdef0123456789abcdef.jpg"
	wallpaperName := "fedcba9876543210fedcba9876543210.jpg"
	for _, path := range []string{
		filepath.Join(dataDir, "avatars", avatarName),
		filepath.Join(dataDir, "banners", bannerName),
		filepath.Join(dataDir, "wallpapers", wallpaperName),
	} {
		if err := os.Symlink(secret, path); err != nil {
			t.Fatal(err)
		}
	}
	app := &server{cfg: config.Config{DataDir: dataDir}}
	cases := []struct {
		name  string
		path  string
		serve func(http.ResponseWriter, *http.Request)
	}{
		{name: "avatar", path: "/api/avatars/" + avatarName, serve: app.serveMedia},
		{name: "legacy banner", path: "/api/banners/" + bannerName, serve: app.serveBanner},
		{name: "wallpaper", path: "/api/wallpapers/" + wallpaperName, serve: app.serveWallpaper},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, tc.path, nil)
			routeCtx := chi.NewRouteContext()
			routeCtx.URLParams.Add("name", filepath.Base(tc.path))
			request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx))
			response := httptest.NewRecorder()
			tc.serve(response, request)
			if response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), "private server data") {
				t.Fatalf("symlink response = %d %q, want 404 without target contents", response.Code, response.Body.String())
			}
		})
	}
}

func TestOpenRegularMediaFileRejectsPathsOutsideDataRoot(t *testing.T) {
	root := t.TempDir()
	dataDir := filepath.Join(root, "data")
	if err := os.MkdirAll(filepath.Join(dataDir, "avatars"), 0o700); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(root, "secret.txt")
	if err := os.WriteFile(secret, []byte("private server data"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		mediaDir string
		name     string
	}{
		{mediaDir: "..", name: "secret.txt"},
		{mediaDir: "avatars", name: "../secret.txt"},
		{mediaDir: "avatars", name: `..\\secret.txt`},
	} {
		file, err := openRegularMediaFile(dataDir, tc.mediaDir, tc.name)
		if err == nil {
			_ = file.Close()
			t.Fatalf("openRegularMediaFile(%q, %q) opened a path outside the data root", tc.mediaDir, tc.name)
		}
	}
}

func TestDeleteWallpaperKeepsOldFileWhenDatabaseUpdateFails(t *testing.T) {
	root := t.TempDir()
	dataDir := filepath.Join(root, "data")
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("wallpaper-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := st.CreateUser("wallpaper-peer", "", "Peer", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SendFriendRequest(user.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptFriendRequest(user.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	old := "0123456789abcdef0123456789abcdef.webp"
	if err := os.MkdirAll(filepath.Join(dataDir, "wallpapers"), 0o700); err != nil {
		t.Fatal(err)
	}
	oldPath := filepath.Join(dataDir, "wallpapers", old)
	if err := os.WriteFile(oldPath, []byte("old wallpaper"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := st.SetChatWallpaper(user.ID, peer.ID, &old); err != nil {
		t.Fatal(err)
	}
	// Simulate a database write failure after the existing value has been read.
	db, err := sql.Open("sqlite", "file:"+filepath.Join(root, "db", "sozvon.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TRIGGER reject_wallpaper_update BEFORE UPDATE OF wallpaper ON contacts BEGIN SELECT RAISE(ABORT, 'test failure'); END`); err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	app := &server{store: st, cfg: config.Config{DataDir: dataDir}}
	request := httptest.NewRequest("DELETE", "/api/contacts/"+strconv.FormatInt(peer.ID, 10)+"/wallpaper", nil)
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("id", strconv.FormatInt(peer.ID, 10))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx)
	request = request.WithContext(context.WithValue(ctx, userKey, user))
	response := httptest.NewRecorder()
	app.contactWallpaper(response, request)
	if response.Code != 500 {
		t.Fatalf("delete status = %d, want 500", response.Code)
	}
	if _, err := os.Stat(oldPath); err != nil {
		t.Fatalf("old wallpaper was removed despite failed database update: %v", err)
	}
	got, err := st.ChatWallpaperOf(user.ID, peer.ID)
	if err != nil || got != old {
		t.Fatalf("stored wallpaper = %q, %v; want %q", got, err, old)
	}
}
