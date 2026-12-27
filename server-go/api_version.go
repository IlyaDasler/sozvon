package main

import (
	"net/http"
	"regexp"
	"strings"

	"sozvon/server/internal/version"
)

// Версия нужна для совместимости. Права всегда проверяются отдельно.
type versionPolicyBody struct {
	Latest         string `json:"latest"`
	MinClient      string `json:"minClient"`
	UpdateURL      string `json:"updateUrl"`
	UpdateRequired bool   `json:"updateRequired"`
}

func (a *server) versionPolicy() versionPolicyBody {
	minVersion := a.cfg.MinClientVersion
	if minVersion == "4.0.0" && !a.requireDesktop4() {
		minVersion = "2.0.0"
	}
	return versionPolicyBody{
		Latest:    a.cfg.LatestClientVersion,
		MinClient: minVersion,
		UpdateURL: a.cfg.ClientUpdateURL,
	}
}

var sozvonUserAgent = regexp.MustCompile(`(?i)\bSozvon/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`)
var mobileUserAgent = regexp.MustCompile(`(?i)\b(Android|iPhone|iPad|iPod)\b`)

// Меняем минимум отдельно, после публикации и проверки обеих лент.
func (a *server) requireDesktop4() bool {
	return a.cfg.MinClientVersion == "4.0.0" && webVersion.MatchString(a.cfg.LatestClientVersion) && version.AtLeast(a.cfg.LatestClientVersion, "4.0.0")
}

func (a *server) clientVersionAllowed(r *http.Request) bool {
	ua := r.UserAgent()
	if mobileUserAgent.MatchString(ua) {
		return true
	}
	minimum := "2.0.0"
	if a.requireDesktop4() {
		minimum = "4.0.0"
		current := r.Header.Get("X-Client-Version")
		if _, ok := version.Parse(current); ok && !version.AtLeast(current, minimum) {
			return false
		}
	}
	match := sozvonUserAgent.FindStringSubmatch(ua)
	return match == nil || version.AtLeast(match[1], minimum)
}

func (a *server) versionInfo(w http.ResponseWriter, r *http.Request) {
	body := a.versionPolicy()
	body.UpdateRequired = !a.clientVersionAllowed(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"latest":         body.Latest,
		"minClient":      body.MinClient,
		"updateUrl":      body.UpdateURL,
		"updateRequired": body.UpdateRequired,
		"current":        strings.TrimSpace(r.Header.Get("X-Client-Version")),
		// The configured latest desktop version says nothing about the running API.
		"capabilities": []string{"room-history-after", "hub-media-packs"},
	})
}

// requireClientVersion ставится на /api целиком. Health и version остаются
// открытыми: по ним клиент и мониторинг узнают, что произошло.
func (a *server) requireClientVersion(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimSuffix(r.URL.Path, "/")
		public := path == "/api/health" || path == "/api/version" || path == "/api/time"
		legacy := strings.HasPrefix(path, "/api/admin/") || path == "/api/admin" || path == "/api/appeals"
		if public || (legacy && !a.requireDesktop4()) || a.clientVersionAllowed(r) {
			next.ServeHTTP(w, r)
			return
		}
		policy := a.versionPolicy()
		writeJSON(w, http.StatusUpgradeRequired, map[string]any{
			"error":          "Поддержка этой версии Созвона прекращена. Обновитесь до " + policy.Latest + ".",
			"updateRequired": true,
			"latest":         policy.Latest,
			"minClient":      policy.MinClient,
			"updateUrl":      policy.UpdateURL,
		})
	})
}
