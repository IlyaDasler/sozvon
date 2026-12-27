package mail

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/mail"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"testing/synctest"
	"time"
)

func TestResetRetryWaitsForDelivery(t *testing.T) {
	for _, outcome := range []error{nil, errors.New("SMTP refused delivery")} {
		synctest.Test(t, func(t *testing.T) {
			m := New(Options{TestFile: "unused"})
			const email = "owner@example.test"
			inFlight := &delivery{binding: "original", done: make(chan struct{})}
			m.sending["reset:"+email] = inFlight
			result := make(chan error, 1)
			go func() { result <- m.Send("reset", email, inFlight.binding) }()
			synctest.Wait()
			select {
			case <-result:
				t.Fatal("duplicate reported delivery before SMTP replied")
			default:
			}
			if err := m.Send("reset", email, "different"); err != ErrResend {
				t.Fatal("unrelated credentials joined the request")
			}
			inFlight.err = outcome
			close(inFlight.done)
			if err := <-result; err != outcome {
				t.Fatalf("got %v, want %v", err, outcome)
			}
		})
	}
}

func TestDeliveryAndVerificationCannotOverlap(t *testing.T) {
	m := New(Options{TestFile: t.TempDir()}) // A directory cannot accept a test message.
	const email = "owner@example.test"
	for _, purpose := range []string{"reset", "register", "link"} {
		key := purpose + ":" + email
		prev := entry{binding: "original", code: "012345", expires: time.Now().Add(time.Minute), sentAt: time.Now().Add(-2 * time.Minute), tries: maxTries - 1}
		m.codes[key] = prev
		m.sending[key] = &delivery{binding: prev.binding, done: make(chan struct{})}
		if purpose == "reset" {
			if result, finish := m.ReserveReset(email, prev.binding, prev.code); result != "sending" || finish != nil {
				t.Fatalf("reset in progress: %s", result)
			}
		} else if result := m.Check(purpose, email, prev.binding, prev.code); result != "sending" {
			t.Fatalf("%s during resend: %s", purpose, result)
		}
		if result := m.Check(purpose, email, prev.binding, "wrong"); result != "sending" || m.codes[key] != prev {
			t.Fatal("delivery changed the attempt count or expiry")
		}
		delete(m.sending, key)
		if err := m.Send(purpose, email, prev.binding); err == nil || err == ErrResend {
			t.Fatal("expected a failed delivery")
		}
		if m.codes[key] != prev || m.Check(purpose, email, prev.binding, prev.code) != "ok" {
			t.Fatal("failed resend consumed the previous code")
		}
	}
}

func TestReservedResetKeepsDeadlineAndAttemptLimit(t *testing.T) {
	m := New(Options{TestFile: filepath.Join(t.TempDir(), "outbox")})
	const email = "reset@example.test"
	const key = "reset:" + email
	initial := entry{binding: "original", code: "012345", expires: time.Now().Add(time.Minute), sentAt: time.Now().Add(-2 * time.Minute), tries: maxTries - 1}
	m.codes[key] = initial
	reserve := func() (string, func(bool)) { return m.ReserveReset(email, initial.binding, initial.code) }
	result, finish := reserve()
	if result != "ok" {
		t.Fatal(result)
	}
	if other, _ := reserve(); other != "busy" {
		t.Fatalf("duplicate reset: %s", other)
	}
	if err := m.Send("reset", email, initial.binding); err != ErrResend {
		t.Fatalf("resend during reset: %v", err)
	}
	finish(false)
	if m.codes[key] != initial {
		t.Fatal("rollback changed original expiry or attempts")
	}
	result, commit := reserve()
	if result != "ok" {
		t.Fatal(result)
	}
	finish(false)
	if other, _ := reserve(); other != "busy" {
		t.Fatal("old callback released newer request")
	}
	commit(true)
	if other, _ := reserve(); other != "expired" {
		t.Fatal("replayed committed code")
	}
	m.codes[key] = initial
	if other, _ := m.ReserveReset(email, initial.binding, "wrong"); other != "wrong" {
		t.Fatal(other)
	}
	if other, _ := reserve(); other != "expired" {
		t.Fatal("exhausted challenge still accepted")
	}
}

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
	if err := mailer.Send("register", "person@example.test", ""); err != nil {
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

func TestCodeBoundToPurposeAndAccount(t *testing.T) {
	outbox := filepath.Join(t.TempDir(), "codes.jsonl")
	m := New(Options{TestFile: outbox})
	m.codes["old"] = entry{expires: time.Now().Add(-time.Minute)}
	const email = "owner@example.test"
	if err := m.Send("link", email, "first"); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.codes["old"]; ok {
		t.Fatal("expired code retained")
	}
	data, err := os.ReadFile(outbox)
	if err != nil {
		t.Fatal(err)
	}
	var msg struct{ Code string }
	if err := json.Unmarshal(data, &msg); err != nil || len(msg.Code) != 6 || bytes.Contains(data, []byte("first")) {
		t.Fatal("invalid outbox data")
	}
	for _, attempt := range []struct{ purpose, binding, want string }{
		{"register", "", "expired"},
		{"reset", "first", "expired"},
		{"link", "second", "expired"},
		{"link", "first", "ok"},
		{"link", "first", "expired"},
	} {
		if got := m.Check(attempt.purpose, email, attempt.binding, msg.Code); got != attempt.want {
			t.Fatalf("%s: got %s, expected %s", attempt.purpose, got, attempt.want)
		}
	}
}
