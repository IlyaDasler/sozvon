package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/mail"
	"sozvon/server/internal/store"
)

func TestPasswordResetWithVerifiedEmail(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	for _, domain := range []string{"gmail.com", "yandex.ru"} {
		t.Run(domain, func(t *testing.T) {
			outbox := filepath.Join(t.TempDir(), "mail.jsonl")
			app := &server{
				store: st, secret: []byte("email-reset-test"), limits: newLimiter(),
				mail: mail.New(mail.Options{TestFile: outbox}),
			}
			app.cfg.AuthRateLimit = 3
			email := "12345678901@" + domain
			user, err := st.CreateUserWithEmail("mail-"+domain, "", "Test", "#0090ff", email, email)
			if err != nil {
				t.Fatal(err)
			}
			post := func(handler http.HandlerFunc, fields map[string]string) *httptest.ResponseRecorder {
				req, err := json.Marshal(fields)
				if err != nil {
					t.Fatal(err)
				}
				rec := httptest.NewRecorder()
				handler(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(req)))
				return rec
			}
			if rec := post(app.passwordCode, map[string]string{"email": " " + email + " "}); rec.Code != http.StatusOK {
				t.Fatalf("request code: %d %s", rec.Code, rec.Body.String())
			}
			// A repeated request after losing the response should keep the
			// first message and give the same guidance for either address.
			for _, address := range []string{email, "unregistered@" + domain} {
				rec := post(app.passwordCode, map[string]string{"email": address})
				if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"ok":true}` {
					t.Fatalf("retry after lost response: %d", rec.Code)
				}
			}
			if rec := post(app.passwordCode, map[string]string{"email": email}); rec.Code != http.StatusTooManyRequests {
				t.Fatalf("IP limit after retries: %d", rec.Code)
			}
			message, err := os.ReadFile(outbox)
			if err != nil {
				t.Fatal(err)
			}
			var delivered struct{ To, Code, Purpose string }
			if err := json.Unmarshal(message, &delivered); err != nil || delivered.To != email || delivered.Purpose != "reset" || len(delivered.Code) != 6 {
				t.Fatalf("invalid reset email: %v", err)
			}
			fields := map[string]string{"email": email, "password": "семьбук", "code": delivered.Code}
			if rec := post(app.passwordReset, fields); rec.Code != http.StatusBadRequest {
				t.Fatalf("short password: %d", rec.Code)
			}
			fields["password"] = " " + strings.Repeat("🦉", 126) + " "
			if rec := post(app.passwordReset, fields); rec.Code != http.StatusOK {
				t.Fatalf("reset: %d %s", rec.Code, rec.Body.String())
			}
			updated, err := st.UserByID(user.ID)
			if err != nil || !auth.VerifyPassword(fields["password"], updated.PasswordHash) {
				t.Fatal("new password was not saved")
			}
			if rec := post(app.passwordReset, fields); rec.Code != http.StatusBadRequest {
				t.Fatalf("replayed reset: %d", rec.Code)
			}
		})
	}
}

func TestEmailResetRetryAfterUsedAuthenticatorCode(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}

	const email = "retry@example.test"
	outbox := filepath.Join(t.TempDir(), "mail.jsonl")
	app := &server{store: st, secret: []byte("email-reset-test"), limits: newLimiter(), mail: mail.New(mail.Options{TestFile: outbox})}
	user, err := st.CreateUserWithEmail("retry", "original", "Test", "#0090ff", email, email)
	if err != nil {
		t.Fatal(err)
	}
	step := time.Now().Unix() / 30
	var secret, used, next string
	for used == next {
		secret, err = totpSecret()
		if err != nil {
			t.Fatal(err)
		}
		used, err = totpCode(secret, uint64(step))
		if err != nil {
			t.Fatal(err)
		}
		next, err = totpCode(secret, uint64(step+1))
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := st.EnableTotp(user.ID, secret, ""); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.UseTotpStep(user.ID, step); err != nil || !ok {
		t.Fatal("cannot mark first step used")
	}
	fields := map[string]string{"email": email}
	post := func(handler http.HandlerFunc) *httptest.ResponseRecorder {
		body, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		handler(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body)))
		return rec
	}
	if rec := post(app.passwordCode); rec.Code != http.StatusOK {
		t.Fatalf("request: %d", rec.Code)
	}
	message, err := os.ReadFile(outbox)
	if err != nil {
		t.Fatal(err)
	}
	var delivered struct{ Code string }
	if err := json.Unmarshal(message, &delivered); err != nil || len(delivered.Code) != 6 {
		t.Fatal("missing email challenge")
	}
	fields["password"], fields["code"] = "reset-password", delivered.Code
	fields["code"] = "wrong"
	if rec := post(app.passwordReset); rec.Code != http.StatusBadRequest || strings.Contains(rec.Body.String(), "needTotp") {
		t.Fatal("second factor exposed before email verification")
	}
	fields["code"] = delivered.Code
	if rec := post(app.passwordReset); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"needTotp":true`) {
		t.Fatal("missing second factor prompt")
	}
	fields["totpCode"] = used
	if rec := post(app.passwordReset); rec.Code != http.StatusUnauthorized {
		t.Fatalf("used authenticator code: %d", rec.Code)
	}
	if u, err := st.UserByID(user.ID); err != nil || u.PasswordHash != "original" {
		t.Fatal("failed attempt changed password")
	}
	fields["totpCode"] = next
	if rec := post(app.passwordReset); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"needLogin":true`) {
		t.Fatalf("same email, fresh authenticator code: %d", rec.Code)
	}
	fields["password"] = "another-password"
	if rec := post(app.passwordReset); rec.Code != http.StatusBadRequest {
		t.Fatalf("replayed email: %d", rec.Code)
	}
	if u, err := st.UserByID(user.ID); err != nil || !auth.VerifyPassword("reset-password", u.PasswordHash) {
		t.Fatal("expected only the first successful reset")
	}
}

func TestResetCodeFollowsOriginalAccountOnly(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	for _, scenario := range []string{"new-owner", "changed-password", "link"} {
		t.Run(scenario, func(t *testing.T) {
			outbox := filepath.Join(t.TempDir(), "mail.jsonl")
			app := &server{store: st, secret: []byte("email-reset-test"), limits: newLimiter(), mail: mail.New(mail.Options{TestFile: outbox})}
			email := scenario + "@example.test"
			user, err := st.CreateUserWithEmail(scenario, "original", "Test", "#0090ff", email, email)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.CreateSession(scenario, user.ID, "desktop"); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			body, _ := json.Marshal(map[string]string{"email": email})
			req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
			if scenario == "link" {
				app.emailCode(rec, req.WithContext(context.WithValue(req.Context(), userKey, user)))
			} else {
				app.passwordCode(rec, req)
			}
			if rec.Code != http.StatusOK {
				t.Fatalf("request: %d", rec.Code)
			}
			data, err := os.ReadFile(outbox)
			if err != nil {
				t.Fatal(err)
			}
			var delivered struct{ Code, Purpose string }
			if json.Unmarshal(data, &delivered) != nil || len(delivered.Code) != 6 {
				t.Fatal("missing test email")
			}
			switch scenario {
			case "link":
				if delivered.Purpose != "link" {
					t.Fatal("link must not be a registration email")
				}
				return
			case "new-owner":
				if err := st.ChangeEmail(user, scenario, "", ""); err != nil {
					t.Fatal(err)
				}
				if _, err := st.CreateUserWithEmail("replacement", "current", "Replacement", "#0090ff", email, email); err != nil {
					t.Fatal(err)
				}
			case "changed-password":
				if err := st.ChangePasswordAndRevokeOtherSessions(user, scenario, "current", nil); err != nil {
					t.Fatal(err)
				}
			}
			body, _ = json.Marshal(map[string]string{"email": email, "code": delivered.Code, "password": "other-password"})
			rec = httptest.NewRecorder()
			app.passwordReset(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body)))
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("expected expired code, got %d", rec.Code)
			}
			current, err := st.UserByEmail(email)
			if err != nil || current.PasswordHash != "current" {
				t.Fatal("stale confirmation changed credentials")
			}
		})
	}
}
