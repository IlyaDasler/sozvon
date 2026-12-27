package main

import (
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

// Баннеры и обои чата — публичные картинки, как в Node.
// Go-загрузки баннеров исторически лежат в avatars, старые Node-баннеры — в banners,
// поэтому раздача проверяет оба места. Обои всегда лежат в wallpapers.

const maxWallpaperBytes = 3 << 20

var (
	mediaFile = regexp.MustCompile(`^[a-f0-9]{32}\.(webp|gif|png|jpg)$`)
	mediaID   = regexp.MustCompile(`^[a-f0-9]{32}$`)
)

func imageContentType(file string) string {
	switch strings.ToLower(filepath.Ext(file)) {
	case ".webp":
		return "image/webp"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	}
	return ""
}

func (a *server) serveImageFrom(w http.ResponseWriter, r *http.Request, mediaDir, name string) {
	handle, err := openRegularMediaFile(a.cfg.DataDir, mediaDir, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer handle.Close()
	contentType := imageContentType(name)
	if contentType == "" || mediaDir == "avatars" {
		head := make([]byte, 512)
		count, _ := handle.Read(head)
		_, _ = handle.Seek(0, io.SeekStart)
		// Profile banners use opaque .webp storage names even for animated GIFs.
		if ext := imageExtension(head[:count]); ext != "" {
			contentType = imageContentType("banner" + ext)
		} else if contentType == "" {
			http.NotFound(w, r)
			return
		}
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	_, _ = io.Copy(w, handle)
}

func (a *server) serveBanner(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if mediaID.MatchString(name) {
		a.serveImageFrom(w, r, "avatars", name+".webp")
		return
	}
	if mediaFile.MatchString(name) {
		a.serveImageFrom(w, r, "banners", name)
		return
	}
	http.NotFound(w, r)
}

func (a *server) serveWallpaper(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if !mediaFile.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	a.serveImageFrom(w, r, "wallpapers", name)
}

func imageExtension(body []byte) string {
	switch http.DetectContentType(body) {
	case "image/webp":
		return ".webp"
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	default:
		return ""
	}
}

func (a *server) contactWallpaper(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный собеседник").write(w)
		return
	}
	if !a.requireDMPeer(w, peerID, user.ID, "Этого человека нет в друзьях") {
		return
	}
	old, err := a.store.ChatWallpaperOf(user.ID, peerID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	removeOld := func() {
		if mediaFile.MatchString(old) {
			if err := removePrivateFile(filepath.Join(a.cfg.DataDir, "wallpapers", old)); err != nil {
				slog.Warn("chat wallpaper cleanup failed", "error", err)
			}
		}
	}
	if r.Method == http.MethodDelete {
		if err := a.store.SetChatWallpaper(user.ID, peerID, nil); err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		removeOld()
		notify := map[string]any{"type": "chat:wallpaper", "userId": user.ID, "peerId": peerID, "url": nil, "by": user.ID}
		a.hub.Send(peerID, notify)
		self := map[string]any{"type": "chat:wallpaper", "userId": peerID, "peerId": user.ID, "url": nil, "by": user.ID}
		a.hub.Send(user.ID, self)
		writeJSON(w, http.StatusOK, map[string]any{"url": nil})
		return
	}
	body, ok := readLimited(w, r, maxWallpaperBytes)
	if !ok {
		return
	}
	ext := imageExtension(body)
	if ext == "" {
		fail(http.StatusBadRequest, "Нужна картинка PNG, JPEG, WebP или GIF").write(w)
		return
	}
	dir := filepath.Join(a.cfg.DataDir, "wallpapers")
	if err := ensurePrivateDir(dir); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	name := auth.RandomID(16) + ext
	if err := writePrivateFile(filepath.Join(dir, name), body); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if err := a.store.SetChatWallpaper(user.ID, peerID, &name); err != nil {
		if cleanupErr := removePrivateFile(filepath.Join(dir, name)); cleanupErr != nil {
			slog.Warn("new chat wallpaper cleanup failed", "error", cleanupErr)
		}
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	removeOld()
	url := "/api/wallpapers/" + name
	notify := map[string]any{"type": "chat:wallpaper", "userId": user.ID, "peerId": peerID, "url": url, "by": user.ID}
	a.hub.Send(peerID, notify)
	self := map[string]any{"type": "chat:wallpaper", "userId": peerID, "peerId": user.ID, "url": url, "by": user.ID}
	a.hub.Send(user.ID, self)
	writeJSON(w, http.StatusOK, map[string]any{"url": url})
}
