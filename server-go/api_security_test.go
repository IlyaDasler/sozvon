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

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestPatchMeRejectsUntrustedCSSColorsAndAllowsClearing(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("profile-color-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	initialBanner, initialName := "#445566", "#778899"
	if err := st.UpdateProfile(user.ID, nil, nil, nil, &initialBanner, &initialName); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, hub: realtime.NewHub()}

	for _, body := range []string{
		`{"avatarColor":"url(https://attacker.example/pixel)"}`,
		`{"bannerColor":"url(https://attacker.example/pixel)"}`,
		`{"nameColor":"#112233; background-image:url(https://attacker.example/pixel)"}`,
	} {
		request := httptest.NewRequest(http.MethodPatch, "/api/me", strings.NewReader(body))
		request = request.WithContext(context.WithValue(request.Context(), userKey, user))
		response := httptest.NewRecorder()
		app.patchMe(response, request)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("patch %s status=%d body=%s, want 400", body, response.Code, response.Body.String())
		}
	}

	current, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.AvatarColor != "#336699" || current.BannerColor != initialBanner || current.NameColor != initialName {
		t.Fatalf("rejected colors changed profile: avatar=%q banner=%q name=%q", current.AvatarColor, current.BannerColor, current.NameColor)
	}

	request := httptest.NewRequest(http.MethodPatch, "/api/me", strings.NewReader(`{"bannerColor":"","nameColor":""}`))
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.patchMe(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("clear colors status=%d body=%s, want 200", response.Code, response.Body.String())
	}
	current, err = st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.BannerColor != "" || current.NameColor != "" {
		t.Fatalf("empty color did not clear optional colors: banner=%q name=%q", current.BannerColor, current.NameColor)
	}

	storedUnsafeColor := "url(https://attacker.example/pixel)"
	if err := st.UpdateProfile(user.ID, nil, &storedUnsafeColor, nil, &storedUnsafeColor, &storedUnsafeColor); err != nil {
		t.Fatal(err)
	}
	current, err = st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	public := app.publicUser(current)
	if public["avatarColor"] != "#555555" || public["bannerColor"] != nil || public["nameColor"] != nil {
		t.Fatalf("unsafe legacy profile colors leaked to clients: %#v", public)
	}
	self, err := app.self(current)
	if err != nil {
		t.Fatal(err)
	}
	if self.AvatarColor != "#555555" || self.BannerColor != nil || self.NameColor != nil {
		t.Fatalf("unsafe legacy self colors leaked to client: avatar=%q banner=%v name=%v", self.AvatarColor, self.BannerColor, self.NameColor)
	}
}

func TestRoleColorEndpointsRejectCSSURLsBeforeMutation(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("role-color-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Role colors", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "Role color room", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, hub: realtime.NewHub(), voice: newVoiceManager()}

	call := func(handler http.HandlerFunc, method, path, body string, routeValues map[string]string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, path, strings.NewReader(body))
		route := chi.NewRouteContext()
		for key, value := range routeValues {
			route.URLParams.Add(key, value)
		}
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
		ctx = context.WithValue(ctx, userKey, owner)
		response := httptest.NewRecorder()
		handler(response, request.WithContext(ctx))
		return response
	}
	badColor := `"url(https://attacker.example/pixel)"`

	response := call(app.hubRole, http.MethodPost, "/api/hubs/1/roles", `{"name":"Injected","color":`+badColor+`}`, map[string]string{"id": itoa(hub.ID)})
	if response.Code != http.StatusBadRequest {
		t.Fatalf("hub role create status=%d body=%s, want 400", response.Code, response.Body.String())
	}
	hubAfter, err := st.HubByID(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(hubAfter.Roles) != 1 {
		t.Fatalf("rejected hub role color created %d roles, want only the default role", len(hubAfter.Roles))
	}

	roleID := itoa(hubAfter.Roles[0].ID)
	response = call(app.hubRole, http.MethodPatch, "/api/hubs/1/roles/1", `{"color":`+badColor+`}`, map[string]string{"id": itoa(hub.ID), "roleId": roleID})
	if response.Code != http.StatusBadRequest {
		t.Fatalf("hub role update status=%d body=%s, want 400", response.Code, response.Body.String())
	}

	response = call(app.roomRoles, http.MethodPost, "/api/rooms/1/roles", `{"name":"Injected","color":`+badColor+`}`, map[string]string{"id": itoa(room.ID)})
	if response.Code != http.StatusBadRequest {
		t.Fatalf("room role create status=%d body=%s, want 400", response.Code, response.Body.String())
	}
	roomAfter, err := st.RoomByID(room.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(roomAfter.Roles) != 1 {
		t.Fatalf("rejected room role color created %d roles, want only the default role", len(roomAfter.Roles))
	}
	response = call(app.roomRoles, http.MethodPatch, "/api/rooms/1/roles/1", `{"color":`+badColor+`}`, map[string]string{"id": itoa(room.ID), "roleId": itoa(roomAfter.Roles[0].ID)})
	if response.Code != http.StatusBadRequest {
		t.Fatalf("room role update status=%d body=%s, want 400", response.Code, response.Body.String())
	}
	if _, err := st.CreateHubRole(hub.ID, "Legacy unsafe role", "url(https://attacker.example/pixel)", 0); err != nil {
		t.Fatal(err)
	}
	if err := st.SetHubIconColor(hub.ID, "url(https://attacker.example/pixel)"); err != nil {
		t.Fatal(err)
	}
	hubAfter, err = st.HubByID(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	publicHub := app.hubJSON(hubAfter)
	if publicHub["iconColor"] != "#0090ff" {
		t.Fatalf("unsafe legacy hub color leaked to clients: %#v", publicHub["iconColor"])
	}
	roles, ok := publicHub["roles"].([]map[string]any)
	if !ok {
		t.Fatalf("hub roles have unexpected type %T", publicHub["roles"])
	}
	for _, role := range roles {
		if role["name"] == "Legacy unsafe role" && role["color"] != "#8a93a6" {
			t.Fatalf("unsafe legacy role color leaked to clients: %#v", role)
		}
	}
	if _, err := st.CreateRoomRole(room.ID, "Legacy unsafe room role", "url(https://attacker.example/pixel)", 0); err != nil {
		t.Fatal(err)
	}
	roomAfter, err = st.RoomByID(room.ID)
	if err != nil {
		t.Fatal(err)
	}
	publicRoom := app.roomJSON(roomAfter)
	roomRoles, ok := publicRoom["roles"].([]map[string]any)
	if !ok {
		t.Fatalf("room roles have unexpected type %T", publicRoom["roles"])
	}
	for _, role := range roomRoles {
		if role["name"] == "Legacy unsafe room role" && role["color"] != "#8a93a6" {
			t.Fatalf("unsafe legacy room role color leaked to clients: %#v", role)
		}
	}
}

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

func TestRoomHistoryRejectsMalformedCursors(t *testing.T) {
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
	for _, cursor := range []string{"before=not-a-number", "before=0", "before=-1", "after=-1", "after=bad", "after=18446744073709551616", "before=9223372036854775808", "after=0&before=2", "after=2&includeThreads=1"} {
		request := httptest.NewRequest(http.MethodGet, "/api/rooms/"+itoa(rooms[0].ID)+"/messages?"+cursor, nil)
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
