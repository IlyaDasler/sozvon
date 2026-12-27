package oauth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestFetchProfileDoesNotFollowOAuthRedirects(t *testing.T) {
	var redirected atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal" {
			redirected.Add(1)
			w.WriteHeader(http.StatusOK)
			return
		}
		http.Redirect(w, r, "/internal", http.StatusTemporaryRedirect)
	}))
	defer provider.Close()

	options := Options{ClientID: "client", ClientSecret: "secret", TestBase: provider.URL}
	if _, err := options.FetchProfile("authorization-code", "pkce-verifier"); err == nil {
		t.Fatal("expected redirected OAuth response to be rejected")
	}
	if got := redirected.Load(); got != 0 {
		t.Fatalf("OAuth client followed redirect %d times", got)
	}
}

func TestOAuthTestBaseRejectsExternalAndMalformedAddresses(t *testing.T) {
	for _, base := range []string{
		"https://127.0.0.1:1234",
		"http://example.com:1234",
		"http://127.0.0.1",
		"http://127.0.0.1:1234/path",
		"http://user:pass@127.0.0.1:1234",
		"http://127.0.0.1:1234?next=https://example.com",
	} {
		t.Run(strings.ReplaceAll(base, "/", "_"), func(t *testing.T) {
			options := Options{ClientID: "client", ClientSecret: "secret", TestBase: base}
			if _, err := options.BuildURL("state", "challenge", "http://localhost/callback"); err == nil {
				t.Fatal("expected non-loopback or malformed test base to be rejected")
			}
		})
	}
}

func TestOAuthTestBaseRequiresLoopbackIP(t *testing.T) {
	options := Options{ClientID: "client", ClientSecret: "secret", TestBase: "http://127.0.0.1:43210"}
	got, err := options.endpoint(tokenURL)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(got, "http://127.0.0.1:43210/yandex/token") {
		t.Fatalf("unexpected local OAuth endpoint %q", got)
	}
}

func TestOAuthRequestTargetAllowsOnlyProviderAndValidatedLoopbackEndpoints(t *testing.T) {
	for _, tc := range []struct {
		name   string
		method string
		url    string
		want   bool
	}{
		{name: "provider token", method: http.MethodPost, url: "https://oauth.yandex.ru/token", want: true},
		{name: "provider profile", method: http.MethodGet, url: "https://login.yandex.ru/info?format=json", want: true},
		{name: "loopback token", method: http.MethodPost, url: "http://127.0.0.1:43210/yandex/token", want: true},
		{name: "loopback profile", method: http.MethodGet, url: "http://[::1]:43210/yandex/info?format=json", want: true},
		{name: "untrusted host", method: http.MethodPost, url: "https://attacker.example/token", want: false},
		{name: "provider with port", method: http.MethodPost, url: "https://oauth.yandex.ru:8443/token", want: false},
		{name: "non-loopback http", method: http.MethodPost, url: "http://192.0.2.1:43210/yandex/token", want: false},
		{name: "wrong method", method: http.MethodGet, url: "https://oauth.yandex.ru/token", want: false},
		{name: "wrong path", method: http.MethodGet, url: "https://login.yandex.ru/admin", want: false},
		{name: "credentials", method: http.MethodPost, url: "https://user:pass@oauth.yandex.ru/token", want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.url, nil)
			if got := isAllowedRequestTarget(req); got != tc.want {
				t.Fatalf("isAllowedRequestTarget(%s) = %v, want %v", tc.url, got, tc.want)
			}
		})
	}
}
