package main

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/backupaccess"
	"sozvon/server/internal/linkpreview"
	"sozvon/server/internal/securefile"
	"sozvon/server/internal/store"
)

// Аватарки, баннеры и фоны комнат лежат рядом (как в Node) и отдаются публично по id.

const (
	maxAvatarBytes     = 5 << 20
	maxBannerBytes     = 5 << 20
	maxBackgroundBytes = 2 << 20
)

var mediaName = regexp.MustCompile(`^[a-f0-9]{32}\.webp$`)

func (a *server) mediaDir() string { return filepath.Join(a.cfg.DataDir, "avatars") }

func ensurePrivateDir(dir string) error {
	directoryMode := backupaccess.DirectoryMode()
	if err := os.MkdirAll(dir, directoryMode); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("каталог пользовательских файлов должен быть обычным каталогом")
	}
	// #nosec G302 -- private by default; the deployment opt-in grants the
	// separate backup group read/traverse access only.
	return os.Chmod(dir, directoryMode)
}

func writePrivateFile(path string, body []byte) error {
	// Random, unguessable names are created exclusively; any backup-group
	// access is read-only and enabled only by the VPS deployment.
	f, err := openPrivateFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, backupaccess.FileMode())
	if err != nil {
		return err
	}
	if _, err := f.Write(body); err != nil {
		return errors.Join(err, f.Close(), removePrivateFile(path))
	}
	if err := f.Sync(); err != nil {
		return errors.Join(err, f.Close(), removePrivateFile(path))
	}
	if err := f.Close(); err != nil {
		return errors.Join(err, removePrivateFile(path))
	}
	return nil
}

func removePrivateFile(path string) error {
	dir := filepath.Dir(path)
	name := filepath.Base(path)
	if name == "." || name == ".." || strings.ContainsAny(name, `/\\`) {
		return errors.New("invalid private file path")
	}
	root, err := openPrivateDirectory(dir)
	if err != nil {
		return err
	}
	err = root.Remove(name)
	closeErr := root.Close()
	if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	return errors.Join(err, closeErr)
}

func openPrivateDirectory(dir string) (*os.Root, error) {
	return securefile.OpenDirectory(dir)
}

func openPrivateFile(path string, flags int, mode os.FileMode) (*os.File, error) {
	name := filepath.Base(path)
	if name == "." || name == ".." || strings.ContainsAny(name, `/\\`) {
		return nil, errors.New("invalid private file path")
	}
	root, err := openPrivateDirectory(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	f, openErr := root.OpenFile(name, flags, mode)
	closeErr := root.Close()
	if openErr != nil || closeErr != nil {
		return nil, errors.Join(openErr, closeErr)
	}
	return f, nil
}

func (a *server) storeMedia(data []byte) (string, error) {
	if err := ensurePrivateDir(a.mediaDir()); err != nil {
		return "", err
	}
	id := auth.RandomID(16)
	if err := writePrivateFile(filepath.Join(a.mediaDir(), id+".webp"), data); err != nil {
		return "", err
	}
	return id, nil
}

func (a *server) removeMedia(id string) {
	if id != "" && mediaName.MatchString(id+".webp") {
		if err := removePrivateFile(filepath.Join(a.mediaDir(), id+".webp")); err != nil {
			slog.Warn("media cleanup failed", "error", err)
		}
	}
}

func mediaWriteFailed(w http.ResponseWriter) {
	fail(http.StatusInternalServerError, "Не удалось сохранить изображение").write(w)
}

// serveMedia — публичная раздача /api/avatars/<id>.webp
func (a *server) serveMedia(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if !mediaName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	file, err := openRegularMediaFile(a.cfg.DataDir, "avatars", name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	// Все сохранённые аватары/иконки — WebP; не позволяем браузеру
	// «угадать» HTML/JS по содержимому (stored XSS).
	w.Header().Set("Content-Type", "image/webp")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, file)
}

func readLimited(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		fail(http.StatusRequestEntityTooLarge, "Файл слишком большой").write(w)
		return nil, false
	}
	if len(body) == 0 {
		fail(http.StatusBadRequest, "Пустой файл").write(w)
		return nil, false
	}
	return body, true
}

func (a *server) uploadAvatar(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if r.Method == http.MethodDelete {
		old := user.Avatar
		if err := a.store.SetUserAvatar(user.ID, ""); err != nil {
			mediaWriteFailed(w)
			return
		}
		a.removeMedia(old)
		a.announceProfile(user.ID)
		self, err := a.currentSelf(user.ID)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		writeJSON(w, http.StatusOK, self)
		return
	}
	body, ok := readLimited(w, r, maxAvatarBytes)
	if !ok {
		return
	}
	id, err := a.storeMedia(body)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if err := a.store.SetUserAvatar(user.ID, id); err != nil {
		a.removeMedia(id)
		mediaWriteFailed(w)
		return
	}
	a.removeMedia(user.Avatar)
	a.announceProfile(user.ID)
	self, err := a.currentSelf(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, self)
}

func (a *server) uploadBanner(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if r.Method == http.MethodDelete {
		old := user.Banner
		if err := a.store.SetUserBanner(user.ID, ""); err != nil {
			mediaWriteFailed(w)
			return
		}
		a.removeMedia(old)
		a.announceProfile(user.ID)
		self, err := a.currentSelf(user.ID)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		writeJSON(w, http.StatusOK, self)
		return
	}
	body, ok := readLimited(w, r, maxBannerBytes)
	if !ok {
		return
	}
	if imageExtension(body) == "" {
		fail(http.StatusBadRequest, "Выберите JPG, PNG, GIF или WebP").write(w)
		return
	}
	id, err := a.storeMedia(body)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if err := a.store.SetUserBanner(user.ID, id); err != nil {
		a.removeMedia(id)
		mediaWriteFailed(w)
		return
	}
	a.removeMedia(user.Banner)
	a.announceProfile(user.ID)
	self, err := a.currentSelf(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, self)
}

func (a *server) roomBackground(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	if r.Method == http.MethodDelete {
		old := room.Background
		if err := a.store.SetRoomBackground(roomID, ""); err != nil {
			mediaWriteFailed(w)
			return
		}
		a.removeMedia(old)
	} else {
		body, ok := readLimited(w, r, maxBackgroundBytes)
		if !ok {
			return
		}
		id, err := a.storeMedia(body)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		if err := a.store.SetRoomBackground(roomID, id); err != nil {
			a.removeMedia(id)
			mediaWriteFailed(w)
			return
		}
		a.removeMedia(room.Background)
	}
	updated, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.notifyRoom(roomID)
	writeJSON(w, http.StatusOK, a.roomJSON(updated))
}

// announceProfile — новый аватар или баннер видят друзья и соседи по каналам.
func (a *server) announceProfile(userID int64) {
	fresh, err := a.store.UserByID(userID)
	if err != nil {
		return
	}
	event := map[string]any{"type": "user:updated", "user": a.publicUser(fresh)}
	if ids, err := a.store.RelatedUserIDs(userID); err == nil {
		for _, id := range ids {
			a.hub.Send(id, event)
		}
	}
	a.hub.Send(userID, event)
}
func (a *server) hubIcon(w http.ResponseWriter, r *http.Request) {
	a.hubImage(w, r, false)
}

func (a *server) hubCover(w http.ResponseWriter, r *http.Request) {
	a.hubImage(w, r, true)
}

func (a *server) hubImage(w http.ResponseWriter, r *http.Request, cover bool) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный канал").write(w)
		return
	}
	hub, err := a.store.HubByID(hubID)
	if err != nil {
		fail(http.StatusNotFound, "Канал не найден").write(w)
		return
	}
	if !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	old, save := hub.Icon, a.store.SetHubIcon
	if cover {
		old, save = hub.Cover, a.store.SetHubCover
	}
	var id string
	if r.Method != http.MethodDelete {
		body, ok := readLimited(w, r, maxAvatarBytes)
		if !ok {
			return
		}
		if cover && (len(body) < 12 || string(body[:4]) != "RIFF" || string(body[8:12]) != "WEBP") {
			fail(http.StatusBadRequest, "Некорректная обложка").write(w)
			return
		}
		id, err = a.storeMedia(body)
		if err != nil {
			mediaWriteFailed(w)
			return
		}
	}
	if err := save(hubID, id); err != nil {
		a.removeMedia(id)
		mediaWriteFailed(w)
		return
	}
	a.removeMedia(old)
	a.broadcastHub(hubID)
	if updated := a.hubOr404(w, hubID); updated != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(updated))
	}
}

// serveHubIcon — публичная картинка канала для списка и шапки.
func (a *server) serveHubIcon(w http.ResponseWriter, r *http.Request) {
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	hub, err := a.store.HubByID(hubID)
	if err != nil || !mediaName.MatchString(hub.Icon+".webp") {
		http.NotFound(w, r)
		return
	}
	file, err := openRegularMediaFile(a.cfg.DataDir, "avatars", hub.Icon+".webp")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", "image/webp")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, _ = io.Copy(w, file)
}
func (a *server) linkPreview(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if !a.userLimit(user.ID, "link-preview", 30, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много запросов предпросмотра, подождите минуту").write(w)
		return
	}
	value := r.URL.Query().Get("url")
	if linkpreview.PreviewableURL(value) == nil {
		fail(http.StatusBadRequest, "Неверная ссылка").write(w)
		return
	}
	preview := a.preview.Fetch(value)
	writeJSON(w, http.StatusOK, preview)
}
