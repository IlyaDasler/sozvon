package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/auth"
	"sozvon/server/internal/oauth"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestWebOAuthSession(t *testing.T) {
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/yandex/token":
			w.Write([]byte(`{"access_token":"fake"}`))
		case "/yandex/info":
			w.Write([]byte(`{"id":"test-user","login":"tester","display_name":"Tester"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer mock.Close()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err = st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("oauth-tests"), limits: newLimiter(), hub: realtime.NewHub(), oauth: oauth.Options{ClientID: "test", ClientSecret: "test", TestBase: mock.URL}}
	app.cfg.AuthRateLimit = 100
	router := chi.NewRouter()
	router.Get("/api/oauth/{provider}/web", app.oauthWebStart)
	router.Get("/api/oauth/{provider}/callback", app.oauthWebCallback)
	router.Post("/api/oauth/web/exchange", app.oauthWebExchange)
	router.Post("/api/signup/complete", app.signupComplete)
	call := func(path, body string, cookie *http.Cookie) *http.Response {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, "http://localhost:3000/api/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Device-Key", "browser-device")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w.Result()
	}
	start := func() (*http.Cookie, string) {
		t.Helper()
		res := call("oauth/yandex/web", "", nil)
		u, err := res.Location()
		if err != nil || len(res.Cookies()) != 1 {
			t.Fatalf("start %d: %v", res.StatusCode, err)
		}
		cookie := res.Cookies()[0]
		res = call("oauth/yandex/callback?state="+u.Query().Get("state")+"&code=fake", "", cookie)
		u, err = res.Location()
		if err != nil || u.Query().Get("oauth_code") == "" {
			t.Fatalf("callback %d: %v %v", res.StatusCode, u, err)
		}
		return cookie, `{"code":"` + u.Query().Get("oauth_code") + `"}`
	}
	const exchange = "oauth/web/exchange"
	cookie, body := start()
	if _, _, exists, err := st.FindIdentity("yandex", "test-user"); err != nil || exists {
		t.Fatalf("abandoned callback created profile, err=%v", err)
	}
	app.cfg.InviteCode = "invite"
	cookie, body = start()
	for _, other := range []*http.Cookie{nil, {Name: stateCookie, Value: "another-browser"}} {
		if res := call(exchange, body, other); res.StatusCode != 400 {
			t.Fatalf("foreign exchange: %d", res.StatusCode)
		}
	}
	res := call(exchange, body, cookie)
	var signup struct{ Ticket string }
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&signup) != nil || signup.Ticket == "" {
		t.Fatalf("invitation: %d", res.StatusCode)
	}
	signupBody := `{"ticket":"` + signup.Ticket + `","inviteCode":"invite"}`
	if res = call("signup/complete", signupBody, nil); res.StatusCode != 200 {
		t.Fatalf("signup: %d", res.StatusCode)
	}
	if res = call("signup/complete", signupBody, nil); res.StatusCode != 409 {
		t.Fatalf("reused signup ticket: %d", res.StatusCode)
	}
	uid, _, exists, err := st.FindIdentity("yandex", "test-user")
	if err != nil || !exists {
		t.Fatal("missing identity", err)
	}
	session := func() string {
		t.Helper()
		sessions, err := st.SessionsOf(uid)
		if err != nil || len(sessions) != 1 || sessions[0].DeviceKeyHash != auth.HashDeviceKey("browser-device") {
			t.Fatalf("expected one bound device, got %d: %v", len(sessions), err)
		}
		return sessions[0].ID
	}
	initial := session()
	cookie, body = start()
	if session() != initial {
		t.Fatal("callback replaced session before exchange")
	}
	res = call(exchange, body, cookie)
	var login struct{ Token string }
	if res.StatusCode != 200 || res.Header.Get("Cache-Control") != "no-store" || json.NewDecoder(res.Body).Decode(&login) != nil || login.Token == "" || session() == initial {
		t.Fatalf("login: %d", res.StatusCode)
	}
	if res = call(exchange, body, cookie); res.StatusCode != 400 {
		t.Fatal("replayed login")
	}
	cookie, body = start()
	if err := st.EnableTotp(uid, "abc", "[]"); err != nil {
		t.Fatal(err)
	}
	if res = call(exchange, body, cookie); res.StatusCode != 403 {
		t.Fatalf("second factor: %d", res.StatusCode)
	}
	cookie, body = start()
	if err := st.DeleteIdentity(uid, "yandex"); err != nil {
		t.Fatal(err)
	}
	if res = call(exchange, body, cookie); res.StatusCode != 409 {
		t.Fatalf("unlinked: %d", res.StatusCode)
	}
}
