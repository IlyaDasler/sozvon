package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/auth"
	"sozvon/server/internal/config"
	"sozvon/server/internal/store"
)

func prekeyMessage(identityPublic, signedPrekeyPublic string, createdAt int64) string {
	return fmt.Sprintf("sozvon-x3dh-bundle-v1|%s|%s|%d", identityPublic, signedPrekeyPublic, createdAt)
}

func (a *server) signPrekey(identityPublic, signedPrekeyPublic string, createdAt int64) string {
	if len(a.keySigningKey) == 0 {
		return ""
	}
	return base64.StdEncoding.EncodeToString(ed25519.Sign(a.keySigningKey, []byte(prekeyMessage(identityPublic, signedPrekeyPublic, createdAt))))
}

func (a *server) putPrekey(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if user.PublicKey == "" {
		fail(http.StatusConflict, "Сначала опубликуйте ключ E2EE").write(w)
		return
	}
	if len(a.keySigningKey) == 0 {
		fail(http.StatusServiceUnavailable, "Подпись prekey недоступна").write(w)
		return
	}
	var body struct {
		SignedPrekeyPublic string `json:"signedPrekeyPublic"`
	}
	if err := decode(r, &body); err != nil || len(body.SignedPrekeyPublic) < 16 || len(body.SignedPrekeyPublic) > 4096 {
		fail(http.StatusBadRequest, "Неверный prekey").write(w)
		return
	}
	createdAt := time.Now().Unix()
	signature := a.signPrekey(user.PublicKey, body.SignedPrekeyPublic, createdAt)
	owner := auth.HashDeviceKey(r.Header.Get("X-Device-Key"))
	if err := a.store.PutPrekeyBundle(user.ID, body.SignedPrekeyPublic, signature, owner, createdAt); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if owner != "" {
		if err := a.store.PutDevicePrekey(user.ID, owner, body.SignedPrekeyPublic, signature, createdAt); err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "createdAt": createdAt})
}

func (a *server) getPrekey(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		fail(http.StatusBadRequest, "Неверный пользователь").write(w)
		return
	}
	user, err := a.store.UserByID(id)
	if err != nil || user.PublicKey == "" {
		fail(http.StatusNotFound, "Ключ не найден").write(w)
		return
	}
	bundle, err := a.store.PrekeyBundle(id)
	if err == store.ErrNotFound {
		fail(http.StatusNotFound, "Prekey не найден").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"identityPublic":     user.PublicKey,
		"signedPrekeyPublic": bundle.SignedPrekeyPublic,
		"signature":          bundle.Signature,
		"createdAt":          bundle.CreatedAt,
	})
}

func (a *server) prekeyStatus(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	bundle, err := a.store.PrekeyBundle(user.ID)
	if err == store.ErrNotFound {
		writeJSON(w, http.StatusOK, map[string]any{"owner": false})
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	owner := auth.HashDeviceKey(r.Header.Get("X-Device-Key"))
	writeJSON(w, http.StatusOK, map[string]any{"owner": owner != "" && owner == bundle.OwnerDeviceHash})
}

func (a *server) getDevicePrekeys(w http.ResponseWriter, r *http.Request) {
	trace := func(stage string) {
		if config.E2EBuild && os.Getenv("E2E_TRACE") == "1" { slog.Info("e2e device prekeys", "stage", stage) }
	}
	trace("handler start")
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		fail(http.StatusBadRequest, "Неверный пользователь").write(w)
		return
	}
	trace("user lookup start")
	user, err := a.store.UserByID(id)
	if err != nil || user.PublicKey == "" {
		fail(http.StatusNotFound, "Ключ не найден").write(w)
		return
	}
	trace("user lookup done")
	trace("device prekeys query start")
	devices, err := a.store.DevicePrekeys(id)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	trace("device prekeys query done")
	list := make([]map[string]any, 0, len(devices))
	for _, device := range devices {
		list = append(list, map[string]any{
			"deviceHash":         device.DeviceHash,
			"signedPrekeyPublic": device.SignedPrekeyPublic,
			"signature":          device.Signature,
			"createdAt":          device.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"identityPublic": user.PublicKey, "devices": list})
}
