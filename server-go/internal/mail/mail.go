package mail

import (
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"mime"
	"net"
	netmail "net/mail"
	"net/smtp"
	"os"
	"strings"
	"sync"
	"time"
)

// Письма с шестизначными кодами: подтверждение почты и сброс пароля.
// MAIL_TEST_FILE (в тестах) — вместо SMTP дописываем письмо строкой JSON.

const (
	codeTTL  = 15 * time.Minute
	resendIn = time.Minute
	maxTries = 5
)

type Options struct {
	Host     string
	Port     string
	User     string
	Pass     string
	From     string
	TestFile string
}

type Mailer struct {
	opts    Options
	mu      sync.Mutex
	codes   map[string]entry
	sending map[string]bool
}

type entry struct {
	code    string
	expires time.Time
	sentAt  time.Time
	tries   int
}

func New(opts Options) *Mailer {
	if opts.Port == "" {
		opts.Port = "587"
	}
	if opts.From == "" {
		opts.From = opts.User
	}
	return &Mailer{opts: opts, codes: map[string]entry{}, sending: map[string]bool{}}
}

func (m *Mailer) Enabled() bool {
	return m.opts.TestFile != "" || (m.opts.Host != "" && m.opts.User != "" && m.opts.Pass != "")
}

var ErrResend = errors.New("код уже отправлен")

type SMTPError struct {
	Stage string
	Err   error
}

func (e *SMTPError) Error() string { return "SMTP " + e.Stage + ": " + e.Err.Error() }
func (e *SMTPError) Unwrap() error { return e.Err }

func (m *Mailer) Send(purpose, email string) error {
	if !m.Enabled() {
		return errors.New("почта не настроена")
	}
	key := purpose + ":" + email
	m.mu.Lock()
	prev, sent := m.codes[key]
	if m.sending[key] || (sent && time.Since(prev.sentAt) < resendIn) {
		m.mu.Unlock()
		return ErrResend
	}
	m.sending[key] = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.sending, key)
		m.mu.Unlock()
	}()

	value, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return err
	}
	code := fmt.Sprintf("%06d", value.Int64())
	subjects := map[string]string{
		"register": "Код для регистрации в Созвоне",
		"reset":    "Код для смены пароля в Созвоне",
	}
	subject := subjects[purpose]
	if subject == "" {
		subject = "Код в Созвоне"
	}
	body := fmt.Sprintf("%s: %s\n\nКод действует 15 минут. Если это были не вы, просто удалите письмо.", subject, code)

	if m.opts.TestFile != "" {
		line, _ := json.Marshal(map[string]any{"to": email, "purpose": purpose, "code": code})
		file, err := os.OpenFile(m.opts.TestFile, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		defer file.Close()
		if err := file.Chmod(0o600); err != nil {
			return err
		}
		if _, err := file.Write(append(line, '\n')); err != nil {
			return err
		}
	} else if err := m.sendSMTP(email, subject, body); err != nil {
		return err
	}

	m.mu.Lock()
	m.codes[key] = entry{code: code, expires: time.Now().Add(codeTTL), sentAt: time.Now()}
	m.mu.Unlock()
	return nil
}

func (m *Mailer) sendSMTP(to, subject, body string) error {
	from, recipient, message, err := smtpMessage(m.opts.From, to, subject, body)
	if err != nil {
		return err
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(m.opts.Host, m.opts.Port), 8*time.Second)
	if err != nil {
		return &SMTPError{Stage: "connect", Err: err}
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
		return err
	}
	tlsConfig := &tls.Config{ServerName: m.opts.Host, MinVersion: tls.VersionTLS12}
	if m.opts.Port == "465" {
		conn = tls.Client(conn, tlsConfig)
	}
	client, err := smtp.NewClient(conn, m.opts.Host)
	if err != nil {
		return &SMTPError{Stage: "greeting", Err: err}
	}
	defer client.Close()
	if m.opts.Port != "465" {
		if err := client.StartTLS(tlsConfig); err != nil {
			return &SMTPError{Stage: "STARTTLS", Err: err}
		}
	}
	if err := client.Auth(smtp.PlainAuth("", m.opts.User, m.opts.Pass, m.opts.Host)); err != nil {
		return &SMTPError{Stage: "AUTH", Err: err}
	}
	if err := client.Mail(from); err != nil {
		return &SMTPError{Stage: "MAIL FROM", Err: err}
	}
	if err := client.Rcpt(recipient); err != nil {
		return &SMTPError{Stage: "RCPT TO", Err: err}
	}
	writer, err := client.Data()
	if err != nil {
		return &SMTPError{Stage: "DATA", Err: err}
	}
	if _, err := writer.Write(message); err != nil {
		return &SMTPError{Stage: "body write", Err: err}
	}
	// A successful DATA response means the message was accepted, even if QUIT fails.
	if err := writer.Close(); err != nil {
		return &SMTPError{Stage: "message acceptance", Err: err}
	}
	_ = client.Quit()
	return nil
}

func smtpMessage(sender, to, subject, body string) (string, string, []byte, error) {
	from, err := netmail.ParseAddress(sender)
	if err != nil {
		return "", "", nil, errors.New("invalid SMTP sender")
	}
	toAddr, err := netmail.ParseAddress(to)
	if err != nil || toAddr.Address != to {
		return "", "", nil, errors.New("invalid SMTP recipient")
	}
	from.Name = "Созвон"
	domain := from.Address[strings.LastIndexByte(from.Address, '@')+1:]
	var messageID [16]byte
	if _, err := rand.Read(messageID[:]); err != nil {
		return "", "", nil, err
	}
	message := []byte("From: " + from.String() + "\r\n" +
		"To: " + toAddr.String() + "\r\n" +
		"Date: " + time.Now().Format(time.RFC1123Z) + "\r\n" +
		fmt.Sprintf("Message-ID: <%x@%s>\r\n", messageID, domain) +
		"Subject: " + mime.BEncoding.Encode("UTF-8", subject) + "\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: text/plain; charset=UTF-8\r\n" +
		"Content-Transfer-Encoding: base64\r\n\r\n" + wrapBase64(body))
	return from.Address, toAddr.Address, message, nil
}

func wrapBase64(body string) string {
	data := base64.StdEncoding.EncodeToString([]byte(body))
	var out strings.Builder
	for len(data) > 76 {
		out.WriteString(data[:76])
		out.WriteString("\r\n")
		data = data[76:]
	}
	out.WriteString(data)
	return out.String()
}

// Check — ok / wrong / expired; верный код одноразовый.
func (m *Mailer) Check(purpose, email, code string) string {
	key := purpose + ":" + email
	m.mu.Lock()
	defer m.mu.Unlock()
	current, ok := m.codes[key]
	if !ok || time.Now().After(current.expires) {
		return "expired"
	}
	current.tries++
	if current.tries > maxTries {
		delete(m.codes, key)
		return "expired"
	}
	m.codes[key] = current
	if strings.TrimSpace(code) != current.code {
		return "wrong"
	}
	delete(m.codes, key)
	return "ok"
}
