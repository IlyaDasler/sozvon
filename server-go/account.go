package main

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"log/slog"
	"sozvon/server/internal/auth"

	"sozvon/server/internal/store"
)

const accountRestoreDays = 30

func (a *server) accountDelete(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if user.DeletedAt != 0 {
		writeJSON(w, http.StatusOK, map[string]any{"deletedAt": user.DeletedAt})
		return
	}
	var body struct {
		Password string `json:"password"`
		Confirm  string `json:"confirm"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if strings.TrimSpace(body.Confirm) != "УДАЛИТЬ" {
		fail(http.StatusBadRequest, "Введите слово УДАЛИТЬ для подтверждения").write(w)
		return
	}
	if user.PasswordHash != "" && !auth.VerifyPassword(body.Password, user.PasswordHash) {
		fail(http.StatusUnauthorized, "Неверный пароль").write(w)
		return
	}
	now := time.Now().Unix()
	if err := a.store.SoftDeleteUser(user.ID, now); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.hub.CloseUserSessions(user.ID)
	writeJSON(w, http.StatusOK, map[string]any{"deletedAt": now, "restoreUntil": now + accountRestoreDays*86400})
}

func (a *server) accountRestore(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if user.DeletedAt == 0 {
		self, err := a.self(user)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"user": self})
		return
	}
	if user.DeletedAt <= time.Now().Unix()-accountRestoreDays*86400 {
		fail(http.StatusGone, "Срок восстановления аккаунта истёк").write(w)
		return
	}
	if err := a.store.RestoreUser(user.ID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	fresh, err := a.store.UserByID(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	self, err := a.self(fresh)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": self})
}

// accountPurgeLoop окончательно удаляет аккаунты, у которых истекли 30 дней.
func (a *server) accountPurgeLoop() {
	purge := func() {
		if err := a.store.DeleteExpiredPhoneSignups(time.Now().Unix()); err != nil {
			slog.Error("не удалось очистить заявки подтверждения телефона", "error", err)
		}
		cutoff := time.Now().Unix() - accountRestoreDays*86400
		if n, err := a.store.PurgeDeletedUsers(cutoff); err != nil {
			slog.Error("не удалось удалить истёкшие аккаунты", "error", err)
		} else if n > 0 {
			slog.Info("удалены аккаунты с истёкшим сроком", "count", n)
		}
		deletedUploadIDs := []string(nil)
		if ids, err := a.store.DeleteOrphanedUploads(time.Now().Unix()); err != nil {
			slog.Error("не удалось удалить вложения без сообщений", "error", err)
		} else if len(ids) > 0 {
			deletedUploadIDs = ids
			slog.Info("удалены вложения без сообщений после периода хранения", "count", len(ids))
		}
		a.cleanupOrphanFiles(deletedUploadIDs...)
	}
	purge()
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for range ticker.C {
		purge()
	}
}

// cleanupOrphanFiles убирает файлы, на которые больше не ссылается база.
func (a *server) cleanupOrphanFiles(deletedUploadIDs ...string) {
	deleted := make(map[string]bool, len(deletedUploadIDs))
	for _, id := range deletedUploadIDs {
		if fileIDPattern.MatchString(id) {
			deleted[id] = true
		}
	}
	staleBefore := time.Now().Add(-(uploadReadTimeout + time.Minute))
	uploads, err := a.store.UploadIDs()
	if err != nil {
		slog.Error("не удалось получить список вложений для очистки", "error", err)
	} else {
		entries, readErr := os.ReadDir(a.filesDir())
		if readErr != nil && !errors.Is(readErr, os.ErrNotExist) {
			slog.Error("не удалось прочитать каталог вложений для очистки", "error", readErr)
		} else if readErr == nil {
			for _, entry := range entries {
				if entry.IsDir() || uploads[entry.Name()] {
					continue
				}
				if deleted[entry.Name()] {
					if err := removePrivateFile(filepath.Join(a.filesDir(), entry.Name())); err != nil {
						slog.Warn("не удалось удалить подтверждённое вложение", "error", err)
					}
					continue
				}
				info, err := entry.Info()
				if err != nil {
					slog.Warn("не удалось проверить возраст вложения", "error", err)
					continue
				}
				if info.ModTime().Before(staleBefore) {
					if err := removePrivateFile(filepath.Join(a.filesDir(), entry.Name())); err != nil {
						slog.Warn("не удалось удалить старое вложение", "error", err)
					}
				}
			}
		}
	}
	media, err := a.store.MediaNames()
	if err != nil {
		slog.Error("не удалось получить список медиа для очистки", "error", err)
	} else {
		entries, readErr := os.ReadDir(a.mediaDir())
		if readErr != nil && !errors.Is(readErr, os.ErrNotExist) {
			slog.Error("не удалось прочитать каталог медиа для очистки", "error", readErr)
		} else if readErr == nil {
			for _, entry := range entries {
				name := strings.TrimSuffix(entry.Name(), ".webp")
				if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".webp") || media[name] {
					continue
				}
				info, err := entry.Info()
				if err != nil {
					slog.Warn("не удалось проверить возраст медиа", "error", err)
					continue
				}
				if info.ModTime().Before(staleBefore) {
					if err := removePrivateFile(filepath.Join(a.mediaDir(), entry.Name())); err != nil {
						slog.Warn("не удалось удалить старое медиа", "error", err)
					}
				}
			}
		}
	}
}
