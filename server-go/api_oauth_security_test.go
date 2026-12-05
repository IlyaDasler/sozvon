package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/config"
	"sozvon/server/internal/oauth"
)

func TestOAuthPublicBaseRequiresConfiguredExternalOrigin(t *testing.T) {
	app := &server{}
	request := httptest.NewRequest("GET", "http://attacker.example/oauth/yandex/web", nil)
	if base, err := app.publicBase(request); err == nil {
		t.Fatalf("unconfigured external host accepted as OAuth base %q", base)
	}

	request = httptest.NewRequest("GET", "http://localhost:3000/oauth/yandex/web", nil)
	base, err := app.publicBase(request)
	if err != nil || base != "http://localhost:3000" {
		t.Fatalf("loopback base = %q, %v; want http://localhost:3000", base, err)
	}

	app.cfg = config.Config{PublicURL: "https://sozvon.example"}
	request = httptest.NewRequest("GET", "http://attacker.example/oauth/yandex/web", nil)
	base, err = app.publicBase(request)
	if err != nil || base != "https://sozvon.example" {
		t.Fatalf("configured base = %q, %v; want configured origin", base, err)
	}
}

func TestOAuthPublicBaseRejectsInsecureOrMalformedConfiguredURL(t *testing.T) {
	request := httptest.NewRequest("GET", "http://attacker.example/oauth/yandex/web", nil)
	for _, configured := range []string{
		"http://sozvon.example",
		"https://user:pass@sozvon.example",
		"https://sozvon.example?next=http://attacker.example",
		"https://sozvon.example#callback",
		"sozvon.example",
	} {
		t.Run(configured, func(t *testing.T) {
			app := &server{cfg: config.Config{PublicURL: configured}}
			if base, err := app.publicBase(request); err == nil {
				t.Fatalf("unsafe PUBLIC_URL %q accepted as %q", configured, base)
			}
		})
	}
	for _, configured := range []string{"http://localhost:8080", "http://127.0.0.1:8080", "https://sozvon.example"} {
		t.Run("allow "+configured, func(t *testing.T) {
			app := &server{cfg: config.Config{PublicURL: configured}}
			if base, err := app.publicBase(request); err != nil || base != configured {
				t.Fatalf("publicBase() = %q, %v; want %q", base, err, configured)
			}
		})
	}
}

func TestOAuthWebStartMarksStateCookieSecureForConfiguredHTTPSBase(t *testing.T) {
	app := &server{
		cfg:   config.Config{PublicURL: "https://sozvon.example"},
		oauth: oauth.Options{ClientID: "client", ClientSecret: "secret"},
	}
	request := httptest.NewRequest(http.MethodGet, "http://internal-proxy/api/oauth/yandex/web?state=state-value-123456&challenge=challenge-value-123456", nil)
	ctx := chi.NewRouteContext()
	ctx.URLParams.Add("provider", "yandex")
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, ctx))
	response := httptest.NewRecorder()
	app.oauthWebStart(response, request)
	if response.Code != http.StatusFound {
		t.Fatalf("oauthWebStart status = %d, want 302: %s", response.Code, response.Body.String())
	}
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == stateCookie {
			if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
				t.Fatalf("OAuth state cookie flags = secure:%t httpOnly:%t sameSite:%v", cookie.Secure, cookie.HttpOnly, cookie.SameSite)
			}
			return
		}
	}
	t.Fatal("OAuth state cookie was not set")
}

func TestOAuthURLRejectsNonDesktopRedirectURI(t *testing.T) {
	app := &server{oauth: oauth.Options{ClientID: "client", ClientSecret: "secret"}}
	for _, redirect := range []string{
		"https://attacker.example/callback",
		"http://localhost:47615.evil.example/callback",
		"http://localhost:47615/other",
		"http://localhost:47615/callback?next=https://attacker.example",
		"http://127.0.0.1:47615/callback",
	} {
		t.Run(redirect, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/oauth/yandex/url?state=12345678&challenge=1234567890123456&redirectUri="+url.QueryEscape(redirect), nil)
			ctx := chi.NewRouteContext()
			ctx.URLParams.Add("provider", "yandex")
			request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, ctx))
			response := httptest.NewRecorder()
			app.oauthURL(response, request)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("redirect URI %q returned %d, want 400", redirect, response.Code)
			}
		})
	}
}
