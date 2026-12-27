package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func TestRoomEventWriterCannotReplaceAnotherUsersEvent(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("event-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	writer, err := st.CreateUser("event-writer", "", "Writer", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Event access", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, writer.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddMemberToHubRooms(hub.ID, writer.ID); err != nil {
		t.Fatal(err)
	}
	roleID, err := st.CreateHubRole(hub.ID, "Writer", "#12a594", 8)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AssignHubRole(hub.ID, writer.ID, roleID); err != nil {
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
	startsAt := time.Now().Add(time.Hour).UnixMilli()
	existing, err := st.CreateEvent(room.ID, hub.ID, "Weekly game", startsAt, owner.ID, "weekly", 5)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st}
	request := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/rooms/%d/events", room.ID), strings.NewReader(fmt.Sprintf(
		`{"title":"Weekly game","startsAt":%d,"repeat":"none"}`, startsAt+60_000)))
	route := chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(room.ID))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, writer)
	response := httptest.NewRecorder()
	app.roomEventCreate(response, request.WithContext(ctx))
	if response.Code != http.StatusForbidden {
		t.Fatalf("writer replacement status = %d, want 403: %s", response.Code, response.Body.String())
	}
	events, err := st.EventsOfRoom(room.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].ID != existing.ID || events[0].CreatedBy != owner.ID {
		t.Fatalf("unauthorized request changed existing event: %+v", events)
	}
}
