package main

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/config"
	"sozvon/server/internal/store"
)

func TestProfileGIFServedFromLegacyWebPName(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "avatars"), 0700); err != nil {
		t.Fatal(err)
	}
	name := "12345678901234567890123456789012.webp"
	content := []byte("GIF89a\x01\x00\x01\x00")
	if err := os.WriteFile(filepath.Join(root, "avatars", name), content, 0600); err != nil {
		t.Fatal(err)
	}
	app := &server{cfg: config.Config{DataDir: root}}
	resp := httptest.NewRecorder()
	app.serveImageFrom(resp, httptest.NewRequest(http.MethodGet, "/", nil), "avatars", name)
	if resp.Code != 200 || resp.Header().Get("Content-Type") != "image/gif" || !bytes.Equal(resp.Body.Bytes(), content) {
		t.Fatalf("profile GIF changed: %d %q", resp.Code, resp.Header().Get("Content-Type"))
	}
}

func TestHubCoverIsIndependentFromIcon(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("cover-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Cover", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetHubIcon(hub.ID, "existing"); err != nil {
		t.Fatal(err)
	}
	if err := st.SetHubCover(hub.ID, "landscape"); err != nil {
		t.Fatal(err)
	}
	got, err := st.HubByID(hub.ID)
	if err != nil || got.Cover != "landscape" || got.Icon != "existing" {
		t.Fatalf("cover update: %v, %v", got, err)
	}
	if err := st.SetHubCover(hub.ID, ""); err != nil {
		t.Fatal(err)
	}
	got, err = st.HubByID(hub.ID)
	if err != nil || got.Icon != "existing" || got.Cover != "" {
		t.Fatalf("cover removal: %v, %v", got, err)
	}
}

func TestPrivateMediaStorageTightensDirectoryAndCreatesExclusivePrivateFiles(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX permission bits are not enforced on Windows")
	}
	dir := filepath.Join(t.TempDir(), "avatars")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := ensurePrivateDir(dir); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o700 {
		t.Fatalf("media directory permissions = %04o, want 0700", mode)
	}

	path := filepath.Join(dir, "private.webp")
	if err := writePrivateFile(path, []byte("webp")); err != nil {
		t.Fatal(err)
	}
	info, err = os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("media file permissions = %04o, want 0600", mode)
	}
	if err := writePrivateFile(path, []byte("overwrite")); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("exclusive create error = %v, want file-exists", err)
	}
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "webp" {
		t.Fatalf("existing media was overwritten: %q", body)
	}
}

func TestPrivateMediaStorageAllowsReadOnlyBackupGroupWhenEnabled(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX group modes are not modeled on Windows")
	}
	t.Setenv("SOZVON_BACKUP_READ_GROUP", "1")
	dir := filepath.Join(t.TempDir(), "avatars")
	if err := ensurePrivateDir(dir); err != nil {
		t.Fatal(err)
	}
	dirInfo, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if dirInfo.Mode().Perm() != 0o750 || dirInfo.Mode()&os.ModeSetgid == 0 {
		t.Fatalf("media directory mode = %v, want setgid 0750", dirInfo.Mode())
	}
	file := filepath.Join(dir, "avatar.webp")
	if err := writePrivateFile(file, []byte("webp")); err != nil {
		t.Fatal(err)
	}
	fileInfo, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if got := fileInfo.Mode().Perm(); got != 0o640 {
		t.Fatalf("media file mode = %04o, want 0640", got)
	}
}

func TestEnsurePrivateDirRejectsSymlinkWithoutTouchingTarget(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks requires Windows developer mode or elevated privileges")
	}
	root := t.TempDir()
	target := filepath.Join(root, "outside")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "avatars")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if err := ensurePrivateDir(link); err == nil {
		t.Fatal("ensurePrivateDir accepted a symlink")
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o755 {
		t.Fatalf("symlink target permissions changed to %04o, want 0755", mode)
	}
}

func TestHubIconRouteRejectsUnsafeStoredPath(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("unsafe-hub-icon", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Unsafe icon", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetHubIcon(hub.ID, "../secret"); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(root, "secret.webp")
	if err := os.WriteFile(secret, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}

	app := &server{store: st, cfg: config.Config{DataDir: root}}
	request := httptest.NewRequest(http.MethodGet, "/api/hubs/"+strconv.FormatInt(hub.ID, 10)+"/icon", nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", strconv.FormatInt(hub.ID, 10))
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, route))
	response := httptest.NewRecorder()
	app.serveHubIcon(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("unsafe stored icon status = %d, want 404", response.Code)
	}
	if body := response.Body.String(); body == "private" {
		t.Fatal("route served a file outside the media directory")
	}
}

func TestHubIconRouteRejectsSymlinkedFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks requires Windows developer mode or elevated privileges")
	}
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
	owner, err := st.CreateUser("symlink-hub-icon-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Symlink icon", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const iconID = "0123456789abcdef0123456789abcdef"
	if err := st.SetHubIcon(hub.ID, iconID); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "avatars"), 0o700); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(root, "secret.txt")
	if err := os.WriteFile(secret, []byte("private server data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, filepath.Join(dataDir, "avatars", iconID+".webp")); err != nil {
		t.Fatal(err)
	}

	app := &server{store: st, cfg: config.Config{DataDir: dataDir}}
	request := httptest.NewRequest(http.MethodGet, "/api/hubs/"+strconv.FormatInt(hub.ID, 10)+"/icon", nil)
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("id", strconv.FormatInt(hub.ID, 10))
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx))
	response := httptest.NewRecorder()
	app.serveHubIcon(response, request)
	if response.Code != http.StatusNotFound || response.Body.String() == "private server data" {
		t.Fatalf("symlink icon response = %d %q, want 404 without target contents", response.Code, response.Body.String())
	}

	const validIconID = "fedcba9876543210fedcba9876543210"
	if err := st.SetHubIcon(hub.ID, validIconID); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "avatars", validIconID+".webp"), []byte("webp image"), 0o600); err != nil {
		t.Fatal(err)
	}
	request = httptest.NewRequest(http.MethodGet, "/api/hubs/"+strconv.FormatInt(hub.ID, 10)+"/icon", nil)
	routeCtx = chi.NewRouteContext()
	routeCtx.URLParams.Add("id", strconv.FormatInt(hub.ID, 10))
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx))
	response = httptest.NewRecorder()
	app.serveHubIcon(response, request)
	if response.Code != http.StatusOK || response.Body.String() != "webp image" || response.Header().Get("Content-Type") != "image/webp" {
		t.Fatalf("regular icon response = %d %q %q, want 200 webp image", response.Code, response.Body.String(), response.Header().Get("Content-Type"))
	}
}

func TestAvatarReplacementDatabaseFailurePreservesCurrentMedia(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("avatar-media-db-failure", "", "Avatar Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	const oldID = "0123456789abcdef0123456789abcdef"
	app := &server{store: st, cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.mediaDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	oldPath := filepath.Join(app.mediaDir(), oldID+".webp")
	if err := os.WriteFile(oldPath, []byte("current avatar"), 0o644); err != nil {
		t.Fatal(err)
	}
	user.Avatar = oldID
	request := httptest.NewRequest(http.MethodPut, "/api/me/avatar", bytes.NewReader([]byte("replacement")))
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.uploadAvatar(response, request)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("replacement status = %d, want 500", response.Code)
	}
	if _, err := os.Stat(oldPath); err != nil {
		t.Fatalf("current avatar was removed after database failure: %v", err)
	}
	entries, err := os.ReadDir(app.mediaDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != oldID+".webp" {
		t.Fatalf("failed replacement left unexpected media files: %v", entries)
	}
}

func TestAvatarDeletionDatabaseFailurePreservesCurrentMedia(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("avatar-delete-db-failure", "", "Avatar Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	const id = "fedcba9876543210fedcba9876543210"
	app := &server{store: st, cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.mediaDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(app.mediaDir(), id+".webp")
	if err := os.WriteFile(path, []byte("current avatar"), 0o644); err != nil {
		t.Fatal(err)
	}
	user.Avatar = id
	request := httptest.NewRequest(http.MethodDelete, "/api/me/avatar", nil)
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.uploadAvatar(response, request)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("deletion status = %d, want 500", response.Code)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("current avatar was removed after database failure: %v", err)
	}
}

func TestOrphanCleanupRetainsReferencedHubEmojiMedia(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("emoji-cleanup-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Emoji cleanup", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const id = "abcdef0123456789abcdef0123456789"
	if err := st.AddHubEmoji(hub.ID, "custom", id, owner.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.mediaDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(app.mediaDir(), id+".webp")
	if err := os.WriteFile(path, []byte("webp"), 0o644); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-(uploadReadTimeout + time.Minute + time.Second))
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	app.cleanupOrphanFiles()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("referenced hub emoji media was removed: %v", err)
	}
}
