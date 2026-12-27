package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

const phoneSignupTTL = 10 * time.Minute

func normalizePhone(value string) (string, bool) {
	raw := strings.TrimSpace(value)
	if raw == "" {
		return "", false
	}
	var number strings.Builder
	for i, r := range raw {
		switch {
		case r >= '0' && r <= '9':
			number.WriteRune(r)
		case unicode.IsSpace(r), strings.ContainsRune("().-", r), i == 0 && r == '+':
		default:
			return "", false
		}
	}
	digits := number.String()
	if strings.HasPrefix(raw, "+") && len(digits) >= 8 && len(digits) <= 15 {
		return "+" + digits, true
	}
	// Частый ввод в РФ: 8XXXXXXXXXX.
	if len(digits) == 11 && strings.HasPrefix(digits, "8") {
		return "+7" + digits[1:], true
	}
	if len(digits) >= 10 && len(digits) <= 15 {
		return "+" + digits, true
	}
	return "", false
}

// Preserve existing numeric usernames. An explicit international prefix
// selects the phone even when the digits are another account's login.
func (a *server) loginUser(value string) (*store.User, error) {
	login := auth.NormalizeUsername(value)
	if strings.Contains(login, "@") {
		return a.store.UserByEmail(login)
	}
	phone, ok := normalizePhone(login)
	if !ok {
		return a.store.UserByUsername(login)
	}
	if !strings.HasPrefix(login, "+") {
		user, err := a.store.UserByUsername(login)
		if !errors.Is(err, store.ErrNotFound) {
			return user, err
		}
	}
	return a.store.UserByPhoneHMAC(a.phoneDigest(phone))
}

func (a *server) phoneDigest(phone string) string {
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte("sozvon-phone-hmac-v1|" + phone))
	return hex.EncodeToString(mac.Sum(nil))
}

func randomURLToken(n int) string {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(buf)
}

func tokenHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

type phoneStartRequest struct {
	Phone       string `json:"phone"`
	Password    string `json:"password"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	InviteCode  string `json:"inviteCode"`
}

func (a *server) phoneSignupStart(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "phone-signup") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	botUsername := a.getTelegramBotUsername()
	if botUsername == "" {
		fail(http.StatusServiceUnavailable, "Регистрация по телефону не настроена на сервере").write(w)
		return
	}
	_ = a.store.DeleteExpiredPhoneSignups(time.Now().Unix())
	var body phoneStartRequest
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if a.cfg.InviteCode != "" && strings.TrimSpace(body.InviteCode) != a.cfg.InviteCode {
		fail(http.StatusForbidden, "Неверный код приглашения. Спросите его у владельца сервера").write(w)
		return
	}
	phone, ok := normalizePhone(body.Phone)
	if !ok {
		fail(http.StatusBadRequest, "Введите номер в формате +7 999 123-45-67").write(w)
		return
	}
	username := auth.NormalizeUsername(body.Username)
	displayName := strings.TrimSpace(body.DisplayName)
	if !auth.ValidUsername(username) {
		fail(http.StatusBadRequest, "Логин: от 1 до 32 символов, без HTML-знаков; пробелы и кириллица разрешены").write(w)
		return
	}
	if !auth.ValidPassword(body.Password) {
		fail(http.StatusBadRequest, "Пароль должен быть от 8 до 128 символов").write(w)
		return
	}
	if !auth.ValidDisplayName(displayName) {
		fail(http.StatusBadRequest, "Имя должно быть от 1 до 32 символов").write(w)
		return
	}
	if _, err := a.store.UserByUsername(username); err == nil {
		fail(http.StatusConflict, "Этот логин уже занят").write(w)
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	phoneHMAC := a.phoneDigest(phone)
	if a.phoneBlacklisted(phoneHMAC) {
		fail(http.StatusForbidden, "Регистрация недоступна").write(w)
		return
	}
	if _, err := a.store.PhoneSignupByUsername(username); err == nil {
		fail(http.StatusConflict, "Этот логин уже занят").write(w)
		return
	} else if !errors.Is(err, store.ErrPhoneSignupNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if _, err := a.store.UserByPhoneHMAC(phoneHMAC); err == nil {
		fail(http.StatusConflict, "Аккаунт с таким номером уже существует — войдите или восстановите пароль").write(w)
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if _, err := a.store.PhoneSignupByPhoneHMAC(phoneHMAC); err == nil {
		fail(http.StatusConflict, "Регистрация на этот номер уже начата — завершите её в Telegram").write(w)
		return
	} else if !errors.Is(err, store.ErrPhoneSignupNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}

	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	id := randomURLToken(18)
	token := randomURLToken(24)
	poll := randomURLToken(24)
	now := time.Now().Unix()
	signup := store.PhoneSignup{
		ID: id, PhoneHMAC: phoneHMAC, PasswordHash: hash,
		Username: username, DisplayName: displayName,
		AvatarColor: colors[now%int64(len(colors))],
		TokenHash:   tokenHash(token), PollHash: tokenHash(poll),
		CreatedAt: now, ExpiresAt: now + int64(phoneSignupTTL/time.Second),
	}
	if err := a.store.CreatePhoneSignup(signup); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": id, "secret": poll,
		"deepLink":    "https://t.me/" + botUsername + "?start=" + url.QueryEscape(token),
		"botUsername": botUsername,
		"expiresAt":   signup.ExpiresAt,
	})
}

func (a *server) phoneSignupCancel(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID     string `json:"id"`
		Secret string `json:"secret"`
	}
	if err := decode(r, &body); err != nil || body.ID == "" || body.Secret == "" {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if err := a.store.DeletePhoneSignup(body.ID, tokenHash(body.Secret)); err != nil && !errors.Is(err, store.ErrPhoneSignupNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *server) phoneSignupStatus(w http.ResponseWriter, r *http.Request) {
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
	if errors.Is(err, store.ErrPhoneSignupNotFound) {
		fail(http.StatusNotFound, "Заявка не найдена").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if signup.Purpose != "signup" || (signup.UsedAt == 0 && signup.UserID != 0) {
		// Это привязка к существующему аккаунту, а не новая регистрация.
		fail(http.StatusNotFound, "Заявка не найдена").write(w)
		return
	}
	if subtle.ConstantTimeCompare([]byte(signup.PollHash), []byte(tokenHash(body.Secret))) != 1 {
		fail(http.StatusForbidden, "Заявка не найдена").write(w)
		return
	}
	if signup.ExpiresAt <= time.Now().Unix() {
		writeJSON(w, http.StatusOK, map[string]any{"status": "expired"})
		return
	}
	if signup.UsedAt != 0 {
		// A lost completion response can be recovered via normal password login.
		// Never issue a second session from the polling secret.
		writeJSON(w, http.StatusOK, map[string]any{"status": "used", "userId": signup.UserID})
		return
	}
	if signup.VerifiedAt == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"status": "pending"})
		return
	}
	user, err := a.store.CompletePhoneSignup(signup.ID, tokenHash(body.Secret))
	if err != nil {
		switch {
		case errors.Is(err, store.ErrPhoneSignupUsed):
			// A concurrent completion won. Let the next poll read its committed account.
			writeJSON(w, http.StatusOK, map[string]any{"status": "pending"})
		case errors.Is(err, store.ErrPhoneSignupPending):
			writeJSON(w, http.StatusOK, map[string]any{"status": "pending"})
		case errors.Is(err, store.ErrPhoneSignupExpired):
			writeJSON(w, http.StatusOK, map[string]any{"status": "expired"})
		case errors.Is(err, store.ErrUsernameTaken):
			fail(http.StatusConflict, "Этот логин уже занят").write(w)
		default:
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		}
		return
	}
	token, err := a.openSession(user, r)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	self, err := a.self(user)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ready", "token": token, "user": self})
}

type phoneLinkStartRequest struct {
	Phone       string `json:"phone"`
	NewPassword string `json:"newPassword"`
}

func (a *server) phoneLinkStart(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user := r.Context().Value(userKey).(*store.User)
	if !a.userLimit(user.ID, "phone-link", 3, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	botUsername := a.getTelegramBotUsername()
	if botUsername == "" {
		fail(http.StatusServiceUnavailable, "Привязка телефона не настроена на сервере").write(w)
		return
	}
	if user.PhoneHMAC != "" {
		fail(http.StatusConflict, "Телефон уже привязан").write(w)
		return
	}
	var body phoneLinkStartRequest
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
	if a.phoneBlacklisted(phoneHMAC) {
		fail(http.StatusForbidden, "Этот номер недоступен").write(w)
		return
	}
	if other, err := a.store.UserByPhoneHMAC(phoneHMAC); err == nil && other.ID != user.ID {
		fail(http.StatusConflict, "Этот номер уже привязан к другому аккаунту").write(w)
		return
	} else if err != nil && !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	pendingPasswordHash := user.PasswordHash
	if pendingPasswordHash == "" {
		if !auth.ValidPassword(body.NewPassword) {
			fail(http.StatusBadRequest, "Придумайте пароль для аккаунта: от 8 до 128 символов").write(w)
			return
		}
		hash, err := auth.HashPassword(body.NewPassword)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		pendingPasswordHash = hash
	}
	now := time.Now().Unix()
	id := randomURLToken(18)
	token := randomURLToken(24)
	poll := randomURLToken(24)
	signup := store.PhoneSignup{
		ID: id, PhoneHMAC: phoneHMAC, PasswordHash: pendingPasswordHash,
		Username: user.Username, DisplayName: user.DisplayName,
		AvatarColor: user.AvatarColor, UserID: user.ID, Purpose: "link",
		TokenHash: tokenHash(token), PollHash: tokenHash(poll),
		CreatedAt: now, ExpiresAt: now + int64(phoneSignupTTL/time.Second),
	}
	if err := a.store.CreatePhoneSignup(signup); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": id, "secret": poll,
		"deepLink":    "https://t.me/" + botUsername + "?start=" + url.QueryEscape(token),
		"botUsername": botUsername,
		"expiresAt":   signup.ExpiresAt,
	})
}

func (a *server) phoneLinkStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user := r.Context().Value(userKey).(*store.User)
	var body struct {
		ID     string `json:"id"`
		Secret string `json:"secret"`
	}
	if err := decode(r, &body); err != nil || body.ID == "" || body.Secret == "" {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	signup, err := a.store.PhoneSignupByID(body.ID)
	if err != nil || signup.Purpose != "link" || signup.UserID != user.ID || subtle.ConstantTimeCompare([]byte(signup.PollHash), []byte(tokenHash(body.Secret))) != 1 {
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
	session, ok := r.Context().Value(sessionKey).(*store.Session)
	if !ok || session == nil {
		fail(http.StatusUnauthorized, "Войдите заново").write(w)
		return
	}
	if err := a.store.CompletePhoneLink(user, session.ID, signup); err != nil {
		fail(http.StatusConflict, "Не удалось привязать номер").write(w)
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
	writeJSON(w, http.StatusOK, map[string]any{"status": "ready", "user": self})
}
