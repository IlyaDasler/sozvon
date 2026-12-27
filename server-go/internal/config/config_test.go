//go:build !e2e

package config

import "testing"

func TestOAuthTestBaseIsNotLoadedByProductionBuild(t *testing.T) {
	t.Setenv("OAUTH_TEST_BASE", "http://127.0.0.1:12345")
	if got := Load().OAuthTestBase; got != "" {
		t.Fatalf("production config loaded test-only OAuth endpoint %q", got)
	}
}

func TestMailDeliveryOverride(t *testing.T) {
	t.Setenv("MAIL_TEST_FILE", "mail.test")
	if Load().MailTestFile != "" {
		t.Fatal("unexpected mail test file setting")
	}
}
