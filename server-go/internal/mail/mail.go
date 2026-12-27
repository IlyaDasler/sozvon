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
	opts        Options
	mu          sync.Mutex
	codes       map[string]entry
	sending     map[string]*delivery
	nextCleanup time.Time
}

type delivery struct {
	binding string
	done    chan struct{}
	err     error
}

type entry struct {
	binding  string
	code     string
	expires  time.Time
	sentAt   time.Time
	tries    int
	reserved bool
}

func New(opts Options) *Mailer {
	if opts.Port == "" {
		opts.Port = "587"
	}
	if opts.From == "" {
		opts.From = opts.User
	}
	return &Mailer{opts: opts, codes: map[string]entry{}, sending: map[string]*delivery{}}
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

// Binding identifies the account credentials at issue time. It stays in
// memory and is never included in the message or the test outbox.
func (m *Mailer) Send(purpose, email, binding string) (result error) {
	if !m.Enabled() {
		return errors.New("почта не настроена")
	}
	key := purpose + ":" + email
	m.mu.Lock()
	now := time.Now()
	if !now.Before(m.nextCleanup) {
		for k, item := range m.codes {
			if !item.reserved && !now.Before(item.expires) {
				delete(m.codes, k)
			}
		}
		m.nextCleanup = now.Add(time.Minute)
	}
	prev, sent := m.codes[key]
	if pending := m.sending[key]; pending != nil {
		m.mu.Unlock()
		if purpose != "reset" || pending.binding != binding {
			return ErrResend
		}
		// A second request must not announce delivery before SMTP accepts
		// the first one. Wait without holding the other recipients' lock.
		<-pending.done
		return pending.err
	}
	if sent && (prev.reserved || now.Sub(prev.sentAt) < resendIn) {
		m.mu.Unlock()
		return ErrResend
	}
	pending := &delivery{binding: binding, done: make(chan struct{})}
	m.sending[key] = pending
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		pending.err = result
		delete(m.sending, key)
		close(pending.done)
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
		"link":     "Код для привязки почты к аккаунту в Созвоне",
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
	m.codes[key] = entry{binding: binding, code: code, expires: time.Now().Add(codeTTL), sentAt: time.Now()}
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
	config := &tls.Config{ServerName: m.opts.Host, MinVersion: tls.VersionTLS12}
	return m.deliverSMTP(conn, config, from, recipient, message)
}

func (m *Mailer) deliverSMTP(conn net.Conn, tlsConfig *tls.Config, from, recipient string, message []byte) error {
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
	// DATA has already been accepted. Don't keep the code unavailable
	// for the entire SMTP timeout if the server stalls on QUIT.
	_ = conn.SetDeadline(time.Now().Add(time.Second))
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

// Check consumes a matching code immediately.
func (m *Mailer) Check(purpose, email, binding, code string) string {
	key := purpose + ":" + email
	m.mu.Lock()
	defer m.mu.Unlock()
	result := m.checkLocked(key, binding, code)
	if result == "ok" {
		delete(m.codes, key)
	}
	return result
}

// ReserveReset holds only this challenge while the second factor and password
// transaction run. The caller must finish it even if the transaction fails.
func (m *Mailer) ReserveReset(email, binding, code string) (string, func(committed bool)) {
	key := "reset:" + email
	m.mu.Lock()
	defer m.mu.Unlock()
	if result := m.checkLocked(key, binding, code); result != "ok" {
		return result, nil
	}
	current := m.codes[key]
	current.reserved = true
	m.codes[key] = current
	var once sync.Once
	return "ok", func(committed bool) {
		once.Do(func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.codes[key] != current {
				return
			}
			if committed || !time.Now().Before(current.expires) {
				delete(m.codes, key)
			} else {
				current.reserved = false
				m.codes[key] = current
			}
		})
	}
}

func (m *Mailer) checkLocked(key, binding, code string) string {
	// Don't let delivery overwrite a reserved reset or charge an attempt
	// while a replacement code is in flight.
	if m.sending[key] != nil {
		return "sending"
	}
	current, ok := m.codes[key]
	if !ok || current.binding != binding {
		return "expired"
	}
	if current.reserved {
		return "busy"
	}
	if !time.Now().Before(current.expires) || current.tries >= maxTries {
		delete(m.codes, key)
		return "expired"
	}
	if strings.TrimSpace(code) != current.code {
		current.tries++
		m.codes[key] = current
		return "wrong"
	}
	return "ok"
}
