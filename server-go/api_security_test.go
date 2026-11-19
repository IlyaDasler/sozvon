package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

func TestDecodeRejectsOversizedJSON(t *testing.T) {
	var payload map[string]string
	body := `{"value":"` + strings.Repeat("x", (16<<10)+1) + `"}`
	req := httptest.NewRequest(http.MethodPost, "/api/test", bytes.NewBufferString(body))
	if err := decode(req, &payload); err == nil {
		t.Fatal("JSON body larger than 16 KiB was accepted")
	}

	valid := httptest.NewRequest(http.MethodPost, "/api/test", bytes.NewBufferString(`{"value":"ok"}`))
	if err := decode(valid, &payload); err != nil {
		t.Fatalf("small valid JSON body rejected: %v", err)
	}
	if payload["value"] != "ok" {
		t.Fatalf("decoded value = %q, want ok", payload["value"])
	}
}

func TestValidateRoomEnvelopeSupportsV4WithoutEpoch(t *testing.T) {
	validV4 := json.RawMessage(`{"v":4,"conv":"room:42","from":9,"payload":{"iv":"iv","ct":"ct"},"copies":[{}],"accountCopies":[]}`)
	if err := validateRoomEnvelope(validV4, 42, 9, 0); err != nil {
		t.Fatalf("valid v4 room envelope rejected: %v", err)
	}
	if err := validateRoomEnvelope(validV4, 43, 9, 0); err == nil {
		t.Fatal("v4 envelope for another room was accepted")
	}
	if err := validateRoomEnvelope(validV4, 42, 10, 0); err == nil {
		t.Fatal("v4 envelope with a mismatched sender was accepted")
	}
	if err := validateRoomEnvelope(json.RawMessage(`{"v":4,"conv":"room:42","from":9,"payload":{"iv":"iv","ct":"ct"},"copies":[]}`), 42, 9, 0); err == nil {
		t.Fatal("v4 envelope without recipient key copies was accepted")
	}
}

func TestValidateRoomEnvelopeChecksLegacyEpoch(t *testing.T) {
	valid := json.RawMessage(`{"v":1,"epoch":2,"iv":"iv","ct":"ct"}`)
	if err := validateRoomEnvelope(valid, 42, 9, 2); err != nil {
		t.Fatalf("known legacy epoch rejected: %v", err)
	}
	if err := validateRoomEnvelope(valid, 42, 9, 1); !errors.Is(err, errRoomEnvelopeEpoch) {
		t.Fatalf("future legacy epoch error = %v, want unknown epoch", err)
	}
	if err := validateRoomEnvelope(json.RawMessage(`{"v":1,"iv":"iv","ct":"ct"}`), 42, 9, 2); err == nil {
		t.Fatal("legacy envelope without epoch was accepted")
	}
}

func TestSecurityHeadersAreApplied(t *testing.T) {
	base := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := (&server{}).securityHeaders(base)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/health", nil))

	for header, want := range map[string]string{
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options":        "DENY",
		"Referrer-Policy":        "no-referrer",
	} {
		if got := response.Header().Get(header); got != want {
			t.Errorf("%s = %q, want %q", header, got, want)
		}
	}
}

func TestRoutesLeaveHSTSToTLSProxy(t *testing.T) {
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	(&server{}).routes().ServeHTTP(response, request)

	values := response.Header().Values("Strict-Transport-Security")
	if len(values) != 0 {
		t.Fatalf("Go backend emitted HSTS headers %q; the TLS proxy must own this header", values)
	}
}

func TestMeResponseIsNeverCached(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("cachecheck", "", "Cache Check", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st}
	request := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.me(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("/me status = %d, body = %s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("/me Cache-Control = %q, want private, no-store", got)
	}
}

func TestRejectedLegacyRoomInviteDoesNotCreateDefaultHub(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("legacy-room-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st}
	request := httptest.NewRequest(http.MethodPost, "/api/rooms", strings.NewReader(`{"name":"Legacy","kind":"text","memberIds":[999999]}`))
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.createRoom(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("invalid invite status=%d body=%s, want 400", response.Code, response.Body.String())
	}
	hubs, err := st.HubsOf(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(hubs) != 0 {
		t.Fatalf("rejected request created %d default hubs", len(hubs))
	}
}

func TestHubPatchValidatesBeforeChangingAnySettings(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("hub-patch-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(user.ID, "Original", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st}
	for _, body := range []string{
		`{"name":"` + strings.Repeat("x", 41) + `","privacy":"hidden"}`,
		`{"iconColor":"#GGGGGG","privacy":"hidden"}`,
	} {
		request := httptest.NewRequest(http.MethodPatch, "/api/hubs/"+itoa(hub.ID), strings.NewReader(body))
		routeContext := chi.NewRouteContext()
		routeContext.URLParams.Add("id", itoa(hub.ID))
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, routeContext)
		request = request.WithContext(context.WithValue(ctx, userKey, user))
		response := httptest.NewRecorder()
		app.patchHub(response, request)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("patch %s status=%d body=%s, want 400", body, response.Code, response.Body.String())
		}
		current, err := st.HubByID(hub.ID)
		if err != nil {
			t.Fatal(err)
		}
		if current.Name != "Original" || current.Privacy != "public" {
			t.Fatalf("rejected patch changed hub: name=%q privacy=%q", current.Name, current.Privacy)
		}
	}
}

func TestLinkPreviewIsRateLimitedPerUser(t *testing.T) {
	app := &server{limits: newLimiter()}
	user := &store.User{ID: 456}
	for i := 0; i < 31; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/link-preview?url=not-a-url", nil)
		req = req.WithContext(context.WithValue(req.Context(), userKey, user))
		response := httptest.NewRecorder()
		app.linkPreview(response, req)
		want := http.StatusBadRequest
		if i == 30 {
			want = http.StatusTooManyRequests
		}
		if response.Code != want {
			t.Fatalf("attempt %d: status = %d, want %d", i+1, response.Code, want)
		}
	}
}

func TestRoomHistoryRejectsMalformedBeforeCursor(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("roomcursor", "", "Room Cursor", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.CreateHub(user.ID, "Cursor test", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	rooms, err := st.RoomsOf(user.ID)
	if err != nil || len(rooms) == 0 {
		t.Fatalf("rooms = %v, err = %v", rooms, err)
	}
	app := &server{store: st}
	for _, cursor := range []string{"not-a-number", "0", "-1"} {
		request := httptest.NewRequest(http.MethodGet, "/api/rooms/"+itoa(rooms[0].ID)+"/messages?before="+cursor, nil)
		routeContext := chi.NewRouteContext()
		routeContext.URLParams.Add("id", itoa(rooms[0].ID))
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, routeContext)
		ctx = context.WithValue(ctx, userKey, user)
		request = request.WithContext(ctx)
		response := httptest.NewRecorder()
		app.roomMessages(response, request)
		if response.Code != http.StatusBadRequest {
			t.Errorf("cursor %q: status = %d, want 400", cursor, response.Code)
		}
	}
}
