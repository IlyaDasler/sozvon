package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestKeyBackupClientCompatibilityUsesExplicitAndroidCapability(t *testing.T) {
	cases := []struct {
		name       string
		version    string
		userAgent  string
		capability string
		tooOld     bool
	}{
		{name: "web with backup support", capability: "web-key-backup-v1", tooOld: false},
		{name: "unknown browser", tooOld: true},
		{name: "old desktop with web flag", version: "3.5.0", capability: "web-key-backup-v1", tooOld: true},
		{name: "current desktop", version: "3.8.6", tooOld: false},
		{name: "old desktop", version: "3.5.0", tooOld: true},
		{name: "Android without capability", version: "1.0.383", userAgent: "Mozilla/5.0 (Linux; Android 15; wv)", tooOld: true},
		{name: "Android with backup capability", version: "1.0.383", userAgent: "Mozilla/5.0 (Linux; Android 15; wv)", capability: "key-backup-v1", tooOld: false},
		{name: "unknown Android capability", version: "1.0.383", userAgent: "Mozilla/5.0 (Linux; Android 15; wv)", capability: "key-backup-v2", tooOld: true},
		{name: "desktop cannot claim Android backup capability", version: "3.5.0", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", capability: "key-backup-v1", tooOld: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target := "/api/key-backup"
			if tc.capability != "" {
				target += "?capability=" + tc.capability
			}
			r := httptest.NewRequest("POST", target, nil)
			r.Header.Set("X-Client-Version", tc.version)
			r.Header.Set("User-Agent", tc.userAgent)
			if got := keyBackupClientTooOld(r); got != tc.tooOld {
				t.Fatalf("keyBackupClientTooOld() = %v, want %v", got, tc.tooOld)
			}
		})
	}
}

func TestKeyBackupOverwriteRequiresFreshTotpWhenEnabled(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	passwordHash, err := auth.HashPassword("test-pass-1")
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("backup-owner", passwordHash, "Backup owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	secret, err := totpSecret()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnableTotp(user.ID, secret, "[]"); err != nil {
		t.Fatal(err)
	}
	user, err = st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), hub: realtime.NewHub()}
	if err := st.CreateSession("active", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	put := func(totpCode string) int {
		body, _ := json.Marshal(keyBackupBody{Password: "test-pass-1", TotpCode: totpCode, Salt: "salt", IV: "iv", CT: "ciphertext", Iterations: 310_000})
		req := httptest.NewRequest(http.MethodPut, "/api/key-backup", bytes.NewReader(body))
		req.Header.Set("X-Client-Version", "3.8.7")
		req = req.WithContext(context.WithValue(req.Context(), userKey, user))
		req = req.WithContext(context.WithValue(req.Context(), sessionKey, &store.Session{ID: "active", UserID: user.ID}))
		rec := httptest.NewRecorder()
		app.keyBackupPut(rec, req)
		return rec.Code
	}
	if code := put(""); code != http.StatusForbidden {
		t.Fatalf("missing TOTP: got %d, want 403", code)
	}
	code, err := totpCode(secret, uint64(time.Now().Unix()/30))
	if err != nil {
		t.Fatal(err)
	}
	if status := put(code); status != http.StatusOK {
		t.Fatalf("backup with TOTP: got %d, want 200", status)
	}
	if status := put(code); status != http.StatusUnauthorized {
		t.Fatalf("replayed TOTP: got %d, want 401", status)
	}
}

func TestKeyBackupReadRateLimitIsPerAccountAcrossClientIPs(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("correct-password")
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("backup-limit", hash, "Backup Limit", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter()}
	for i := 1; i <= 10; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/key-backup/read", bytes.NewBufferString(`{"password":"wrong-password"}`))
		req.RemoteAddr = "203.0.113." + strconv.Itoa(i) + ":1234"
		req.Header.Set("X-Client-Version", "3.8.7")
		req = req.WithContext(context.WithValue(req.Context(), userKey, user))
		rec := httptest.NewRecorder()
		app.keyBackupRead(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d from distinct IP: got %d, want 401", i, rec.Code)
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/api/key-backup/read", bytes.NewBufferString(`{"password":"correct-password"}`))
	req.RemoteAddr = "203.0.113.99:1234"
	req.Header.Set("X-Client-Version", "3.8.7")
	req = req.WithContext(context.WithValue(req.Context(), userKey, user))
	rec := httptest.NewRecorder()
	app.keyBackupRead(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("11th read across distinct IPs: got %d, want 429", rec.Code)
	}
}

func TestLoginIncludesOnlyAuthenticatedAccountBackup(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), hub: realtime.NewHub()}
	app.cfg.AuthRateLimit = 100
	hash, err := auth.HashPassword("test-pass-1")
	if err != nil {
		t.Fatal(err)
	}
	const phone = "+79990000001"
	const email = "backup@example.org"
	user, err := st.CreateUserWithEmail("backup-login", hash, "Backup login", "#0090ff", email, email)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserPhone(user.ID, app.phoneDigest(phone), "", 7); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("active", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	b := store.KeyBackup{Salt: "salt", IV: "iv", CT: "sealed-key", Iterations: 310_000, LegacyCT: "legacy-key"}
	if err := st.PutKeyBackup(user, "active", b); err != nil {
		t.Fatal(err)
	}
	login := func(name, password, code string, include bool, status int, wantBackup bool) {
		t.Helper()
		data, _ := json.Marshal(map[string]any{"username": name, "password": password, "totpCode": code, "includeKeyBackup": include})
		req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(data))
		req.Header.Set("X-Client-Version", "4.0.0")
		rec := httptest.NewRecorder()
		app.login(rec, req)
		if rec.Code != status || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("login status %d, want %d", rec.Code, status)
		}
		var result struct {
			KeyBackup *keyBackupBody
			Token     string
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if (result.Token != "") != (status == 200) || (result.KeyBackup != nil) != wantBackup || bytes.Contains(rec.Body.Bytes(), []byte("legacy-key")) {
			t.Fatal("unexpected session or backup disclosure")
		}
		if wantBackup && (result.KeyBackup.CT != b.CT || result.KeyBackup.Iterations != b.Iterations || result.KeyBackup.Salt != b.Salt || result.KeyBackup.IV != b.IV) {
			t.Fatal("unexpected login backup")
		}
	}
	login(user.Username, "test-pass-1", "", false, 200, false)
	login(phone, "wrong", "", true, 401, false)
	login(phone, "test-pass-1", "", true, 200, true)
	login(email, "test-pass-1", "", true, 200, true)
	secret, err := totpSecret()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnableTotp(user.ID, secret, "[]"); err != nil {
		t.Fatal(err)
	}
	login(user.Username, "test-pass-1", "", true, 403, false)
	code, err := totpCode(secret, uint64(time.Now().Unix()/30))
	if err != nil {
		t.Fatal(err)
	}
	login(user.Username, "test-pass-1", code, true, 200, true)
	login(user.Username, "test-pass-1", code, true, 401, false)
}
