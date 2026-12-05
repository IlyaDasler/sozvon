package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestMarkRoomReadRequiresMembershipAndMessageCursor(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("read-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	outsider, err := st.CreateUser("read-outsider", "", "Outsider", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Read state", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	rooms, err := st.RoomsOf(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	var room *store.RoomRow
	for _, candidate := range rooms {
		if candidate.HubID != nil && *candidate.HubID == hub.ID && candidate.Kind == "text" {
			room = candidate
			break
		}
	}
	if room == nil {
		t.Fatal("text room not created")
	}
	message, err := st.CreateRoomMessage(room.ID, owner.ID, "cursor", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st}
	call := func(user *store.User, lastID int64) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/api/rooms/read", strings.NewReader(fmt.Sprintf(`{"lastId":%d}`, lastID)))
		route := chi.NewRouteContext()
		route.URLParams.Add("id", fmt.Sprint(room.ID))
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
		ctx = context.WithValue(ctx, userKey, user)
		response := httptest.NewRecorder()
		app.markRoomRead(response, request.WithContext(ctx))
		return response
	}

	if response := call(outsider, message.ID); response.Code != http.StatusNotFound {
		t.Fatalf("non-member mark-read status = %d, want 404: %s", response.Code, response.Body.String())
	}
	if response := call(owner, message.ID+100000); response.Code != http.StatusBadRequest {
		t.Fatalf("fabricated future cursor status = %d, want 400: %s", response.Code, response.Body.String())
	}
	if response := call(owner, message.ID); response.Code != http.StatusOK {
		t.Fatalf("member valid cursor status = %d, want 200: %s", response.Code, response.Body.String())
	}
}

func TestCreateRoomInHubRequiresManager(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("room-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	member, err := st.CreateUser("room-member", "", "Member", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Room permissions", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, member.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddMemberToHubRooms(hub.ID, member.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, hub: realtime.NewHub(), voice: newVoiceManager()}
	call := func() *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/api/rooms", strings.NewReader(fmt.Sprintf(`{"hubId":%d,"name":"Новая","kind":"text"}`, hub.ID)))
		request = request.WithContext(context.WithValue(request.Context(), userKey, member))
		response := httptest.NewRecorder()
		app.createRoom(response, request)
		return response
	}
	if response := call(); response.Code != http.StatusForbidden {
		t.Fatalf("ordinary member create room status = %d, want 403: %s", response.Code, response.Body.String())
	}
	if err := st.SetHubManager(hub.ID, member.ID, true); err != nil {
		t.Fatal(err)
	}
	if response := call(); response.Code != http.StatusOK {
		t.Fatalf("manager create room status = %d, want 200: %s", response.Code, response.Body.String())
	}
}
