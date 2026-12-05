package main

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"

	"sozvon/server/internal/config"
)

func TestAdminCookieSecureUsesTLSOrConfiguredPublicURL(t *testing.T) {
	for _, tc := range []struct {
		name      string
		publicURL string
		tls       bool
		xfp       string
		secure    bool
	}{
		{name: "configured https", publicURL: "https://sozvon.example", xfp: "http", secure: true},
		{name: "direct tls", tls: true, secure: true},
		{name: "spoofed forwarded proto", xfp: "https", secure: false},
		{name: "configured local http", publicURL: "http://localhost:3000", secure: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			app := &server{cfg: config.Config{PublicURL: tc.publicURL}}
			request := httptest.NewRequest("GET", "http://localhost/api/admin", nil)
			if tc.tls {
				request.TLS = &tls.ConnectionState{}
			}
			if tc.xfp != "" {
				request.Header.Set("X-Forwarded-Proto", tc.xfp)
			}
			response := httptest.NewRecorder()
			app.setAdminCookie(response, request, "test-token", 60)
			cookies := response.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Name != adminCookieName {
				t.Fatalf("admin cookie = %+v", cookies)
			}
			if cookies[0].Secure != tc.secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode {
				t.Fatalf("admin cookie security flags = %+v", cookies[0])
			}
		})
	}
}
