package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"sozvon/server/internal/config"
)

func TestVersionDesktopTransition(t *testing.T) {
	app := &server{cfg: config.Config{MinClientVersion: "4.0.0", LatestClientVersion: "4.0.0"}, limits: newLimiter()}
	routes := app.routes()
	for _, tc := range []struct {
		ua, version string
		old         bool
	}{
		{"Sozvon/1.9.0", "", true},
		{"Mozilla/5.0 (Windows NT 10.0) sozvon/3.9.5 Electron/45.0", "", true},
		{"Mozilla/5.0 (Macintosh) Electron/44.0", "3.9.0", true},
		{"", "3.9.1", true},
		{"Sozvon/3.9.5", "3.9.5", true},
		{"Sozvon/4.0.0", "4.0.0", false},
		{"Sozvon/4.0.0-rc.1", "", true},
		{"", "4.0.0-beta.2", true},
		{"Sozvon/4.0.1", "4.0.1", false},
		{"Sozvon/5.0.0", "", false},
		{"Mozilla/5.0 (Android; wv)", "1.0.457", false},
		{"Mozilla/5.0 (iPhone)", "1.0.457", false},
		{"Mozilla/5.0 Chrome/140", "", false},
	} {
		req := httptest.NewRequest("GET", "/api/version", nil)
		req.Header.Set("User-Agent", tc.ua)
		req.Header.Set("X-Client-Version", tc.version)
		rec := httptest.NewRecorder()
		routes.ServeHTTP(rec, req)
		var policy versionPolicyBody
		if json.Unmarshal(rec.Body.Bytes(), &policy) != nil || rec.Code != 200 || policy.UpdateRequired != tc.old || policy.MinClient != "4.0.0" {
			t.Errorf("%+v: %d %+v", tc, rec.Code, policy)
		}
		if !tc.old {
			continue
		}
		for _, path := range []string{"/api/me", "/api/admin/users", "/ws"} {
			req = httptest.NewRequest("GET", path, nil)
			req.Header.Set("User-Agent", tc.ua)
			req.Header.Set("X-Client-Version", tc.version)
			rec = httptest.NewRecorder()
			routes.ServeHTTP(rec, req)
			var msg struct {
				UpdateRequired   bool
				Error, MinClient string
			}
			if rec.Code != http.StatusUpgradeRequired || json.Unmarshal(rec.Body.Bytes(), &msg) != nil || !msg.UpdateRequired || msg.Error == "" || msg.MinClient != "4.0.0" {
				t.Errorf("%+v: %s %d", tc, path, rec.Code)
			}
		}
	}
	for _, latest := range []string{"3.9.5", "4.0.0-rc.1", ""} {
		app.cfg.LatestClientVersion = latest
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/version", nil)
		req.Header.Set("User-Agent", "Sozvon/3.9.5")
		routes.ServeHTTP(rec, req)
		var p versionPolicyBody
		if json.Unmarshal(rec.Body.Bytes(), &p) != nil || p.UpdateRequired || p.MinClient == "4.0.0" {
			t.Errorf("premature cutoff: %+v", p)
		}
	}
}

func TestStaticPublicFilesOnly(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "images"), 0700); err != nil {
		t.Fatal(err)
	}
	app := &server{cfg: config.Config{WebDir: dir}}
	handler := app.staticHandler()
	for _, file := range []string{".env", "config.pem", "images/.internal.js", "images/db.sqlite", "images/.release", "backup.zip"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{".env", "config.pem", "images/.internal.js", "images/db.sqlite", "images/.release", "backup.zip", "images/", "images"} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest("GET", "/"+name, nil))
		if rec.Code != 404 {
			t.Errorf("%s: %d", name, rec.Code)
		}
	}
}
