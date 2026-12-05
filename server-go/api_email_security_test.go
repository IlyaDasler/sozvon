package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

func TestUnlinkEmailRejectsRequestWithoutCurrentPassword(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("correct-password-42")
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUserWithEmail("email_security", hash, "Email Security", "#0090ff", "owner@example.com", "owner@example.com")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter()}
	request := httptest.NewRequest(http.MethodDelete, "/api/me/email", strings.NewReader(`{"currentPassword":"wrong"}`))
	ctx := context.WithValue(request.Context(), userKey, user)
	ctx = context.WithValue(ctx, sessionKey, &store.Session{ID: "active", UserID: user.ID, CreatedAt: time.Now().UnixMilli()})
	response := httptest.NewRecorder()
	app.updateEmail(response, request.WithContext(ctx))
	if response.Code != http.StatusForbidden {
		t.Fatalf("unlink status = %d, want 403: %s", response.Code, response.Body.String())
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if fresh.Email != "owner@example.com" {
		t.Fatalf("failed reauthentication changed email to %q", fresh.Email)
	}
}

func TestEmailChangeRequiresCurrentPassword(t *testing.T) {
	hash, err := auth.HashPassword("correct-password-42")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{limits: newLimiter()}
	user := &store.User{ID: 7, PasswordHash: hash}
	request := httptest.NewRequest(http.MethodPut, "/api/me/email", strings.NewReader(`{}`))

	response := httptest.NewRecorder()
	if app.verifyEmailChangeAuth(response, request, user, nil, "wrong-password", "") {
		t.Fatal("wrong password accepted for email change")
	}
	if response.Code != http.StatusForbidden {
		t.Fatalf("wrong password status = %d, want 403", response.Code)
	}

	response = httptest.NewRecorder()
	if !app.verifyEmailChangeAuth(response, request, user, nil, "correct-password-42", "") {
		t.Fatalf("correct password rejected: %s", response.Body.String())
	}
}

func TestPasswordlessEmailChangeRequiresRecentLogin(t *testing.T) {
	app := &server{limits: newLimiter()}
	user := &store.User{ID: 8}
	request := httptest.NewRequest(http.MethodPut, "/api/me/email", strings.NewReader(`{}`))

	response := httptest.NewRecorder()
	oldSession := &store.Session{ID: "old", UserID: user.ID, CreatedAt: time.Now().Add(-11 * time.Minute).UnixMilli()}
	if app.verifyEmailChangeAuth(response, request, user, oldSession, "", "") {
		t.Fatal("passwordless account with old session was allowed to change email")
	}
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), "войдите заново") {
		t.Fatalf("old session response = %d %s", response.Code, response.Body.String())
	}

	response = httptest.NewRecorder()
	newSession := &store.Session{ID: "new", UserID: user.ID, CreatedAt: time.Now().Add(-time.Minute).UnixMilli()}
	if !app.verifyEmailChangeAuth(response, request, user, newSession, "", "") {
		t.Fatalf("recently authenticated passwordless account rejected: %s", response.Body.String())
	}
}
