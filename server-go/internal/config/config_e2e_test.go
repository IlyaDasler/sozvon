//go:build e2e

package config

import "testing"

func TestE2EBuildCanLoadLoopbackOAuthEndpoint(t *testing.T) {
	const endpoint = "http://127.0.0.1:12345"
	t.Setenv("OAUTH_TEST_BASE", endpoint)
	if got := Load().OAuthTestBase; got != endpoint {
		t.Fatalf("e2e config loaded OAuth endpoint %q, want %q", got, endpoint)
	}
}

func TestMailDeliveryOverride(t *testing.T) {
	t.Setenv("MAIL_TEST_FILE", "mail.test")
	if Load().MailTestFile != "mail.test" {
		t.Fatal("unexpected mail test file setting")
	}
}
