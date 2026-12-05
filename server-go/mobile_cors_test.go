package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestAppCORSHealthAndPreflight(t *testing.T) {
	router := chi.NewRouter()
	router.Get("/api/health", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := (&server{}).appCORS(router)

	get := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	get.Header.Set("Origin", "https://localhost")
	getResponse := httptest.NewRecorder()
	handler.ServeHTTP(getResponse, get)
	if getResponse.Code != http.StatusOK {
		t.Fatalf("health status = %d, want %d", getResponse.Code, http.StatusOK)
	}
	if got := getResponse.Header().Get("Access-Control-Allow-Origin"); got != "https://localhost" {
		t.Fatalf("health CORS origin = %q, want https://localhost", got)
	}

	preflight := httptest.NewRequest(http.MethodOptions, "/api/me", nil)
	preflight.Header.Set("Origin", "https://localhost")
	preflight.Header.Set("Access-Control-Request-Method", "GET")
	preflight.Header.Set("Access-Control-Request-Headers", "authorization, x-device-key")
	preflightResponse := httptest.NewRecorder()
	handler.ServeHTTP(preflightResponse, preflight)
	if preflightResponse.Code != http.StatusNoContent {
		t.Fatalf("preflight status = %d, want %d", preflightResponse.Code, http.StatusNoContent)
	}
	if got := preflightResponse.Header().Get("Access-Control-Allow-Origin"); got != "https://localhost" {
		t.Fatalf("preflight CORS origin = %q, want https://localhost", got)
	}
	if got := preflightResponse.Header().Get("Access-Control-Allow-Headers"); !strings.Contains(strings.ToLower(got), "x-device-key") {
		t.Fatalf("preflight CORS headers = %q, want X-Device-Key", got)
	}
}

func TestAppCORSRejectsForeignOrigins(t *testing.T) {
	router := chi.NewRouter()
	router.Get("/api/health", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := (&server{}).appCORS(router)
	request := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	request.Header.Set("Origin", "https://attacker.example")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("health status = %d, want %d", response.Code, http.StatusOK)
	}
	if response.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("foreign origin received CORS permission")
	}
}

func TestAppCORSAllowsElectronFileOriginWithoutAllowingOpaqueNull(t *testing.T) {
	router := chi.NewRouter()
	router.Get("/api/me", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := (&server{}).appCORS(router)
	for _, origin := range []string{"file://", "file://localhost"} {
		request := httptest.NewRequest(http.MethodOptions, "/api/me", nil)
		request.Header.Set("Origin", origin)
		request.Header.Set("Access-Control-Request-Method", "GET")
		request.Header.Set("Access-Control-Request-Headers", "authorization, x-device-key")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusNoContent {
			t.Errorf("preflight for %q status = %d, want 204", origin, response.Code)
		}
		if got := response.Header().Get("Access-Control-Allow-Origin"); got != origin {
			t.Errorf("preflight for %q allowed origin = %q", origin, got)
		}
	}

	request := httptest.NewRequest(http.MethodOptions, "/api/me", nil)
	request.Header.Set("Origin", "null")
	request.Header.Set("Access-Control-Request-Method", "GET")
	request.Header.Set("Access-Control-Request-Headers", "authorization, x-device-key")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusMethodNotAllowed || response.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("opaque null origin got CORS response: status=%d origin=%q", response.Code, response.Header().Get("Access-Control-Allow-Origin"))
	}
}
