package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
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
		RequestID    string `json:"requestId"`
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
	if body.RequestID != "" && (!body.TelegramCode || len(body.RequestID) != 48 || strings.Trim(body.RequestID, "0123456789abcdef") != "") {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	start, err := a.startPhoneRecovery(a.phoneDigest(phone), body.RequestID, body.TelegramCode)
	if errors.Is(err, errResetExpired) {
		fail(http.StatusGone, "Запрос на сброс пароля больше не действует. Начните заново.").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": start.id, "secret": start.poll,
		"deepLink":     "https://t.me/" + botUsername + "?start=" + url.QueryEscape(start.token),
		"botUsername":  botUsername,
		"expiresAt":    start.expiresAt,
		"telegramCode": body.TelegramCode,
	})
}

var errResetExpired = errors.New("phone reset expired")

type phoneRecoveryStart struct {
	id, token, poll string
	expiresAt       int64
}

// A retry can recover the same response without keeping the link or polling
// secret in storage. A new random signup ID invalidates both after cancellation.
func (a *server) recoveryStart(id, requestID string, expiresAt int64) phoneRecoveryStart {
	if requestID == "" {
		return phoneRecoveryStart{id, randomURLToken(24), randomURLToken(24), expiresAt}
	}
	secret := func(label string) string {
		mac := hmac.New(sha256.New, a.secret)
		fmt.Fprintf(mac, "phone-reset-retry-v1|%s|%s|%s", label, id, requestID)
		return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)[:24])
	}
	return phoneRecoveryStart{id, secret("link"), secret("poll"), expiresAt}
}

func (a *server) startPhoneRecovery(phoneHMAC, requestID string, telegramCode bool) (phoneRecoveryStart, error) {
	username := "reset-" + randomURLToken(9)
	if requestID != "" {
		// Reset rows use a reserved, uniquely indexed placeholder instead of a login.
		username = "reset-" + tokenHash(phoneHMAC+"|"+requestID)
		// Charge the delivery limit only once, even when two requests overlap.
		a.resetStartMu.Lock()
		defer a.resetStartMu.Unlock()
		current, err := a.store.PhoneSignupByUsername(username)
		if err == nil {
			if current.Purpose != "reset" || current.PhoneHMAC != phoneHMAC || current.UsedAt != 0 || current.ExpiresAt <= time.Now().Unix() {
				return phoneRecoveryStart{}, errResetExpired
			}
			start := a.recoveryStart(current.ID, requestID, current.ExpiresAt)
			if tokenHash(start.poll) != current.PollHash || tokenHash(start.token) != current.TokenHash {
				return phoneRecoveryStart{}, errResetExpired
			}
			return start, nil
		}
		if !errors.Is(err, store.ErrPhoneSignupNotFound) {
			return phoneRecoveryStart{}, err
		}
	}
	user, err := a.store.UserByPhoneHMAC(phoneHMAC)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return phoneRecoveryStart{}, err
	}
	now := time.Now().Unix()
	start := a.recoveryStart(randomURLToken(18), requestID, now+int64(phoneSignupTTL/time.Second))
	signup := store.PhoneSignup{
		ID: start.id, PhoneHMAC: phoneHMAC, Purpose: "reset",
		Username:  username,
		TokenHash: tokenHash(start.token), PollHash: tokenHash(start.poll),
		CreatedAt: now, ExpiresAt: start.expiresAt,
	}
	var chatID int64
	var code string
	if user != nil && user.DeletedAt == 0 {
		signup.UserID = user.ID
		if telegramCode && a.userLimit(user.ID, "telegram-reset-send", 1, time.Minute) {
			chatID, err = a.store.TelegramRecoveryChat(user.ID, phoneHMAC)
			if err == nil && chatID > 0 {
				if value, err := rand.Int(rand.Reader, big.NewInt(1_000_000)); err == nil {
					code = fmt.Sprintf("%06d", value.Int64())
					signup.ResetCodeHash = a.telegramResetCodeHash(start.id, code)
				}
			}
		}
	}
	if err := a.store.CreatePhoneSignup(signup); err != nil {
		return phoneRecoveryStart{}, err
	}
	if code != "" {
		go func() {
			if err := a.sendTelegramResetCode(signup, chatID, code); err != nil {
				slog.Warn("Telegram: не удалось отправить код сброса")
			}
		}()
	}
	return start, nil
}

func (a *server) sendTelegramResetCode(signup store.PhoneSignup, chatID int64, code string) error {
	text := "Код сброса пароля в Созвоне: " + code + ". Действует 10 минут с момента запроса. Никому его не сообщайте."
	err := a.telegramSend(chatID, text, false)
	var rejection *telegramRejection
	if !errors.As(err, &rejection) {
		return err
	}
	delay := rejection.retryAfter
	if rejection.code >= 500 && rejection.code < 600 {
		if delay == 0 {
			delay = 1
		}
	} else if rejection.code != http.StatusTooManyRequests {
		return err
	}
	if delay <= 0 || delay > 30 || time.Now().Unix()+int64(delay) >= signup.ExpiresAt {
		return err
	}
	time.Sleep(time.Duration(delay) * time.Second)
	current, err := a.store.PhoneSignupByID(signup.ID)
	if errors.Is(err, store.ErrPhoneSignupNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if current.Purpose != "reset" || current.UsedAt != 0 || current.VerifiedAt != 0 || current.ExpiresAt <= time.Now().Unix() ||
		current.UserID != signup.UserID || current.PhoneHMAC != signup.PhoneHMAC || current.ResetCodeHash != signup.ResetCodeHash {
		return nil
	}
	activeChat, err := a.store.TelegramRecoveryChat(current.UserID, current.PhoneHMAC)
	if err != nil {
		return err
	}
	if activeChat != chatID {
		return nil
	}
	return a.telegramSend(chatID, text, false)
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
		codeHash = a.telegramResetCodeHash(signup.ID, code)
		key := "telegram-reset-code:" + signup.ID
		matches := subtle.ConstantTimeCompare([]byte(signup.ResetCodeHash), []byte(codeHash)) == 1
		// Asking for the second factor is not a failed Telegram attempt.
		failures := a.limits.peek(key)
		if !matches {
			failures = a.limits.hit(key, phoneSignupTTL)
		}
		if failures >= 5 {
			fail(http.StatusTooManyRequests, "Слишком много попыток. Подтвердите номер через бота или запросите новый код").write(w)
			return
		}
		if !matches {
			fail(http.StatusBadRequest, "Неверный код из Telegram").write(w)
			return
		}
	}
	user, err := a.store.UserByID(signup.UserID)
	if err != nil || user.DeletedAt != 0 {
		fail(http.StatusBadRequest, "Аккаунт недоступен").write(w)
		return
	}
	step, ok := a.resetSecondFactor(w, user, body.TotpCode)
	if !ok {
		return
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
