package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/oauth"
	"sozvon/server/internal/store"
)

// Вход через Яндекс ID: приложение и браузер, привязка профиля, регистрация по приглашению.

const (
	webFlowTTL  = 10 * time.Minute
	webCodeTTL  = time.Minute
	ticketTTL   = 15 * time.Minute
	stateCookie = "sozvon_oauth"
)

type oauthTicket struct {
	Provider   string `json:"provider"`
	ProviderID string `json:"providerId"`
	Email      string `json:"email"`
	Login      string `json:"login"`
	Name       string `json:"name"`
	Expires    int64  `json:"exp"`
}

type webFlow struct {
	provider string
	verifier string
	expires  time.Time
}

type webCode struct {
	state, provider string
	profile         *oauth.Profile
	userID          int64
	expires         time.Time
}

type oauthState struct {
	mu    sync.Mutex
	flows map[string]webFlow
	codes map[string]webCode
}

func (a *server) signTicket(ticket oauthTicket) string {
	raw, _ := json.Marshal(ticket)
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte(encoded))
	return encoded + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *server) readTicket(value string) (*oauthTicket, bool) {
	parts := strings.Split(value, ".")
	if len(parts) != 2 {
		return nil, false
	}
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte(parts[0]))
	given, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || !hmac.Equal(mac.Sum(nil), given) {
		return nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, false
	}
	var ticket oauthTicket
	if err := json.Unmarshal(raw, &ticket); err != nil {
		return nil, false
	}
	if ticket.Expires < time.Now().UnixMilli() {
		return nil, false
	}
	return &ticket, true
}

func providerName(id string) string {
	if id == "yandex" {
		return "Яндекс"
	}
	return id
}

func (a *server) oauthProviders(w http.ResponseWriter, _ *http.Request) {
	list := []map[string]any{}
	if a.oauth.Enabled() {
		list = append(list, map[string]any{"id": "yandex", "name": providerName("yandex")})
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *server) oauthURL(w http.ResponseWriter, r *http.Request) {
	provider := chi.URLParam(r, "provider")
	if provider != "yandex" || !a.oauth.Enabled() {
		fail(http.StatusNotFound, "Этот способ входа не настроен на сервере").write(w)
		return
	}
	state := strings.TrimSpace(r.URL.Query().Get("state"))
	challenge := strings.TrimSpace(r.URL.Query().Get("challenge"))
	if len(state) < 8 || len(challenge) < 16 {
		fail(http.StatusBadRequest, "Неверные параметры входа").write(w)
		return
	}
	redirect := strings.TrimSpace(r.URL.Query().Get("redirectUri"))
	// Desktop OAuth callbacks are handled only by the local listener. Do not
	// let callers turn this endpoint into an authorization-code redirector.
	// Browser OAuth uses oauthWebStart and its own server-side callback URL.
	if redirect != "" && redirect != oauth.DefaultRedirect() {
		fail(http.StatusBadRequest, "Неверный адрес возврата").write(w)
		return
	}
	url, err := a.oauth.BuildURL(state, challenge, redirect)
	if err != nil {
		fail(http.StatusBadGateway, err.Error()).write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"url": url})
}

// oauthAuth — вход/регистрация/привязка после кода из приложения.
func (a *server) oauthAuth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "oauth-login") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}

	provider := chi.URLParam(r, "provider")
	if provider != "yandex" || !a.oauth.Enabled() {
		fail(http.StatusNotFound, "Этот способ входа не настроен на сервере").write(w)
		return
	}
	var request struct {
		Code         string `json:"code"`
		CodeVerifier string `json:"codeVerifier"`
		Mode         string `json:"mode"`
		InviteCode   string `json:"inviteCode"`
	}
	if err := decode(r, &request); err != nil || request.Code == "" || len(request.CodeVerifier) < 16 {
		fail(http.StatusBadRequest, "Неверные параметры входа").write(w)
		return
	}

	if request.Mode == "link" {
		a.requireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			a.linkOAuth(w, r, provider, request.Code, request.CodeVerifier)
		})).ServeHTTP(w, r)
		return
	}
	if request.Mode != "" && request.Mode != "login" {
		fail(http.StatusBadRequest, "Неверный способ входа").write(w)
		return
	}
	profile, err := a.oauth.FetchProfile(request.Code, request.CodeVerifier)
	if err != nil {
		fail(http.StatusBadGateway, err.Error()).write(w)
		return
	}

	a.finishOAuth(w, r, provider, profile, request.InviteCode, nil)
}

func (a *server) linkOAuth(w http.ResponseWriter, r *http.Request, provider, code, verifier string) {
	user := r.Context().Value(userKey).(*store.User)
	session := r.Context().Value(sessionKey).(*store.Session)
	profile, err := a.oauth.FetchProfile(code, verifier)
	if err != nil {
		fail(http.StatusBadGateway, err.Error()).write(w)
		return
	}
	if a.oauthBlacklisted(profile.ProviderID) {
		fail(http.StatusForbidden, "Вход через этот аккаунт недоступен").write(w)
		return
	}
	err = a.store.LinkIdentity(user, session.ID, provider, profile.ProviderID, profile.Email)
	switch {
	case errors.Is(err, store.ErrIdentityTaken):
		fail(http.StatusConflict, "Этот аккаунт уже привязан. Проверьте способы входа").write(w)
	case errors.Is(err, store.ErrNotFound), errors.Is(err, store.ErrCredentialsChanged):
		fail(http.StatusUnauthorized, "Сеанс изменился. Войдите заново").write(w)
	case err != nil:
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
	default:
		a.respondSelf(w, user.ID)
	}
}

func (a *server) finishOAuth(w http.ResponseWriter, r *http.Request, provider string, profile *oauth.Profile, inviteCode string, web *webCode) {
	if a.oauthBlacklisted(profile.ProviderID) {
		fail(http.StatusForbidden, "Вход через этот аккаунт недоступен").write(w)
		return
	}
	userID, _, exists, err := a.store.FindIdentity(provider, profile.ProviderID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if web != nil && web.userID != userID {
		fail(http.StatusConflict, "Привязка аккаунта изменилась. Войдите ещё раз").write(w)
		return
	}
	if exists {
		user, err := a.store.UserByID(userID)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		a.enterUser(w, r, user, false, provider, profile.ProviderID)
		return
	}

	if a.blacklistBlocked(r, profile.Login, profile.Email, "") {
		fail(http.StatusForbidden, "Регистрация недоступна").write(w)
		return
	}
	// Профиль новый: без кода приглашения выдаём подписанный пропуск
	if a.cfg.InviteCode != "" && strings.TrimSpace(inviteCode) != a.cfg.InviteCode {
		ticket := a.signTicket(oauthTicket{
			Provider: provider, ProviderID: profile.ProviderID,
			Email: profile.Email, Login: profile.Login, Name: profile.Name,
			Expires: time.Now().Add(ticketTTL).UnixMilli(),
		})
		if web != nil {
			writeJSON(w, http.StatusOK, map[string]any{"ticket": ticket})
			return
		}
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":      "Аккаунт подтверждён. Введите код приглашения, чтобы создать профиль",
			"needInvite": true,
			"ticket":     ticket,
		})
		return
	}
	user, err := a.createOAuthUser(provider, profile)
	if err != nil {
		if errors.Is(err, store.ErrIdentityTaken) {
			fail(http.StatusConflict, "Этот аккаунт уже привязан к другому профилю — войдите через него ещё раз").write(w)
			return
		}
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.enterUser(w, r, user, true, provider, profile.ProviderID)
}

func (a *server) createOAuthUser(provider string, profile *oauth.Profile) (*store.User, error) {
	source := profile.Email
	if source == "" {
		source = profile.Login
	}
	username, err := a.makeUsername(source)
	if err != nil {
		return nil, err
	}
	display := strings.TrimSpace(profile.Name)
	if display == "" {
		display = username
	}
	if len([]rune(display)) > 32 {
		display = string([]rune(display)[:32])
	}
	return a.store.CreateUserWithIdentity(username, display, colors[time.Now().UnixNano()%int64(len(colors))], provider, profile.ProviderID, profile.Email)
}

func (a *server) enterUser(w http.ResponseWriter, r *http.Request, user *store.User, created bool, provider, providerID string) {
	if a.banActive(user) {
		fail(http.StatusForbidden, "Вход в аккаунт недоступен").write(w)
		return
	}
	// OAuth-вход не заменяет второй фактор: иначе включённый TOTP
	// обходится одним паролем/аккаунтом сервиса.
	if user.TotpSecret != "" {
		fail(http.StatusForbidden, "У аккаунта включён второй фактор — войдите по логину и паролю").write(w)
		return
	}
	self, err := a.self(user)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	token, _, err := a.startSession(user, r, false, &store.LoginIdentity{Provider: provider, ProviderID: providerID})
	if errors.Is(err, store.ErrCredentialsChanged) {
		fail(http.StatusConflict, "Данные аккаунта изменились. Войдите ещё раз").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := map[string]any{"token": token, "user": self}
	if created {
		body["created"] = true
	}
	writeJSON(w, http.StatusOK, body)
}

// signupComplete — профиль по пропуску из OAuth и коду приглашения.
func (a *server) signupComplete(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "register") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}

	var request struct {
		Ticket     string `json:"ticket"`
		InviteCode string `json:"inviteCode"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if a.cfg.InviteCode != "" && strings.TrimSpace(request.InviteCode) != a.cfg.InviteCode {
		fail(http.StatusForbidden, "Неверный код приглашения. Спросите его у владельца сервера").write(w)
		return
	}
	ticket, ok := a.readTicket(request.Ticket)
	if !ok {
		fail(http.StatusBadRequest, "Время на регистрацию истекло. Войдите через сервис ещё раз").write(w)
		return
	}
	if ticket.Provider != "yandex" || !a.oauth.Enabled() || a.oauthBlacklisted(ticket.ProviderID) || a.blacklistBlocked(r, ticket.Login, ticket.Email, "") {
		fail(http.StatusForbidden, "Регистрация недоступна").write(w)
		return
	}
	user, err := a.createOAuthUser(ticket.Provider, &oauth.Profile{ProviderID: ticket.ProviderID, Email: ticket.Email, Login: ticket.Login, Name: ticket.Name})
	if err != nil {
		if errors.Is(err, store.ErrIdentityTaken) {
			fail(http.StatusConflict, "Этот аккаунт уже привязан к другому профилю — войдите через него ещё раз").write(w)
			return
		}
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.enterUser(w, r, user, true, ticket.Provider, ticket.ProviderID)
}

func (a *server) publicBase(r *http.Request) (string, error) {
	if a.cfg.PublicURL != "" {
		configured := strings.TrimSpace(a.cfg.PublicURL)
		parsed, err := url.Parse(configured)
		if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
			return "", errors.New("PUBLIC_URL должен быть корректным публичным адресом без учётных данных и query")
		}
		if parsed.Scheme == "https" {
			return strings.TrimRight(configured, "/"), nil
		}
		ip := net.ParseIP(parsed.Hostname())
		if parsed.Scheme == "http" && (strings.EqualFold(parsed.Hostname(), "localhost") || (ip != nil && ip.IsLoopback())) {
			return strings.TrimRight(configured, "/"), nil
		}
		return "", errors.New("PUBLIC_URL для внешнего веб-входа должен использовать HTTPS")
	}
	host := r.Host
	if parsedHost, _, err := net.SplitHostPort(host); err == nil {
		host = parsedHost
	}
	host = strings.Trim(host, "[]")
	if !strings.EqualFold(host, "localhost") {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return "", errors.New("для веб-входа на внешнем адресе настройте PUBLIC_URL")
		}
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return scheme + "://" + r.Host, nil
}

func (a *server) secureCookie(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	// Do not trust X-Forwarded-Proto from an arbitrary client. The deployment
	// proxy's external scheme is configured explicitly via PUBLIC_URL.
	public, err := url.Parse(strings.TrimSpace(a.cfg.PublicURL))
	return err == nil && strings.EqualFold(public.Scheme, "https") && public.Host != "" && public.User == nil
}

// oauthWebStart — вход из браузера: state и verifier живут на сервере, в куки уходит только state.
func (a *server) oauthWebStart(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "oauth-start") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}

	provider := chi.URLParam(r, "provider")
	if provider != "yandex" || !a.oauth.Enabled() {
		http.Error(w, "Этот способ входа не настроен на сервере", http.StatusNotFound)
		return
	}
	state := auth.RandomID(16)
	verifier := auth.RandomID(48)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	base, err := a.publicBase(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	redirect := base + "/api/oauth/" + provider + "/callback"
	url, err := a.oauth.BuildURL(state, challenge, redirect)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	a.webOAuth.mu.Lock()
	now := time.Now()
	if a.webOAuth.flows == nil {
		a.webOAuth.flows = make(map[string]webFlow)
		a.webOAuth.codes = make(map[string]webCode)
	}
	for code, entry := range a.webOAuth.codes {
		if !entry.expires.After(now) {
			delete(a.webOAuth.codes, code)
		}
	}
	for key, flow := range a.webOAuth.flows {
		if flow.expires.Before(now) {
			delete(a.webOAuth.flows, key)
		}
	}
	a.webOAuth.flows[state] = webFlow{provider: provider, verifier: verifier, expires: now.Add(webFlowTTL)}
	a.webOAuth.mu.Unlock()
	secureCookie := a.secureCookie(r) || strings.HasPrefix(strings.ToLower(base), "https://")
	// #nosec G124 -- Secure follows TLS or the validated public OAuth origin; HttpOnly and SameSite are explicit.
	http.SetCookie(w, &http.Cookie{
		Name: stateCookie, Value: state, Path: "/api/oauth",
		MaxAge: 600, HttpOnly: true, SameSite: http.SameSiteLaxMode,
		Secure: secureCookie,
	})
	// #nosec G710 -- URL is produced by OAuth BuildURL with a fixed provider endpoint and server-owned redirect URI.
	http.Redirect(w, r, url, http.StatusFound)
}

// oauthWebCallback — сервис вернул код: меняем на профиль и отдаём браузеру одноразовый код.
func (a *server) oauthWebCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")

	provider := chi.URLParam(r, "provider")
	if provider != "yandex" {
		http.NotFound(w, r)
		return
	}
	state := r.URL.Query().Get("state")
	code := r.URL.Query().Get("code")
	cookie, _ := r.Cookie(stateCookie)
	a.webOAuth.mu.Lock()
	flow, ok := a.webOAuth.flows[state]
	if ok && (cookie == nil || cookie.Value != state || flow.provider != provider || flow.expires.Before(time.Now())) {
		ok = false
	}
	if ok {
		delete(a.webOAuth.flows, state)
	}
	a.webOAuth.mu.Unlock()
	if !ok || code == "" {
		http.Redirect(w, r, "/?oauth_error="+urlQueryEscape("Ответ сервиса не прошёл проверку, попробуйте ещё раз"), http.StatusFound)
		return
	}
	profile, err := a.oauth.FetchProfile(code, flow.verifier)
	if err != nil {
		// #nosec G710 -- destination is a fixed relative route; error text is query-escaped.
		http.Redirect(w, r, "/?oauth_error="+urlQueryEscape(err.Error()), http.StatusFound)
		return
	}
	webCodeValue := auth.RandomID(24)
	userID, _, _, err := a.store.FindIdentity(provider, profile.ProviderID)
	if err != nil {
		http.Redirect(w, r, "/?oauth_error="+urlQueryEscape("Не удалось проверить профиль"), http.StatusFound)
		return
	}
	entry := webCode{state: state, provider: provider, profile: profile, userID: userID, expires: time.Now().Add(webCodeTTL)}
	a.webOAuth.mu.Lock()
	a.webOAuth.codes[webCodeValue] = entry
	a.webOAuth.mu.Unlock()
	http.Redirect(w, r, "/?oauth_code="+webCodeValue, http.StatusFound)
}

func urlQueryEscape(value string) string {
	return url.QueryEscape(value)
}

// oauthWebExchange — браузер меняет одноразовый код на вход или пропуск регистрации.
func (a *server) oauthWebExchange(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "oauth-exchange") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}

	var request struct {
		Code string `json:"code"`
	}
	if err := decode(r, &request); err != nil || request.Code == "" {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	cookie, err := r.Cookie(stateCookie)
	a.webOAuth.mu.Lock()
	entry, ok := a.webOAuth.codes[request.Code]
	expired := !entry.expires.After(time.Now())
	valid := ok && !expired && err == nil && cookie.Value == entry.state
	if valid || expired {
		delete(a.webOAuth.codes, request.Code)
	}
	a.webOAuth.mu.Unlock()
	if !valid {
		fail(http.StatusBadRequest, "Код входа устарел — начните заново").write(w)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: stateCookie, Path: "/api/oauth", MaxAge: -1, HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: a.secureCookie(r)})
	a.finishOAuth(w, r, entry.provider, entry.profile, "", &entry)
}

// unlinkIdentity — отвязать сервис; пароль должен остаться, иначе войти будет нечем.
func (a *server) unlinkIdentity(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	provider := chi.URLParam(r, "provider")
	if user.PasswordHash == "" {
		fail(http.StatusBadRequest, "Сначала задайте пароль, иначе вы не сможете войти в профиль").write(w)
		return
	}
	if err := a.store.DeleteIdentity(user.ID, provider); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.respondSelf(w, user.ID)
}
