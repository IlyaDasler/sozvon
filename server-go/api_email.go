package main

import (
	"errors"
	"log/slog"
	"net/http"
	"net/textproto"
	"regexp"
	"strconv"
	"strings"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/mail"
	"sozvon/server/internal/store"
)

// Почтовые коды: регистрация по почте, сброс пароля и смена адреса.

var emailPattern = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]{2,}$`)

func normalizeEmail(value string) string { return strings.ToLower(strings.TrimSpace(value)) }

func validEmail(email string) bool { return len(email) <= 254 && emailPattern.MatchString(email) }

func (a *server) requireMail() error {
	if a.mail == nil || !a.mail.Enabled() {
		//lint:ignore ST1005 This error is shown directly to the user as a sentence.
		return errors.New("Письма с кодами пока не отправляются: на сервере не настроена почта. Попробуйте позже")
	}
	return nil
}

func emailCodeBinding(user *store.User) string {
	if user == nil {
		return "" // Registration has no account yet.
	}
	return tokenHash(strconv.FormatInt(user.ID, 10) + "\x00" + user.PasswordHash + "\x00" + user.TotpSecret + "\x00" + user.Email)
}

func (a *server) sendEmailCode(w http.ResponseWriter, purpose, email string, user *store.User) bool {
	if err := a.requireMail(); err != nil {
		fail(http.StatusServiceUnavailable, err.Error()).write(w)
		return false
	}
	if err := a.mail.Send(purpose, email, emailCodeBinding(user)); err != nil {
		if errors.Is(err, mail.ErrResend) {
			// A retry after a lost response must keep the original message
			// and give the same answer for known and unknown addresses.
			if purpose == "reset" {
				return true
			}
			fail(http.StatusTooManyRequests, "Код уже отправлен. Повторно — через минуту").write(w)
			return false
		}
		fields := []any{"purpose", purpose}
		var smtpErr *mail.SMTPError
		if errors.As(err, &smtpErr) {
			fields = append(fields, "smtp_stage", smtpErr.Stage)
		}
		var reply *textproto.Error
		if errors.As(err, &reply) {
			fields = append(fields, "smtp_status", reply.Code)
		}
		slog.Warn("Не удалось отправить код по почте", fields...)
		fail(http.StatusBadGateway, "Почтовый сервер не принял письмо с кодом. Попробуйте позже").write(w)
		return false
	}
	return true
}

func (a *server) verifyEmailCode(w http.ResponseWriter, purpose, email, code string, user *store.User) bool {
	return emailCodeResult(w, a.mail.Check(purpose, email, emailCodeBinding(user), code))
}

func emailCodeResult(w http.ResponseWriter, result string) bool {
	switch result {
	case "sending":
		fail(http.StatusConflict, "Письмо ещё отправляется. Подождите немного и введите код из последнего письма").write(w)
	case "busy":
		fail(http.StatusConflict, "Код уже проверяется. Дождитесь ответа").write(w)
	case "ok":
		return true
	case "wrong":
		fail(http.StatusBadRequest, "Неверный код из письма").write(w)
	default:
		fail(http.StatusBadRequest, "Код устарел — запросите новый").write(w)
	}
	return false
}

func (a *server) registerCode(w http.ResponseWriter, r *http.Request) {
	if !a.authLimit(r, "email-code") {
		fail(http.StatusTooManyRequests, "Слишком много запросов кодов. Попробуйте позже").write(w)
		return
	}
	var body struct {
		Email      string `json:"email"`
		InviteCode string `json:"inviteCode"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if a.cfg.InviteCode != "" && strings.TrimSpace(body.InviteCode) != a.cfg.InviteCode {
		fail(http.StatusForbidden, "Неверный код приглашения. Спросите его у владельца сервера").write(w)
		return
	}
	email := normalizeEmail(body.Email)
	if !validEmail(email) {
		fail(http.StatusBadRequest, "Проверьте адрес почты").write(w)
		return
	}
	if _, err := a.store.UserByEmail(email); err == nil {
		fail(http.StatusConflict, "Эта почта уже зарегистрирована — войдите или восстановите пароль").write(w)
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if !a.sendEmailCode(w, "register", email, nil) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// registerByEmail — регистрация по коду из письма; логин придумываем сами.
func (a *server) registerByEmail(w http.ResponseWriter, r *http.Request, body registerBody) {
	email := normalizeEmail(body.Email)
	if !validEmail(email) {
		fail(http.StatusBadRequest, "Проверьте адрес почты").write(w)
		return
	}
	if !auth.ValidPassword(body.Password) {
		fail(http.StatusBadRequest, "Пароль должен быть от 8 до 128 символов").write(w)
		return
	}
	displayName := strings.TrimSpace(body.DisplayName)
	if displayName == "" {
		displayName = strings.Split(email, "@")[0]
		if len([]rune(displayName)) > 32 {
			displayName = string([]rune(displayName)[:32])
		}
	}
	if !auth.ValidDisplayName(displayName) {
		fail(http.StatusBadRequest, "Имя должно быть от 1 до 32 символов").write(w)
		return
	}
	if _, err := a.store.UserByEmail(email); err == nil {
		fail(http.StatusConflict, "Эта почта уже зарегистрирована — войдите или восстановите пароль").write(w)
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if err := a.requireMail(); err != nil {
		fail(http.StatusServiceUnavailable, err.Error()).write(w)
		return
	}
	if !a.verifyEmailCode(w, "register", email, body.Code, nil) {
		return
	}
	username, err := a.makeUsername(email)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	user, err := a.store.CreateUserWithEmail(username, hash, displayName, colors[time.Now().UnixNano()%int64(len(colors))], email, email)
	if err != nil {
		fail(http.StatusConflict, "Этот логин уже занят").write(w)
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
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "user": self})
}

func (a *server) makeUsername(email string) (string, error) {
	base := strings.ToLower(strings.Split(email, "@")[0])
	var clean strings.Builder
	for _, symbol := range base {
		if (symbol >= 'a' && symbol <= 'z') || (symbol >= '0' && symbol <= '9') || symbol == '_' || symbol == '.' {
			clean.WriteRune(symbol)
		} else {
			clean.WriteRune('_')
		}
	}
	value := clean.String()
	if len(value) > 20 {
		value = value[:20]
	}
	if len(value) < 3 {
		value = (value + "user")[:3]
	}
	if _, err := a.store.UserByUsername(value); errors.Is(err, store.ErrNotFound) {
		return value, nil
	} else if err != nil {
		return "", err
	}
	for attempt := 0; attempt < 100; attempt++ {
		candidate := value + strconv.Itoa(10+int(time.Now().UnixNano()%9990))
		if _, err := a.store.UserByUsername(candidate); errors.Is(err, store.ErrNotFound) {
			return candidate, nil
		} else if err != nil {
			return "", err
		}
	}
	return "", errors.New("could not allocate a unique username")
}

func (a *server) passwordCode(w http.ResponseWriter, r *http.Request) {
	if !a.authLimit(r, "password-code") {
		fail(http.StatusTooManyRequests, "Слишком много запросов кодов. Попробуйте позже").write(w)
		return
	}
	var body struct {
		Email string `json:"email"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	email := normalizeEmail(body.Email)
	if !validEmail(email) {
		fail(http.StatusBadRequest, "Проверьте адрес почты").write(w)
		return
	}
	if err := a.requireMail(); err != nil {
		fail(http.StatusServiceUnavailable, err.Error()).write(w)
		return
	}
	user, err := a.store.UserByEmail(email)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Не удалось запустить сброс пароля. Попробуйте позже").write(w)
		return
	}
	// Есть ли такой профиль — не сообщаем; письмо уходит только на подтверждённый адрес.
	if user != nil && user.DeletedAt == 0 {
		if !a.sendEmailCode(w, "reset", email, user) {
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// Call only after checking the email or Telegram challenge. Switching
// recovery methods must not reset the attempt limit for the same account.
func (a *server) resetSecondFactor(w http.ResponseWriter, user *store.User, code string) (int64, bool) {
	if user.TotpSecret == "" {
		return 0, true
	}
	if strings.TrimSpace(code) == "" {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error": "Введите код из приложения-аутентификатора", "needTotp": true,
		})
		return 0, false
	}
	if !a.userLimit(user.ID, "password-reset-totp", 5, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много попыток. Повторите через минуту").write(w)
		return 0, false
	}
	step, ok := totpStep(user.TotpSecret, code, time.Now())
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error": "Неверный код из приложения-аутентификатора", "needTotp": true,
		})
	}
	return step, ok
}

func (a *server) passwordReset(w http.ResponseWriter, r *http.Request) {
	if !a.authLimit(r, "password-reset") {
		fail(http.StatusTooManyRequests, "Слишком много попыток. Попробуйте позже").write(w)
		return
	}
	var body struct {
		Email    string `json:"email"`
		Code     string `json:"code"`
		Password string `json:"password"`
		TotpCode string `json:"totpCode"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	email := normalizeEmail(body.Email)
	if !validEmail(email) {
		fail(http.StatusBadRequest, "Проверьте адрес почты").write(w)
		return
	}
	if !auth.ValidPassword(body.Password) {
		fail(http.StatusBadRequest, "Пароль должен быть от 8 до 128 символов").write(w)
		return
	}
	user, err := a.store.UserByEmail(email)
	if err != nil || user == nil || user.DeletedAt != 0 {
		fail(http.StatusBadRequest, "Неверный код из письма").write(w)
		return
	}
	if err := a.requireMail(); err != nil {
		fail(http.StatusServiceUnavailable, err.Error()).write(w)
		return
	}
	result, finish := a.mail.ReserveReset(email, emailCodeBinding(user), body.Code)
	if !emailCodeResult(w, result) {
		return
	}
	committed := false
	defer func() { finish(committed) }()

	totpStepValue, ok := a.resetSecondFactor(w, user, body.TotpCode)
	if !ok {
		return
	}
	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	err = a.store.CompleteEmailPasswordReset(user, hash, totpStepValue)
	if errors.Is(err, store.ErrCredentialsChanged) {
		fail(http.StatusConflict, "Данные аккаунта изменились. Запросите новый код").write(w)
		return
	}
	if errors.Is(err, store.ErrTotpStepAlreadyUsed) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error":    "Код аутентификатора уже использован. Введите следующий код из приложения. Новый код из письма не нужен.",
			"needTotp": true,
		})
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	committed = true
	a.hub.CloseUserSessions(user.ID)
	_ = a.store.AddSecurityEvent(user.ID, "password.reset", "", clientIP(r))
	a.finishPasswordReset(w, r, user, hash)
}

// Reset has already committed. A failed automatic sign-in must never send
// the user back to an already consumed email or Telegram challenge.
func (a *server) finishPasswordReset(w http.ResponseWriter, r *http.Request, user *store.User, hash string) {
	w.Header().Set("Cache-Control", "no-store")
	if user.TotpSecret == "" && user.BannedAt == 0 && user.SuspendedAt == 0 {
		user.PasswordHash = hash
		if self, err := a.self(user); err == nil {
			if token, err := a.openSession(user, r); err == nil {
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "token": token, "user": self})
				return
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "needLogin": true})
}

func (a *server) emailCode(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	if !a.authLimit(r, "email-code") {
		fail(http.StatusTooManyRequests, "Слишком много запросов кодов. Попробуйте позже").write(w)
		return
	}
	var body struct {
		Email string `json:"email"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	email := normalizeEmail(body.Email)
	if !validEmail(email) {
		fail(http.StatusBadRequest, "Проверьте адрес почты").write(w)
		return
	}
	if existing, err := a.store.UserByEmail(email); err == nil && existing != nil && existing.ID != user.ID {
		fail(http.StatusConflict, "Эта почта уже зарегистрирована").write(w)
		return
	}
	if !a.sendEmailCode(w, "link", email, user) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *server) updateEmail(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	session, _ := r.Context().Value(sessionKey).(*store.Session)
	if session == nil {
		fail(http.StatusUnauthorized, "Войдите заново").write(w)
		return
	}
	if r.Method == http.MethodDelete {
		var body struct {
			CurrentPassword string `json:"currentPassword"`
			TotpCode        string `json:"totpCode"`
		}
		if err := decode(r, &body); err != nil {
			fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
			return
		}
		if !a.verifyEmailChangeAuth(w, r, user, session, body.CurrentPassword, body.TotpCode) {
			return
		}
		a.saveEmail(w, user, session.ID, "", "")
		return
	}
	var body struct {
		Email           string `json:"email"`
		Code            string `json:"code"`
		NewPassword     string `json:"newPassword"`
		CurrentPassword string `json:"currentPassword"`
		TotpCode        string `json:"totpCode"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	email := normalizeEmail(body.Email)
	if !validEmail(email) {
		fail(http.StatusBadRequest, "Проверьте адрес почты").write(w)
		return
	}
	if err := a.requireMail(); err != nil {
		fail(http.StatusServiceUnavailable, err.Error()).write(w)
		return
	}
	if !a.verifyEmailChangeAuth(w, r, user, session, body.CurrentPassword, body.TotpCode) {
		return
	}
	if user.PasswordHash == "" && !auth.ValidPassword(body.NewPassword) {
		fail(http.StatusBadRequest, "Придумайте пароль для аккаунта: от 8 до 128 символов").write(w)
		return
	}
	if !a.verifyEmailCode(w, "link", email, body.Code, user) {
		return
	}
	var hash string
	if user.PasswordHash == "" {
		var err error
		hash, err = auth.HashPassword(body.NewPassword)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
	}
	a.saveEmail(w, user, session.ID, email, hash)
}

func (a *server) saveEmail(w http.ResponseWriter, user *store.User, sessionID, email, hash string) {
	if err := a.store.ChangeEmail(user, sessionID, email, hash); err != nil {
		if errors.Is(err, store.ErrCredentialsChanged) || errors.Is(err, store.ErrNotFound) {
			fail(http.StatusConflict, "Данные аккаунта изменились. Войдите заново").write(w)
			return
		}
		fail(http.StatusInternalServerError, "Не удалось изменить почту").write(w)
		return
	}
	a.respondSelf(w, user.ID)
}

// Changing an account recovery address needs proof of the current account
// credentials. Passwordless OAuth accounts can only do it shortly after login.
func (a *server) verifyEmailChangeAuth(w http.ResponseWriter, r *http.Request, user *store.User, session *store.Session, password, totpCode string) bool {
	if !a.authLimit(r, "email-change-auth") {
		fail(http.StatusTooManyRequests, "Слишком много попыток. Попробуйте позже").write(w)
		return false
	}
	if user.PasswordHash != "" {
		if !auth.VerifyPassword(password, user.PasswordHash) {
			fail(http.StatusForbidden, "Для этого действия подтвердите текущий пароль").write(w)
			return false
		}
		if user.TotpSecret != "" && !a.secondFactorOK(user, totpCode) {
			fail(http.StatusForbidden, "Введите действующий код двухфакторной аутентификации").write(w)
			return false
		}
		return true
	}
	const recentLogin = 10 * time.Minute
	if session == nil || session.CreatedAt <= 0 || time.Since(time.UnixMilli(session.CreatedAt)) < 0 || time.Since(time.UnixMilli(session.CreatedAt)) > recentLogin {
		fail(http.StatusForbidden, "Для аккаунта без пароля войдите заново и повторите действие в течение 10 минут").write(w)
		return false
	}
	if user.TotpSecret != "" && !a.secondFactorOK(user, totpCode) {
		fail(http.StatusForbidden, "Введите действующий код двухфакторной аутентификации").write(w)
		return false
	}
	return true
}

func (a *server) respondSelf(w http.ResponseWriter, userID int64) {
	fresh, err := a.store.UserByID(userID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	self, err := a.self(fresh)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, self)
}

// registerBody — общая форма регистрации: по логину или по почте с кодом.
type registerBody struct {
	Username    string `json:"username"`
	Password    string `json:"password"`
	DisplayName string `json:"displayName"`
	InviteCode  string `json:"inviteCode"`
	Email       string `json:"email"`
	Code        string `json:"code"`
}
