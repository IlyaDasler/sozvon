package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/config"
	"sozvon/server/internal/store"
)

func TestPasswordResetByTelegram(t *testing.T) {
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
	if err := st.SetUserPhone(user.ID, app.phoneDigest("+79990002233"), ""); err != nil {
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
	body, _ := json.Marshal(map[string]any{"id": signup.ID, "secret": "reset-poll", "password": "new-pass-2"})
	rec := httptest.NewRecorder()
	app.passwordPhoneReset(rec, httptest.NewRequest(http.MethodPost, "/api/password/phone/reset", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body.String())
	}
	if _, err := st.PhoneSignupByID(signup.ID); !errors.Is(err, store.ErrPhoneSignupNotFound) {
		t.Fatalf("reset request was not consumed: %v", err)
	}
	if sessions, err := st.SessionsOf(user.ID); err != nil || len(sessions) != 0 {
		t.Fatalf("password reset left active sessions: %+v err=%v", sessions, err)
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
