package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"sozvon/server/internal/securefile"

	"golang.org/x/crypto/scrypt"
)

const TokenTTL = 30 * 24 * time.Hour

// Secret — тот же секрет, что у Node: JWT_SECRET или dataDir/secret.key.
// Файл создаётся один раз, поэтому токены переживают смену реализации.
func Secret(dataDir string) ([]byte, error) {
	if value := os.Getenv("JWT_SECRET"); value != "" {
		return []byte(value), nil
	}
	file := filepath.Join(dataDir, "secret.key")
	opened, _, err := securefile.OpenRegular(file)
	if err == nil {
		// Existing installs may have created this file under a permissive umask.
		// Chmod the opened file itself so a path swap cannot redirect the operation.
		if err := opened.Chmod(0o600); err != nil {
			return nil, errors.Join(fmt.Errorf("secure secret.key: %w", err), opened.Close())
		}
		body, readErr := io.ReadAll(io.LimitReader(opened, 4097))
		if readErr == nil && len(body) > 4096 {
			readErr = errors.New("secret.key is too large")
		}
		readErr = errors.Join(readErr, opened.Close())
		if readErr != nil {
			return nil, readErr
		}
		secret := strings.TrimSpace(string(body))
		if secret == "" {
			return nil, errors.New("secret.key is empty")
		}
		return []byte(secret), nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	raw := make([]byte, 48)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	value := hex.EncodeToString(raw)
	root, err := os.OpenRoot(dataDir)
	if err != nil {
		return nil, err
	}
	created, err := root.OpenFile("secret.key", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		closeErr := root.Close()
		// Another server process may have created the shared secret after our
		// Lstat. Re-read it through the same regular-file validation path.
		if errors.Is(err, os.ErrExist) {
			return Secret(dataDir)
		}
		return nil, errors.Join(fmt.Errorf("secret.key: %w", err), closeErr)
	}
	if _, err := created.Write([]byte(value)); err != nil {
		return nil, errors.Join(fmt.Errorf("write secret.key: %w", err), created.Close(), root.Remove("secret.key"), root.Close())
	}
	if err := created.Sync(); err != nil {
		return nil, errors.Join(fmt.Errorf("sync secret.key: %w", err), created.Close(), root.Remove("secret.key"), root.Close())
	}
	if err := created.Close(); err != nil {
		return nil, errors.Join(fmt.Errorf("close secret.key: %w", err), root.Remove("secret.key"), root.Close())
	}
	if err := root.Close(); err != nil {
		return nil, err
	}
	return []byte(value), nil
}

func sign(secret []byte, payload string) []byte {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}

func b64(data []byte) string { return base64.RawURLEncoding.EncodeToString(data) }

// SignToken повторяет формат Node: base64url(JSON).base64url(HMAC-SHA256), TTL 30 дней.
func SignToken(secret []byte, userID int64, sessionID string) string {
	payload, _ := json.Marshal(map[string]any{
		"uid": userID,
		"sid": sessionID,
		"exp": time.Now().Add(TokenTTL).UnixMilli(),
	})
	encoded := b64(payload)
	return encoded + "." + b64(sign(secret, encoded))
}

type Token struct {
	UID  int64  `json:"uid"`
	SID  string `json:"sid"`
	Exp  int64  `json:"exp"`
	Kind string `json:"kind"`
}

func ReadToken(secret []byte, token string) (*Token, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return nil, errors.New("плохой токен")
	}
	expected := sign(secret, parts[0])
	given, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || subtle.ConstantTimeCompare(expected, given) != 1 {
		return nil, errors.New("подпись не совпала")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, err
	}
	var payload Token
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, err
	}
	if payload.Exp <= time.Now().UnixMilli() || payload.Kind != "" {
		return nil, errors.New("токен истёк")
	}
	return &payload, nil
}

// HashPassword: scrypt$salt$hash, параметры по умолчанию Node (N=16384, r=8, p=1, 64 байта).
func HashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, 64)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("scrypt$%s$%s", base64.StdEncoding.EncodeToString(salt), base64.StdEncoding.EncodeToString(hash)), nil
}

func VerifyPassword(password, stored string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 3 || parts[0] != "scrypt" {
		// Профили без пароля: тратим столько же времени, чтобы не выдавать существование логина
		salt := make([]byte, 16)
		hash, _ := scrypt.Key([]byte(password), salt, 16384, 8, 1, 64)
		return len(hash) == 0
	}
	salt, err := base64.StdEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	expected, err := base64.StdEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}
	actual, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, len(expected))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(expected, actual) == 1
}

// NormalizeUsername приводит имя к одному виду: без краевых пробелов,
// с одним пробелом между словами и в нижнем регистре. По нему проверяется уникальность.
func NormalizeUsername(value string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(value)), " "))
}

// ValidUsername разрешает человеческие имена, а не только латиницу.
// Запрещены только управляющие символы, HTML-опасные знаки и слишком длинные имена.
func ValidUsername(value string) bool {
	runes := []rune(value)
	if len(runes) < 1 || len(runes) > 32 {
		return false
	}
	for _, r := range runes {
		if r == '<' || r == '>' || r == '&' || r == '"' || r == '\'' || r == '/' || r == '\\' {
			return false
		}
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// ValidPassword applies only when setting a password. Existing hashes must
// continue to verify even when the previous byte-based limit accepted fewer characters.
func ValidPassword(value string) bool {
	n := utf8.RuneCountInString(value)
	return n >= 8 && n <= 128
}

func ValidDisplayName(value string) bool {
	runes := []rune(value)
	return len(runes) >= 1 && len(runes) <= 32
}

// DeviceName — как в Node: приложение и ОС из User-Agent.
func DeviceName(userAgent string) string {
	return DeviceNameWithVersion(userAgent, "")
}

// DeviceNameWithVersion берёт актуальную версию клиента из X-Client-Version:
// сессия, созданная старой версией, не должна навсегда называться «Созвон 3.0».
func DeviceNameWithVersion(userAgent, version string) string {
	app := "Браузер"
	version = strings.TrimSpace(version)
	if !regexp.MustCompile(`^\d+\.\d+(?:\.\d+)?$`).MatchString(version) {
		version = ""
	}
	if version != "" {
		app = "Созвон " + version
	} else if match := regexp.MustCompile(`Sozvon/(\d+\.\d+)`).FindStringSubmatch(userAgent); match != nil {
		app = "Созвон " + match[1]
	} else if strings.Contains(userAgent, "Android") && strings.Contains(strings.ToLower(userAgent), "; wv)") {
		// Capacitor/WebView sessions may be created before the native version is
		// available to the API client. They are still app sessions, not browsers.
		app = "Созвон"
	}
	osName := ""
	switch {
	case strings.Contains(userAgent, "Windows"):
		osName = "Windows"
	case strings.Contains(userAgent, "Android"):
		osName = "Android"
	case strings.Contains(userAgent, "iPhone"), strings.Contains(userAgent, "iPad"):
		osName = "iOS"
	case strings.Contains(userAgent, "Mac OS"):
		osName = "macOS"
	case strings.Contains(userAgent, "Linux"):
		osName = "Linux"
	}
	if osName == "" {
		return app
	}
	return app + " · " + osName
}

func RandomID(bytes int) string {
	raw := make([]byte, bytes)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	return hex.EncodeToString(raw)
}

// HashDeviceKey — хеш секрета устройства. В базе хранится только он.
func HashDeviceKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

func CheckDeviceKey(expectedHash, key string) bool {
	if expectedHash == "" || key == "" {
		return false
	}
	return hmac.Equal([]byte(expectedHash), []byte(HashDeviceKey(key)))
}
