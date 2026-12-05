package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func TestRoomTimeoutCannotAddNonMemberToPrivateRoom(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("timeout-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	outsider, err := st.CreateUser("timeout-outsider", "", "Outsider", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Timeout permissions", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Private", "text", true, false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}
	request := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/rooms/%d/timeouts", room.ID), strings.NewReader(fmt.Sprintf(
		`{"userId":%d,"seconds":60}`, outsider.ID)))
	route := chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(room.ID))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, owner)
	response := httptest.NewRecorder()
	app.roomTimeouts(response, request.WithContext(ctx))
	if response.Code != http.StatusNotFound {
		t.Fatalf("timeout non-member status = %d, want 404: %s", response.Code, response.Body.String())
	}
	member, err := st.IsRoomMember(room.ID, outsider.ID)
	if err != nil {
		t.Fatal(err)
	}
	if member {
		t.Fatal("timeout request added a non-member to the private room")
	}
}
