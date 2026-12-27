package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestPublicKeyChangeNeedsPassword(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("key-change-secret"), limits: newLimiter(), hub: realtime.NewHub(), keySigningKey: ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize))}
	hash, _ := auth.HashPassword("test-pass-1")
	user, err := st.CreateUser("keychange", hash, "Ключ", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("keychange-current", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}

	put := func(key, password string) int {
		body, _ := json.Marshal(map[string]any{"publicKey": key, "password": password})
		req := httptest.NewRequest(http.MethodPut, "/api/me/key", bytes.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), userKey, user))
		req = req.WithContext(context.WithValue(req.Context(), sessionKey, &store.Session{ID: "keychange-current", UserID: user.ID}))
		rec := httptest.NewRecorder()
		app.setMyKey(rec, req)
		return rec.Code
	}
	first := "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
	second := "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="
	if code := put(first, ""); code != http.StatusUnauthorized {
		t.Fatalf("first key without password: %d", code)
	}
	if code := put(first, "test-pass-1"); code != http.StatusOK {
		t.Fatalf("first key with password: %d", code)
	}
	if code := put(second, ""); code != http.StatusUnauthorized {
		t.Fatalf("change without password: %d", code)
	}
	if code := put(second, "wrong"); code != http.StatusUnauthorized {
		t.Fatalf("wrong password: %d", code)
	}
	if code := put(second, "test-pass-1"); code != http.StatusOK {
		t.Fatalf("correct password: %d", code)
	}
}

func TestPublicKeyChangeNeedsTotp(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("key-totp-secret"), limits: newLimiter(), hub: realtime.NewHub(), keySigningKey: ed25519.NewKeyFromSeed(bytes.Repeat([]byte{1}, ed25519.SeedSize))}
	hash, _ := auth.HashPassword("test-pass-1")
	user, err := st.CreateUser("keytotp", hash, "Ключ", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("keytotp-current", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	put := func(key, code string) int {
		body, _ := json.Marshal(map[string]any{"publicKey": key, "password": "test-pass-1", "totpCode": code})
		req := httptest.NewRequest(http.MethodPut, "/api/me/key", bytes.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), userKey, user))
		req = req.WithContext(context.WithValue(req.Context(), sessionKey, &store.Session{ID: "keytotp-current", UserID: user.ID}))
		rec := httptest.NewRecorder()
		app.setMyKey(rec, req)
		return rec.Code
	}
	first := "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
	second := "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="
	if code := put(first, ""); code != http.StatusOK {
		t.Fatalf("first key: %d", code)
	}
	secret, _ := totpSecret()
	if err := st.EnableTotp(user.ID, secret, "recovery"); err != nil {
		t.Fatal(err)
	}
	if code := put(second, ""); code != http.StatusForbidden {
		t.Fatalf("change without totp: %d", code)
	}
	code, _ := totpCode(secret, uint64(time.Now().Unix()/30))
	if rc := put(second, code); rc != http.StatusOK {
		t.Fatalf("change with totp: %d", rc)
	}
}
