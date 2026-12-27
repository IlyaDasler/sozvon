package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

// The code is usable only with the secret held by the client that requested it.
func (a *server) telegramResetCodeHash(id, code string) string {
	mac := hmac.New(sha256.New, a.secret)
	fmt.Fprintf(mac, "telegram-reset|%s|%s", id, code)
	return hex.EncodeToString(mac.Sum(nil))
}

func (a *server) passwordPhoneStart(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "password-phone") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	botUsername := a.getTelegramBotUsername()
	if botUsername == "" {
		fail(http.StatusServiceUnavailable, "Сброс по телефону не настроен на сервере").write(w)
		return
	}
	var body struct {
		Phone        string `json:"phone"`
		TelegramCode bool   `json:"telegramCode"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	phone, ok := normalizePhone(body.Phone)
	if !ok {
		fail(http.StatusBadRequest, "Введите номер в формате +7 999 123-45-67").write(w)
		return
	}
	phoneHMAC := a.phoneDigest(phone)
	user, err := a.store.UserByPhoneHMAC(phoneHMAC)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	now := time.Now().Unix()
	id := randomURLToken(18)
	token := randomURLToken(24)
	poll := randomURLToken(24)
	signup := store.PhoneSignup{
		ID: id, PhoneHMAC: phoneHMAC, Purpose: "reset",
		Username:  "reset-" + randomURLToken(9),
		TokenHash: tokenHash(token), PollHash: tokenHash(poll),
		CreatedAt: now, ExpiresAt: now + int64(phoneSignupTTL/time.Second),
	}
	var chatID int64
	var code string
	if user != nil && user.DeletedAt == 0 {
		signup.UserID = user.ID
		if body.TelegramCode && a.userLimit(user.ID, "telegram-reset-send", 1, time.Minute) {
			chatID, err = a.store.TelegramRecoveryChat(user.ID, phoneHMAC)
			if err == nil && chatID > 0 {
				if value, err := rand.Int(rand.Reader, big.NewInt(1_000_000)); err == nil {
					code = fmt.Sprintf("%06d", value.Int64())
					signup.ResetCodeHash = a.telegramResetCodeHash(id, code)
				}
			}
		}
	}
	if err := a.store.CreatePhoneSignup(signup); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": id, "secret": poll,
		"deepLink":     "https://t.me/" + botUsername + "?start=" + url.QueryEscape(token),
		"botUsername":  botUsername,
		"expiresAt":    signup.ExpiresAt,
		"telegramCode": body.TelegramCode,
	})
	if code != "" {
		go func() {
			if err := a.telegramSend(chatID, "Код сброса пароля в Созвоне: "+code+". Действует 10 минут. Никому его не сообщайте.", false); err != nil {
				slog.Warn("Telegram: не удалось отправить код сброса")
			}
		}()
	}
}

func (a *server) passwordPhoneStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body struct {
		ID     string `json:"id"`
		Secret string `json:"secret"`
	}
	if err := decode(r, &body); err != nil || body.ID == "" || body.Secret == "" {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	signup, err := a.store.PhoneSignupByID(body.ID)
	if err != nil || signup.Purpose != "reset" || subtle.ConstantTimeCompare([]byte(signup.PollHash), []byte(tokenHash(body.Secret))) != 1 {
		fail(http.StatusNotFound, "Заявка не найдена").write(w)
		return
	}
	if signup.ExpiresAt <= time.Now().Unix() {
		writeJSON(w, http.StatusOK, map[string]any{"status": "expired"})
		return
	}
	if signup.VerifiedAt == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"status": "pending"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ready"})
}

func (a *server) passwordPhoneReset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "password-phone-reset") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	var body struct {
		ID       string `json:"id"`
		Secret   string `json:"secret"`
		Password string `json:"password"`
		Code     string `json:"code"`
		TotpCode string `json:"totpCode"`
		SignIn   bool   `json:"signIn"`
	}
	if err := decode(r, &body); err != nil || body.ID == "" || body.Secret == "" {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if !auth.ValidPassword(body.Password) {
		fail(http.StatusBadRequest, "Пароль должен быть от 8 до 128 символов").write(w)
		return
	}
	signup, err := a.store.PhoneSignupByID(body.ID)
	if err != nil || signup.Purpose != "reset" || subtle.ConstantTimeCompare([]byte(signup.PollHash), []byte(tokenHash(body.Secret))) != 1 {
		fail(http.StatusNotFound, "Заявка не найдена").write(w)
		return
	}
	now := time.Now()
	if signup.ExpiresAt <= now.Unix() {
		fail(http.StatusBadRequest, "Подтверждение не завершено или срок истёк").write(w)
		return
	}
	var codeHash string
	if signup.VerifiedAt == 0 {
		code := strings.TrimSpace(body.Code)
		if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
			fail(http.StatusBadRequest, "Подтвердите номер или введите шестизначный код из Telegram").write(w)
			return
		}
		if !a.limits.allow("telegram-reset-code:"+signup.ID, 5, phoneSignupTTL) {
			fail(http.StatusTooManyRequests, "Слишком много попыток. Подтвердите номер через бота или запросите новый код").write(w)
			return
		}
		codeHash = a.telegramResetCodeHash(signup.ID, code)
		if subtle.ConstantTimeCompare([]byte(signup.ResetCodeHash), []byte(codeHash)) != 1 {
			fail(http.StatusBadRequest, "Неверный код из Telegram").write(w)
			return
		}
	}
	user, err := a.store.UserByID(signup.UserID)
	if err != nil || user.DeletedAt != 0 {
		fail(http.StatusBadRequest, "Аккаунт недоступен").write(w)
		return
	}
	var step int64
	if user.TotpSecret != "" {
		if strings.TrimSpace(body.TotpCode) == "" {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "Введите код из приложения-аутентификатора", "needTotp": true})
			return
		}
		var ok bool
		step, ok = totpStep(user.TotpSecret, body.TotpCode, now)
		if !ok {
			fail(http.StatusUnauthorized, "Неверный код двухфакторного входа").write(w)
			return
		}
	}
	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	err = a.store.CompletePhonePasswordReset(user.ID, signup.ID, tokenHash(body.Secret), hash, codeHash, user.TotpSecret, step, time.Now().Unix())
	if err != nil {
		switch {
		case errors.Is(err, store.ErrPhoneSignupUsed), errors.Is(err, store.ErrPhoneSignupNotFound):
			fail(http.StatusNotFound, "Заявка уже использована или недоступна").write(w)
		case errors.Is(err, store.ErrPhoneSignupPending), errors.Is(err, store.ErrPhoneSignupExpired):
			fail(http.StatusBadRequest, "Подтверждение не завершено или срок истёк").write(w)
		case errors.Is(err, store.ErrPhoneSignupMismatch):
			fail(http.StatusBadRequest, "Номер или настройки двухфакторного входа изменились, либо код уже использован").write(w)
		default:
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		}
		return
	}
	a.hub.CloseUserSessions(user.ID)
	_ = a.store.AddSecurityEvent(user.ID, "password.reset", "telegram", clientIP(r))
	if body.SignIn {
		a.finishPasswordReset(w, r, user, hash)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
