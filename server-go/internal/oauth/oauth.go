package oauth

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Вход через Яндекс ID (OAuth 2.0 + PKCE). Секреты приложения остаются на сервере.

type Options struct {
	ClientID     string
	ClientSecret string
	TestBase     string
}

type Profile struct {
	ProviderID string
	Email      string
	Login      string
	Name       string
}

func (o Options) Enabled() bool { return o.ClientID != "" && o.ClientSecret != "" }

const (
	authURL     = "https://oauth.yandex.ru/authorize"
	tokenURL    = "https://oauth.yandex.ru/token" // #nosec G101 -- публичный endpoint провайдера, это не токен или секрет.
	userURL     = "https://login.yandex.ru/info?format=json"
	defaultPort = "47615"
)

// endpoint заменяет адрес провайдера на локальный тестовый сервер.
// Тестовый endpoint принимает коды авторизации и client secret, поэтому он
// никогда не должен направлять OAuth-запросы во внешнюю сеть.
func (o Options) endpoint(raw string) (string, error) {
	if o.TestBase == "" {
		return raw, nil
	}
	target, err := url.Parse(raw)
	if err != nil || target.Scheme != "https" || target.Host == "" || target.User != nil {
		return "", errors.New("неверный OAuth endpoint")
	}
	base, err := url.Parse(strings.TrimSpace(o.TestBase))
	if err != nil || base.Scheme != "http" || base.Host == "" || base.User != nil || base.Path != "" || base.RawQuery != "" || base.Fragment != "" {
		return "", errors.New("OAUTH_TEST_BASE должен быть локальным loopback-адресом")
	}
	ip := net.ParseIP(base.Hostname())
	port, portErr := strconv.Atoi(base.Port())
	if ip == nil || !ip.IsLoopback() || portErr != nil || port < 1 || port > 65535 {
		return "", errors.New("OAUTH_TEST_BASE должен быть локальным loopback-адресом")
	}
	base.Path = "/yandex" + target.Path
	base.RawPath = ""
	base.RawQuery = target.RawQuery
	base.ForceQuery = target.ForceQuery
	return base.String(), nil
}

// DefaultRedirect — приложение принимает код на localhost.
func DefaultRedirect() string {
	return "http://localhost:" + defaultPort + "/callback"
}

func (o Options) BuildURL(state, challenge, redirectURI string) (string, error) {
	if !o.Enabled() {
		return "", errors.New("этот способ входа не настроен на сервере")
	}
	endpoint, err := o.endpoint(authURL)
	if err != nil {
		return "", err
	}
	target, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	if redirectURI == "" {
		redirectURI = DefaultRedirect()
	}
	query := target.Query()
	query.Set("response_type", "code")
	query.Set("client_id", o.ClientID)
	query.Set("redirect_uri", redirectURI)
	query.Set("state", state)
	query.Set("code_challenge", challenge)
	query.Set("code_challenge_method", "S256")
	query.Set("force_confirm", "yes")
	target.RawQuery = query.Encode()
	return target.String(), nil
}

func (o Options) request(request *http.Request, what string) (map[string]any, error) {
	if request == nil || !isAllowedRequestTarget(request) {
		return nil, errors.New("неверный адрес сервиса входа")
	}
	client := &http.Client{
		Timeout: 10 * time.Second,
		// OAuth endpoints must not redirect a request containing a code,
		// verifier, client secret, or bearer token to another host.
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	// #nosec G704 -- the target is restricted by isAllowedRequestTarget above.
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("не удалось связаться с сервисом входа (%s)", what)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	var data map[string]any
	if err := json.Unmarshal(body, &data); err != nil {
		data = map[string]any{}
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 || data["error"] != nil {
		return nil, errors.New("сервис входа отклонил запрос. Попробуйте ещё раз")
	}
	return data, nil
}

// isAllowedRequestTarget is a final egress guard for OAuth requests. Callers
// may only send credentials to the fixed Yandex endpoints or to the validated
// loopback-only test server used by E2E tests.
func isAllowedRequestTarget(request *http.Request) bool {
	if request == nil || request.URL == nil || request.URL.User != nil || request.URL.RawPath != "" {
		return false
	}
	u := request.URL
	if u.Scheme == "https" && u.Port() == "" {
		switch {
		case request.Method == http.MethodPost && u.Hostname() == "oauth.yandex.ru" && u.Path == "/token":
			return true
		case request.Method == http.MethodGet && u.Hostname() == "login.yandex.ru" && u.Path == "/info":
			return true
		}
		return false
	}
	if u.Scheme != "http" || !strings.HasPrefix(u.Path, "/yandex/") {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	port, err := strconv.Atoi(u.Port())
	if ip == nil || !ip.IsLoopback() || err != nil || port < 1 || port > 65535 {
		return false
	}
	return (request.Method == http.MethodPost && u.Path == "/yandex/token") ||
		(request.Method == http.MethodGet && u.Path == "/yandex/info")
}

// FetchProfile меняет код на профиль: id, почта, логин, имя.
func (o Options) FetchProfile(code, verifier string) (*Profile, error) {
	if !o.Enabled() {
		return nil, errors.New("этот способ входа не настроен на сервере")
	}
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("code_verifier", verifier)
	form.Set("client_id", o.ClientID)
	form.Set("client_secret", o.ClientSecret)
	tokenEndpoint, err := o.endpoint(tokenURL)
	if err != nil {
		return nil, err
	}
	tokenRequest, err := http.NewRequest(http.MethodPost, tokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	tokenRequest.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	token, err := o.request(tokenRequest, "yandex token")
	if err != nil {
		return nil, err
	}
	accessToken, _ := token["access_token"].(string)
	if accessToken == "" {
		return nil, errors.New("сервис входа не выдал доступ")
	}
	infoEndpoint, err := o.endpoint(userURL)
	if err != nil {
		return nil, err
	}
	infoRequest, err := http.NewRequest(http.MethodGet, infoEndpoint, nil)
	if err != nil {
		return nil, err
	}
	infoRequest.Header.Set("Authorization", "OAuth "+accessToken)
	info, err := o.request(infoRequest, "yandex user")
	if err != nil {
		return nil, err
	}
	profile := &Profile{}
	if id, ok := info["id"]; ok {
		profile.ProviderID = fmt.Sprint(id)
	}
	profile.Email, _ = info["default_email"].(string)
	profile.Login, _ = info["login"].(string)
	if name, ok := info["display_name"].(string); ok && name != "" {
		profile.Name = name
	} else if name, ok := info["real_name"].(string); ok && name != "" {
		profile.Name = name
	} else {
		profile.Name = profile.Login
	}
	if profile.ProviderID == "" {
		return nil, errors.New("сервис входа вернул пустой профиль")
	}
	return profile, nil
}
