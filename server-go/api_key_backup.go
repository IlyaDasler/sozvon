package main

import (
	"net/http"
	"strings"
	"time"

	"sozvon/server/internal/version"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

// Резервная копия ключа шифрования. Пароль проверяется на сервере, но сам ключ
// запечатан на клиенте: сервер видит только ciphertext и не может его открыть.

type keyBackupBody struct {
	ExpectedPublicKey string `json:"expectedPublicKey,omitempty"`
	Password          string `json:"password"`
	TotpCode          string `json:"totpCode"`
	Salt              string `json:"salt"`
	IV                string `json:"iv"`
	CT                string `json:"ct"`
	Iterations        int    `json:"iterations"`
	LegacySalt        string `json:"legacySalt"`
	LegacyIV          string `json:"legacyIv"`
	LegacyCT          string `json:"legacyCt"`
	LegacyIterations  int    `json:"legacyIterations"`
}

func keyBackupClientTooOld(r *http.Request) bool {
	// Browser clients negotiate the backup format without impersonating Electron.
	if r.Header.Get("X-Client-Version") == "" && r.URL.Query().Get("capability") == "web-key-backup-v1" {
		return false
	}
	if strings.Contains(strings.ToLower(r.UserAgent()), "android") &&
		strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("capability")), "key-backup-v1") {
		return false
	}
	return version.Compare(r.Header.Get("X-Client-Version"), "3.6.8") < 0
}

func (a *server) keyBackupRead(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "key-backup") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	user := r.Context().Value(userKey).(*store.User)
	// The IP limit above can be bypassed by distributing password guesses
	// across addresses, so also bind backup reads to the authenticated account.
	if !a.userLimit(user.ID, "key-backup-read", 10, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	if user.PasswordHash == "" {
		fail(http.StatusForbidden, "Резервная копия ключа доступна для аккаунтов с паролем").write(w)
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := decode(r, &body); err != nil || body.Password == "" {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	currentPassword := auth.VerifyPassword(body.Password, user.PasswordHash)
	passwordOK := currentPassword
	if !passwordOK {
		if hashes, err := a.store.PasswordHistory(user.ID, 5); err == nil {
			for _, hash := range hashes {
				if auth.VerifyPassword(body.Password, hash) {
					passwordOK = true
					break
				}
			}
		}
	}
	if !passwordOK {
		fail(http.StatusUnauthorized, "Неверный пароль").write(w)
		return
	}
	session, ok := r.Context().Value(sessionKey).(*store.Session)
	if !ok || session == nil {
		fail(http.StatusUnauthorized, "Войдите заново").write(w)
		return
	}
	backup, err := a.store.KeyBackupForSession(user, session.ID)
	if err == store.ErrCredentialsChanged {
		fail(http.StatusUnauthorized, "Данные аккаунта изменились. Войдите заново").write(w)
		return
	}
	if err == store.ErrNotFound {
		fail(http.StatusNotFound, "Резервной копии ключа нет").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	oldClient := keyBackupClientTooOld(r)
	if oldClient && backup.LegacySalt == "" {
		writeJSON(w, http.StatusUpgradeRequired, map[string]any{"error": "Обновите Созвон, чтобы восстановить ключ", "updateRequired": true})
		return
	}
	writeJSON(w, http.StatusOK, keyBackupResponse(backup, oldClient, currentPassword))
}

func keyBackupResponse(backup *store.KeyBackup, oldClient, currentPassword bool) map[string]any {
	salt, iv, ct, iterations := backup.Salt, backup.IV, backup.CT, backup.Iterations
	if oldClient {
		salt, iv, ct, iterations = backup.LegacySalt, backup.LegacyIV, backup.LegacyCT, backup.LegacyIterations
	}
	return map[string]any{
		"salt": salt, "iv": iv, "ct": ct, "iterations": iterations,
		"updatedAt":        backup.UpdatedAt,
		"needsRewrap":      backup.NeedsRewrap && currentPassword,
		"previousPassword": !currentPassword,
	}
}

func (a *server) keyBackupPut(w http.ResponseWriter, r *http.Request) {
	if keyBackupClientTooOld(r) {
		writeJSON(w, http.StatusUpgradeRequired, map[string]any{"error": "Обновите Созвон, чтобы сохранить ключ", "updateRequired": true})
		return
	}
	if !a.authLimit(r, "key-backup") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	user := r.Context().Value(userKey).(*store.User)
	if user.PasswordHash == "" {
		fail(http.StatusForbidden, "Резервная копия ключа доступна для аккаунтов с паролем").write(w)
		return
	}
	var body keyBackupBody
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if !body.valid(w) {
		return
	}
	if !auth.VerifyPassword(body.Password, user.PasswordHash) {
		fail(http.StatusUnauthorized, "Неверный пароль").write(w)
		return
	}
	if body.ExpectedPublicKey != "" && body.ExpectedPublicKey != user.PublicKey {
		fail(http.StatusConflict, "Ключ аккаунта изменился. Войдите заново").write(w)
		return
	}
	if !a.confirmKeyChange(w, user, body.TotpCode) {
		return
	}
	session, ok := r.Context().Value(sessionKey).(*store.Session)
	if !ok || session == nil {
		fail(http.StatusUnauthorized, "Войдите заново").write(w)
		return
	}
	if err := a.store.PutKeyBackup(user, session.ID, *body.stored()); err != nil {
		if err == store.ErrCredentialsChanged || err == store.ErrNotFound {
			fail(http.StatusConflict, "Данные аккаунта изменились. Войдите заново").write(w)
			return
		}
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if a.hub != nil {
		a.hub.Send(user.ID, map[string]any{"type": "key-backup:updated"})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (body keyBackupBody) valid(w http.ResponseWriter) bool {
	if body.Salt == "" || body.IV == "" || body.CT == "" {
		fail(http.StatusBadRequest, "Неверные данные резервной копии").write(w)
		return false
	}
	if len(body.Salt) > 256 || len(body.IV) > 256 || len(body.CT) > 16*1024 ||
		len(body.LegacySalt) > 256 || len(body.LegacyIV) > 256 || len(body.LegacyCT) > 16*1024 {
		fail(http.StatusBadRequest, "Резервная копия слишком большая").write(w)
		return false
	}
	if body.Iterations < 100_000 || body.Iterations > 2_000_000 ||
		(body.LegacySalt != "" && (body.LegacyIterations < 100_000 || body.LegacyIterations > 2_000_000)) {
		fail(http.StatusBadRequest, "Неверные параметры KDF").write(w)
		return false
	}
	return true
}

func (body keyBackupBody) stored() *store.KeyBackup {
	return &store.KeyBackup{
		Salt: body.Salt, IV: body.IV, CT: body.CT, Iterations: body.Iterations,
		LegacySalt: body.LegacySalt, LegacyIV: body.LegacyIV, LegacyCT: body.LegacyCT,
		LegacyIterations: body.LegacyIterations,
	}
}

func (a *server) confirmKeyChange(w http.ResponseWriter, user *store.User, code string) bool {
	if user.TotpSecret != "" {
		if strings.TrimSpace(code) == "" {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "Введите код двухфакторной аутентификации", "needTotp": true})
			return false
		}
		if !a.secondFactorOK(user, code) {
			fail(http.StatusUnauthorized, "Неверный код двухфакторной аутентификации").write(w)
			return false
		}
	}
	return true
}
