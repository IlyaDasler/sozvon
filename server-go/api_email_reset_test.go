package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
