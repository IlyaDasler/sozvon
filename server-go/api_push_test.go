package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"sozvon/server/internal/store"
)

func writePushCredentials(t *testing.T, path string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(serviceAccountFile{
		Type: "service_account", ProjectID: "test-project", ClientEmail: "push@test.invalid",
		PrivateKey: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestNewPushServiceRejectsUnsafeCredentialFiles(t *testing.T) {
	t.Run("accepts a private regular file", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "firebase.json")
		writePushCredentials(t, path)
		if service, err := newPushService(path); err != nil || service == nil {
			t.Fatalf("newPushService() = (%v, %v), want service", service, err)
		}
	})

	t.Run("rejects symlink", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("creating symlinks requires Windows developer mode or elevated privileges")
		}
		dir := t.TempDir()
		target := filepath.Join(dir, "outside.json")
		writePushCredentials(t, target)
		link := filepath.Join(dir, "firebase.json")
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
		if service, err := newPushService(link); err == nil || service != nil {
			t.Fatalf("newPushService() followed symlink: (%v, %v)", service, err)
		}
	})

	t.Run("rejects group-readable file on POSIX", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("POSIX mode-bit assertion is not available on Windows")
		}
		path := filepath.Join(t.TempDir(), "firebase.json")
		writePushCredentials(t, path)
		if err := os.Chmod(path, 0o640); err != nil {
			t.Fatal(err)
		}
		if service, err := newPushService(path); err == nil || service != nil {
			t.Fatalf("newPushService() accepted group-readable file: (%v, %v)", service, err)
		}
	})

	t.Run("rejects oversized credential file", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "firebase.json")
		if err := os.WriteFile(path, make([]byte, 64*1024+1), 0o600); err != nil {
			t.Fatal(err)
		}
		if service, err := newPushService(path); err == nil || service != nil {
			t.Fatalf("newPushService() accepted oversized file: (%v, %v)", service, err)
		}
	})
}

func TestModerationPushPayloadKeepsReportDetailsOutOfNotification(t *testing.T) {
	notice := store.ModerationNotification{
		ID:       12,
		ReportID: 34,
		Kind:     "report_decision",
		Title:    "Жалоба рассмотрена",
		Body:     "Решение: private moderation details",
	}
	title, body, data := moderationPushPayload(notice)
	if title != notice.Title {
		t.Fatalf("unexpected title: %q", title)
	}
	if strings.Contains(body, "private moderation details") || strings.Contains(body, notice.Body) {
		t.Fatalf("sensitive report content leaked in push body: %q", body)
	}
	if body != "Откройте Созвон, чтобы посмотреть уведомление." {
		t.Fatalf("unexpected generic push body: %q", body)
	}
	if data["type"] != "moderation" || data["kind"] != notice.Kind || data["noticeId"] != "12" || data["reportId"] != "34" {
		t.Fatalf("missing moderation routing data: %#v", data)
	}
}

func TestModerationPushPayloadUsesFallbackTitle(t *testing.T) {
	title, _, _ := moderationPushPayload(store.ModerationNotification{Title: "  "})
	if title != "Уведомление по жалобе" {
		t.Fatalf("unexpected fallback title: %q", title)
	}
}

func TestMessagePushPayloadRoutesToMessageAndThread(t *testing.T) {
	root := int64(73)
	room := roomPushData(41, 92, &root)
	if room["type"] != "room" || room["roomId"] != "41" || room["messageId"] != "92" || room["threadId"] != "73" {
		t.Fatalf("room push is missing message/thread routing data: %#v", room)
	}
	dm := dmPushData(18, 104)
	if dm["type"] != "dm" || dm["contactId"] != "18" || dm["messageId"] != "104" {
		t.Fatalf("DM push is missing message routing data: %#v", dm)
	}
}

func TestRoomMessagePushWithoutThreadOmitsThreadID(t *testing.T) {
	data := roomPushData(41, 92, nil)
	if _, ok := data["threadId"]; ok {
		t.Fatalf("non-thread room push unexpectedly has thread routing data: %#v", data)
	}
}

func TestEncryptedMessagePushNeverIncludesMessageText(t *testing.T) {
	secret := "не отправлять этот текст в FCM"
	if got := messagePushPreview(secret, true); got != "Зашифрованное сообщение" {
		t.Fatalf("encrypted push preview = %q", got)
	}
	if got := messagePushPreview(secret, false); got != secret {
		t.Fatalf("plain push preview = %q, want original text", got)
	}
	if got := messagePushPreview("   ", false); got != "Новое сообщение" {
		t.Fatalf("empty push preview = %q", got)
	}
	if got := messagePushPreview(strings.Repeat("я", 121), false); len([]rune(got)) != 121 || !strings.HasSuffix(got, "…") {
		t.Fatalf("long push preview was not truncated on rune boundary: %q", got)
	}
}

func TestPushHTTPClientDoesNotFollowRedirects(t *testing.T) {
	redirectHits := 0
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirectHits++
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer origin.Close()

	req, err := http.NewRequest(http.MethodPost, origin.URL, strings.NewReader("service-account-assertion"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := newPushHTTPClient().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusTemporaryRedirect {
		t.Fatalf("status = %d, want 307", res.StatusCode)
	}
	if redirectHits != 0 {
		t.Fatalf("redirect target received %d requests, want none", redirectHits)
	}
}
