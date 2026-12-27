package auth

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestSecretTightensExistingFilePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX permission bits are not enforced on Windows")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "secret.key")
	if err := os.WriteFile(path, []byte("existing-secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := Secret(dir)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "existing-secret" {
		t.Fatalf("secret = %q", got)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("secret.key permissions = %04o, want 0600", mode)
	}
}

func TestSecretRejectsSymlinkInsteadOfReadingOutsideDataDirectory(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "outside-secret")
	if err := os.WriteFile(outside, []byte("attacker-controlled"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "secret.key")); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("Windows did not allow creating a symlink in this environment: %v", err)
		}
		t.Fatal(err)
	}
	if _, err := Secret(dir); err == nil {
		t.Fatal("Secret accepted a symlink as the JWT secret")
	}
	body, err := os.ReadFile(outside)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "attacker-controlled" {
		t.Fatalf("outside target changed: %q", body)
	}
}

func TestSecretRejectsEmptyExistingFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "secret.key"), []byte(" \n\t"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Secret(dir); err == nil {
		t.Fatal("Secret accepted an empty signing key")
	}
}

func TestPasswordRoundTrip(t *testing.T) {
	hash, err := HashPassword("test-pass-1")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(hash, "scrypt$") {
		t.Fatalf("формат хеша не тот: %s", hash)
	}
	if !VerifyPassword("test-pass-1", hash) {
		t.Fatal("верный пароль не прошёл")
	}
	if VerifyPassword("другой", hash) {
		t.Fatal("неверный пароль прошёл")
	}
	if VerifyPassword("что угодно", "") {
		t.Fatal("пустой хеш не должен приниматься")
	}
}

func TestTokenRoundTrip(t *testing.T) {
	secret := []byte("secret-for-tests")
	token := SignToken(secret, 42, "abcdef")
	payload, err := ReadToken(secret, token)
	if err != nil {
		t.Fatal(err)
	}
	if payload.UID != 42 || payload.SID != "abcdef" {
		t.Fatalf("payload: %+v", payload)
	}
	if _, err := ReadToken([]byte("другой секрет"), token); err == nil {
		t.Fatal("чужой секрет принял токен")
	}
	if _, err := ReadToken(secret, "мусор"); err == nil {
		t.Fatal("мусор принят за токен")
	}
}

func TestExpiredToken(t *testing.T) {
	secret := []byte("secret")
	// Подписываем вручную просроченный payload
	payload := `eyJ1aWQiOjEsInNpZCI6ImEiLCJleHAiOjF9`
	expired := payload + "." + b64(sign(secret, payload))
	if _, err := ReadToken(secret, expired); err == nil {
		t.Fatal("просроченный токен принят")
	}
	_ = time.Now()
}

func TestDeviceNameUsesNativeClientVersion(t *testing.T) {
	got := DeviceNameWithVersion("Mozilla/5.0 (Linux; Android 16; SM-F966B) AppleWebKit/537.36", "1.0.367")
	if got != "Созвон 1.0.367 · Android" {
		t.Fatalf("device label = %q, want native app and platform", got)
	}
}

func TestAndroidWebViewWithoutVersionIsNotLabeledAsBrowser(t *testing.T) {
	webView := "Mozilla/5.0 (Linux; Android 16; SM-F966B; wv) AppleWebKit/537.36 Version/4.0 Chrome/140.0 Mobile Safari/537.36"
	if got := DeviceNameWithVersion(webView, ""); got != "Созвон · Android" {
		t.Fatalf("WebView device label = %q, want app and Android", got)
	}

	chrome := "Mozilla/5.0 (Linux; Android 16; SM-F966B) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36"
	if got := DeviceNameWithVersion(chrome, ""); got != "Браузер · Android" {
		t.Fatalf("Chrome device label = %q, want browser and Android", got)
	}
}

func TestUsernamesAllowUnicodeAndNormalizeForUniqueness(t *testing.T) {
	if !ValidUsername("Соломон Ицхакович") {
		t.Fatal("кириллица и пробелы должны быть допустимы")
	}
	if !ValidUsername("Solo Das") {
		t.Fatal("пробелы должны быть допустимы")
	}
	if ValidUsername("<script>") {
		t.Fatal("HTML-опасные знаки должны быть запрещены")
	}
	if ValidUsername("a\x00b") {
		t.Fatal("управляющие символы должны быть запрещены")
	}
	if got := NormalizeUsername("  Соломон   Ицхакович "); got != "соломон ицхакович" {
		t.Fatalf("normalize=%q", got)
	}
}

func TestDeviceKeyHash(t *testing.T) {
	hash := HashDeviceKey("device-secret")
	if hash == "" || hash == "device-secret" {
		t.Fatal("device key must be hashed")
	}
	if !CheckDeviceKey(hash, "device-secret") {
		t.Fatal("correct device key rejected")
	}
	if CheckDeviceKey(hash, "other-secret") {
		t.Fatal("wrong device key accepted")
	}
	if CheckDeviceKey("", "device-secret") {
		t.Fatal("empty hash accepted")
	}
}

func TestPasswordLengthCountsUnicodeCodePoints(t *testing.T) {
	for _, unit := range []string{"a", "я", "🦉"} {
		for _, size := range []int{7, 8, 128, 129} {
			if ValidPassword(strings.Repeat(unit, size)) != (size == 8 || size == 128) {
				t.Errorf("unexpected result for %q x %d", unit, size)
			}
		}
	}
	legacy := " кот "
	hash, err := HashPassword(legacy)
	if err != nil || !VerifyPassword(legacy, hash) || VerifyPassword(strings.TrimSpace(legacy), hash) {
		t.Fatal("legacy password must still verify with its original spaces")
	}
}
