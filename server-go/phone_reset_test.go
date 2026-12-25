package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/config"
	"sozvon/server/internal/store"
)

func TestPasswordResetByTelegram(t *testing.T) {
	t.Run("legacy", func(t *testing.T) { checkTelegramReset(t, false) })
	t.Run("sign in", func(t *testing.T) { checkTelegramReset(t, true) })
}

func checkTelegramReset(t *testing.T, signIn bool) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("phone-reset-secret"), limits: newLimiter()}
	app.dummyHash, _ = auth.HashPassword(auth.RandomID(16))
	oldHash, _ := auth.HashPassword("old-pass-1")
	user, err := st.CreateUser("resetphone", oldHash, "Сброс", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserPhone(user.ID, app.phoneDigest("+79990002233"), "", 0); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("phone-reset-session", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAdminSession("phone-reset-admin-session", user.ID, time.Now().Add(time.Hour).UnixMilli(), "", ""); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	signup := store.PhoneSignup{
		ID: "reset-api", PhoneHMAC: app.phoneDigest("+79990002233"), UserID: user.ID, Purpose: "reset",
		Username: "reset-ui", DisplayName: "Сброс",
		TokenHash: tokenHash("reset-start"), PollHash: tokenHash("reset-poll"),
		CreatedAt: now, ExpiresAt: now + 600,
	}
	if err := st.CreatePhoneSignup(signup); err != nil {
		t.Fatal(err)
	}
	if err := st.BindPhoneSignupChat(signup.ID, 99); err != nil {
		t.Fatal(err)
	}
	if err := st.MarkPhoneSignupVerified(signup.ID, 99); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{"id": signup.ID, "secret": "reset-poll", "password": "new-pass-2", "signIn": signIn})
	rec := httptest.NewRecorder()
	app.passwordPhoneReset(rec, httptest.NewRequest(http.MethodPost, "/api/password/phone/reset", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body.String())
	}
	if chat, err := st.TelegramRecoveryChat(user.ID, signup.PhoneHMAC); err != nil || chat != 99 {
		t.Fatalf("recovery chat after contact confirmation: %d, %v", chat, err)
	}
	if _, err := st.PhoneSignupByID(signup.ID); !errors.Is(err, store.ErrPhoneSignupNotFound) {
		t.Fatalf("reset request was not consumed: %v", err)
	}
	var result struct {
		Token string
		User  selfJSON
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	want := 0
	if signIn {
		want = 1
		if result.User.ID != user.ID || result.Token == "" || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("missing reset session")
		}
	} else if result.Token != "" {
		t.Fatal("legacy reset created a session")
	}
	if sessions, err := st.SessionsOf(user.ID); err != nil || len(sessions) != want || (signIn && sessions[0].ID == "phone-reset-session") {
		t.Fatal("unexpected sessions after reset")
	}
	if _, err := st.AdminSessionByToken("phone-reset-admin-session"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("password reset left admin session: %v", err)
	}
	loginBody, _ := json.Marshal(map[string]any{"username": "resetphone", "password": "new-pass-2"})
	loginRec := httptest.NewRecorder()
	app.login(loginRec, httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(loginBody)))
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login new password: %d %s", loginRec.Code, loginRec.Body.String())
	}
}

func TestPasswordPhoneResetRateLimitedByIP(t *testing.T) {
	app := &server{cfg: config.Config{AuthRateLimit: 2}, limits: newLimiter()}
	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/password/phone/reset", bytes.NewBufferString("{}"))
		rec := httptest.NewRecorder()
		app.passwordPhoneReset(rec, req)
		if i < 2 && rec.Code != http.StatusBadRequest {
			t.Fatalf("attempt %d: want validation response, got %d %s", i+1, rec.Code, rec.Body.String())
		}
		if i == 2 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("third attempt should be rate limited, got %d %s", rec.Code, rec.Body.String())
		}
	}
}

func TestPasswordResetWithTelegramCode(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	type message struct {
		ChatID int64  `json:"chat_id"`
		Text   string `json:"text"`
	}
	delivered := make(chan message, 1)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m message
		if r.URL.Path != "/bot123:test/sendMessage" || json.NewDecoder(r.Body).Decode(&m) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		delivered <- m
		_, _ = w.Write([]byte(`{"ok":true,"result":{}}`))
	}))
	t.Cleanup(bot.Close)
	app := &server{
		store: st, secret: []byte("phone-reset-code"), limits: newLimiter(),
		telegramToken: "123:test", telegramAPIBase: bot.URL, telegramBotUsername: "test_bot",
	}
	phone := "+79990002233"
	user, err := st.CreateUser("telegram-code", "old-hash", "Test", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserPhone(user.ID, app.phoneDigest(phone), "", 42); err != nil {
		t.Fatal(err)
	}
	totp, err := totpSecret()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnableTotp(user.ID, totp, ""); err != nil {
		t.Fatal(err)
	}
	start := httptest.NewRecorder()
	app.passwordPhoneStart(start, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"phone":"`+phone+`","telegramCode":true}`)))
	var challenge struct{ ID, Secret string }
	if start.Code != http.StatusOK || json.Unmarshal(start.Body.Bytes(), &challenge) != nil || challenge.ID == "" || challenge.Secret == "" {
		t.Fatalf("start: %d %s", start.Code, start.Body.String())
	}
	var code string
	select {
	case m := <-delivered:
		code = regexp.MustCompile(`\b[0-9]{6}\b`).FindString(m.Text)
		if m.ChatID != 42 || code == "" {
			t.Fatalf("unexpected Telegram message: %+v", m)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("bot did not receive a code")
	}
	reset := func(secret, telegramCode, secondFactor string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{
			"signIn": true,
			"id":     challenge.ID, "secret": secret, "code": telegramCode, "totpCode": secondFactor, "password": "new-password",
		})
		rec := httptest.NewRecorder()
		app.passwordPhoneReset(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body)))
		return rec
	}
	if rec := reset("other-device", code, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("reset from a different device: %d", rec.Code)
	}
	if rec := reset(challenge.Secret, code, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("missing second factor: %d %s", rec.Code, rec.Body.String())
	}
	secondFactor, err := totpCode(totp, uint64(time.Now().Unix()/30))
	if err != nil {
		t.Fatal(err)
	}
	if rec := reset(challenge.Secret, code, secondFactor); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"needLogin":true`) || strings.Contains(rec.Body.String(), `"token"`) {
		t.Fatalf("reset with both codes: %d %s", rec.Code, rec.Body.String())
	}
	if rec := reset(challenge.Secret, code, secondFactor); rec.Code != http.StatusNotFound {
		t.Fatalf("replayed reset: %d", rec.Code)
	}
}
