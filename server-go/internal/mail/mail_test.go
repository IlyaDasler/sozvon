package mail

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime"
	"net/mail"
	"os"
	"runtime"
	"testing"
)

func TestSMTPMessageEncodesRussianPasswordResetCode(t *testing.T) {
	subject := "Код для смены пароля в Созвоне"
	body := subject + ": 123456\n\nКод действует 15 минут."
	from, to, raw, err := smtpMessage("Созвон <noreply@example.test>", "test@example.test", subject, body)
	if err != nil || from != "noreply@example.test" || to != "test@example.test" {
		t.Fatalf("invalid SMTP envelope: %v", err)
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := msg.Header.Date(); err != nil || msg.Header.Get("Message-ID") == "" {
		t.Fatalf("invalid Date or Message-ID header: %v", err)
	}
	if got, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject")); err != nil || got != subject {
		t.Fatalf("subject = %q, err = %v", got, err)
	}
	decoded, err := io.ReadAll(base64.NewDecoder(base64.StdEncoding, msg.Body))
	if err != nil || string(decoded) != body {
		t.Fatalf("invalid MIME body: %v", err)
	}
}

func TestTestCodeFileIsRestrictedToOwner(t *testing.T) {
	path := t.TempDir() + string(os.PathSeparator) + "mail-codes.jsonl"
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	mailer := New(Options{TestFile: path})
	if err := mailer.Send("register", "person@example.test"); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		return // Windows ACLs do not map to Unix permission bits.
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Fatalf("test code file mode = %04o, want 0600", got)
	}
}
