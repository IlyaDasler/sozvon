package mail

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"
	"time"
)

// Both sides use a temporary loopback socket. Trust only the local test
// certificate, never the machine's SMTP settings or the system keychain.
func TestSMTPDelivery(t *testing.T) {
	fixture := httptest.NewTLSServer(nil)
	cert := fixture.TLS.Certificates[0]
	roots := x509.NewCertPool()
	roots.AddCert(fixture.Certificate())
	fixture.Close()
	for _, tc := range []struct{ port, outcome, want string }{
		{"587", "accepted", ""}, {"465", "accepted", ""},
		{"587", "no starttls", "STARTTLS"}, {"465", "untrusted", "greeting"},
		{"587", "reject recipient", "RCPT TO"}, {"465", "reject message", "message acceptance"},
		{"587", "lost quit", ""}, {"465", "stalled quit", ""},
	} {
		t.Run(tc.port+" "+tc.outcome, func(t *testing.T) {
			listener, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			done := make(chan error, 1)
			go func() {
				c, err := listener.Accept()
				if err != nil {
					done <- err
					return
				}
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				done <- smtpConversation(c, cert, tc.port, tc.outcome)
			}()
			conn, err := net.DialTimeout("tcp4", listener.Addr().String(), time.Second)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
			opts := Options{Host: "127.0.0.1", Port: tc.port, User: "test@example.test", Pass: "local-fixture"}
			config := &tls.Config{RootCAs: roots, ServerName: opts.Host, MinVersion: tls.VersionTLS12}
			if tc.outcome == "untrusted" {
				config.RootCAs = x509.NewCertPool()
			}
			from, to, msg, err := smtpMessage(opts.User, "recipient@example.test", "Созвон", "Проверка доставки")
			if err != nil {
				t.Fatal(err)
			}
			start := time.Now()
			err = New(opts).deliverSMTP(conn, config, from, to, msg)
			elapsed := time.Since(start)
			conn.Close()
			if serverErr := <-done; serverErr != nil {
				t.Fatal(serverErr)
			}
			if tc.outcome == "stalled quit" && elapsed > 3*time.Second {
				t.Fatalf("accepted mail blocked on QUIT for %v", elapsed)
			}
			var smtpErr *SMTPError
			if tc.want == "" && err != nil || tc.want != "" && (!errors.As(err, &smtpErr) || smtpErr.Stage != tc.want) {
				t.Fatalf("want failure at %q, got %v", tc.want, err)
			}
		})
	}
}

func smtpConversation(c net.Conn, cert tls.Certificate, port, outcome string) error {
	config := &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
	if port == "465" {
		secure := tls.Server(c, config)
		err := secure.Handshake()
		if outcome == "untrusted" {
			if err == nil {
				return errors.New("untrusted certificate accepted")
			}
			return nil
		}
		if err != nil {
			return err
		}
		c = secure
	}
	wire := textproto.NewConn(c)
	if err := wire.PrintfLine("220 localhost ESMTP"); err != nil {
		return err
	}
	if port == "587" {
		line, err := wire.ReadLine()
		if err != nil || !strings.HasPrefix(line, "EHLO ") {
			return errors.New("missing initial EHLO")
		}
		if err := wire.PrintfLine("250-localhost\r\n250 STARTTLS"); err != nil {
			return err
		}
		if line, err := wire.ReadLine(); err != nil || line != "STARTTLS" {
			return errors.New("expected STARTTLS before authentication")
		}
		if outcome == "no starttls" {
			if err := wire.PrintfLine("454 TLS unavailable"); err != nil {
				return err
			}
			if _, err := wire.ReadLine(); err == nil {
				return errors.New("client continued without TLS")
			}
			return nil
		}
		if err := wire.PrintfLine("220 Begin TLS"); err != nil {
			return err
		}
		wire = textproto.NewConn(tls.Server(c, config))
	}
	for _, step := range []struct{ command, reply string }{
		{"EHLO ", "250-localhost\r\n250 AUTH PLAIN"},
		{"AUTH PLAIN ", "235 OK"},
		{"MAIL FROM:<test@example.test>", "250 OK"},
		{"RCPT TO:<recipient@example.test>", "250 OK"},
		{"DATA", "354 Proceed"},
	} {
		line, err := wire.ReadLine()
		if err != nil || !strings.HasPrefix(line, step.command) {
			return fmt.Errorf("expected %s", step.command)
		}
		if outcome == "reject recipient" && strings.HasPrefix(step.command, "RCPT") {
			return wire.PrintfLine("550 Recipient unavailable")
		}
		if err := wire.PrintfLine("%s", step.reply); err != nil {
			return err
		}
	}
	data, err := wire.ReadDotBytes()
	if err != nil || !strings.Contains(string(data), "Content-Transfer-Encoding: base64") {
		return errors.New("missing MIME message")
	}
	if outcome == "reject message" {
		return wire.PrintfLine("451 Message rejected")
	}
	if err := wire.PrintfLine("250 Accepted"); err != nil {
		return err
	}
	if outcome == "lost quit" {
		return nil
	}
	if line, err := wire.ReadLine(); err != nil || line != "QUIT" {
		return errors.New("missing QUIT")
	}
	if outcome == "stalled quit" {
		if _, err := wire.ReadLine(); err == nil {
			return errors.New("unexpected command after QUIT")
		}
		return nil
	}
	return wire.PrintfLine("221 Goodbye")
}
