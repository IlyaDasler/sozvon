package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

func TestAccountDeleteRequiresConfirmationAndPasswordThenCanRestore(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("CorrectHorse-42")
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("soft-delete-flow", hash, "Delete Flow", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("account-delete-test-secret")}
	delete := func(password, confirm string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"password": password, "confirm": confirm})
		request := httptest.NewRequest(http.MethodPost, "/api/account/delete", bytes.NewReader(body))
		request = request.WithContext(context.WithValue(request.Context(), userKey, user))
		response := httptest.NewRecorder()
		app.accountDelete(response, request)
		return response
	}
	if response := delete("CorrectHorse-42", "wrong"); response.Code != http.StatusBadRequest {
		t.Fatalf("bad confirmation status = %d, want 400", response.Code)
	}
	if response := delete("wrong-password", "УДАЛИТЬ"); response.Code != http.StatusUnauthorized {
		t.Fatalf("bad password status = %d, want 401", response.Code)
	}
	if stillActive, err := st.UserByID(user.ID); err != nil || stillActive.DeletedAt != 0 {
		t.Fatalf("rejected deletion changed account state: user=%+v err=%v", stillActive, err)
	}
	response := delete("CorrectHorse-42", " УДАЛИТЬ ")
	if response.Code != http.StatusOK {
		t.Fatalf("confirmed deletion status = %d, want 200: %s", response.Code, response.Body.String())
	}
	var deletion struct {
		DeletedAt    int64 `json:"deletedAt"`
		RestoreUntil int64 `json:"restoreUntil"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &deletion); err != nil {
		t.Fatal(err)
	}
	if deletion.DeletedAt == 0 || deletion.RestoreUntil-deletion.DeletedAt != accountRestoreDays*86400 {
		t.Fatalf("unexpected deletion recovery window: %+v", deletion)
	}
	deleted, err := st.UserByID(user.ID)
	if err != nil || deleted.DeletedAt != deletion.DeletedAt {
		t.Fatalf("account deletion was not persisted: user=%+v err=%v", deleted, err)
	}
	if err := st.CreateSession("pending", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	protected := app.requireAuth(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{"GET", "/api/me", 204},
		{"PATCH", "/api/me", 403},
		{"POST", "/api/account/restore", 204},
		{"DELETE", "/api/sessions/current", 204},
		{"POST", "/api/key-backup/read", 403},
		{"POST", "/api/ws-ticket", 403},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+auth.SignToken(app.secret, user.ID, "pending"))
		rec := httptest.NewRecorder()
		protected.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s %s during deletion: got %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
	}
	request := httptest.NewRequest(http.MethodPost, "/api/account/restore", nil)
	request = request.WithContext(context.WithValue(request.Context(), userKey, deleted))
	response = httptest.NewRecorder()
	app.accountRestore(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("restore status = %d, want 200: %s", response.Code, response.Body.String())
	}
	restored, err := st.UserByID(user.ID)
	if err != nil || restored.DeletedAt != 0 {
		t.Fatalf("account was not restored: user=%+v err=%v", restored, err)
	}
}

func TestAccountRestoreRejectsExpiredDeletion(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("expired_restore", "scrypt$x$y", "Expired", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	deletedAt := time.Now().Add(-31 * 24 * time.Hour).Unix()
	if err := st.SoftDeleteUser(user.ID, deletedAt); err != nil {
		t.Fatal(err)
	}
	deleted, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("account-restore-secret")}
	request := httptest.NewRequest(http.MethodPost, "/api/account/restore", nil)
	request = request.WithContext(context.WithValue(request.Context(), userKey, deleted))
	response := httptest.NewRecorder()
	app.accountRestore(response, request)
	if response.Code != http.StatusGone {
		t.Fatalf("expired restore status = %d, want %d; body=%s", response.Code, http.StatusGone, response.Body.String())
	}
	stillDeleted, err := st.UserByID(user.ID)
	if err != nil || stillDeleted.DeletedAt != deletedAt {
		t.Fatalf("expired account was restored: user=%+v err=%v", stillDeleted, err)
	}
}
