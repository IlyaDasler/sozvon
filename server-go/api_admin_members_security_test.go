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

func TestBannedHubUserCannotBeReaddedThroughAdminEndpoints(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("ban-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("ban-target", "", "Target", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Ban enforcement", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Private", "text", true, false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.BanFromHub(hub.ID, target.ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}

	tests := []struct {
		name string
		path string
		body string
		run  func(http.ResponseWriter, *http.Request)
	}{
		{
			name: "hub member endpoint",
			path: fmt.Sprintf("/api/hubs/%d/members", hub.ID),
			body: fmt.Sprintf(`{"userId":%d}`, target.ID),
			run:  app.hubAddMembers,
		},
		{
			name: "room member endpoint",
			path: fmt.Sprintf("/api/rooms/%d/members", room.ID),
			body: fmt.Sprintf(`{"userId":%d}`, target.ID),
			run:  app.addRoomMember,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
			route := chi.NewRouteContext()
			if tc.name == "hub member endpoint" {
				route.URLParams.Add("id", fmt.Sprint(hub.ID))
			} else {
				route.URLParams.Add("id", fmt.Sprint(room.ID))
			}
			ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
			ctx = context.WithValue(ctx, userKey, owner)
			response := httptest.NewRecorder()
			tc.run(response, request.WithContext(ctx))
			if response.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403: %s", response.Code, response.Body.String())
			}
			member, err := st.IsHubMember(hub.ID, target.ID)
			if err != nil {
				t.Fatal(err)
			}
			if member {
				t.Fatal("banned target was restored as a hub member")
			}
			roomMember, err := st.IsRoomMember(room.ID, target.ID)
			if err != nil {
				t.Fatal(err)
			}
			if roomMember {
				t.Fatal("banned target was restored as a room member")
			}
		})
	}
}

func TestRoomOwnerCannotManageHubWideRolesOrBans(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	hubOwner, err := st.CreateUser("authz-hub-owner", "", "Hub owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	roomOwner, err := st.CreateUser("authz-room-owner", "", "Room owner", "#00aa88")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("authz-target", "", "Target", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(hubOwner.ID, "Scoped permissions", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, roomOwner.ID); err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(hub.ID, roomOwner.ID, "Room owner room", "text", true, false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}
	tests := []struct {
		name   string
		action string
		body   string
	}{
		{name: "hub role creation", action: "roles", body: `{"name":"Injected","color":"#fff","perms":511}`},
		{name: "hub-wide ban", action: "bans", body: fmt.Sprintf(`{"userId":%d}`, target.ID)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/rooms/%d", room.ID), strings.NewReader(tc.body))
			route := chi.NewRouteContext()
			route.URLParams.Add("id", fmt.Sprint(room.ID))
			ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
			ctx = context.WithValue(ctx, userKey, roomOwner)
			response := httptest.NewRecorder()
			app.roomAdminAction(response, request.WithContext(ctx), tc.action)
			if response.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403: %s", response.Code, response.Body.String())
			}
		})
	}
	if banned, err := st.IsHubBanned(hub.ID, target.ID); err != nil {
		t.Fatal(err)
	} else if banned {
		t.Fatal("room owner created a hub-wide ban without hub-manager authority")
	}
	hubAfter, err := st.HubByID(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, role := range hubAfter.Roles {
		if role.Name == "Injected" {
			t.Fatal("room owner created a hub-wide role without hub-manager authority")
		}
	}
}

func TestRoleAssignmentRejectsRoleFromAnotherHubBeforeMutation(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("role-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("role-target", "", "Target", "#00aa88")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Role target", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "Roles", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, target.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddMemberToHubRooms(hub.ID, target.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}
	request := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/rooms/%d/members/%d/role", room.ID, target.ID), strings.NewReader(`{"roleId":999999}`))
	route := chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(room.ID))
	route.URLParams.Add("userId", fmt.Sprint(target.ID))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, owner)
	response := httptest.NewRecorder()
	app.roomRole(response, request.WithContext(ctx))
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404: %s", response.Code, response.Body.String())
	}
	hubAfter, err := st.HubByID(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, member := range hubAfter.Members {
		if member.User.ID == target.ID && member.RoleID != nil {
			t.Fatalf("invalid role was persisted on member: %d", *member.RoleID)
		}
	}
}

func TestHubOwnerCannotBeRemovedFromMembership(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("protected-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Owner integrity", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}
	request := httptest.NewRequest(http.MethodDelete, fmt.Sprintf("/api/hubs/%d/members/%d", hub.ID, owner.ID), nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(hub.ID))
	route.URLParams.Add("userId", fmt.Sprint(owner.ID))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, owner)
	response := httptest.NewRecorder()
	app.hubMember(response, request.WithContext(ctx))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", response.Code, response.Body.String())
	}
	member, err := st.IsHubMember(hub.ID, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !member {
		t.Fatal("hub owner membership was removed")
	}
	manager, err := st.CreateUser("protected-owner-manager", "", "Manager", "#00aa88")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, manager.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.SetHubManager(hub.ID, manager.ID, true); err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(hub.ID, manager.ID, "Manager room", "text", false, true, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	request = httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/rooms/%d/bans", room.ID), strings.NewReader(fmt.Sprintf(`{"userId":%d}`, owner.ID)))
	route = chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(room.ID))
	ctx = context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, manager)
	response = httptest.NewRecorder()
	app.roomAdminAction(response, request.WithContext(ctx), "bans")
	if response.Code != http.StatusBadRequest {
		t.Fatalf("room ban owner status = %d, want 400: %s", response.Code, response.Body.String())
	}
	banned, err := st.IsHubBanned(hub.ID, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if banned {
		t.Fatal("hub owner was banned through room moderation")
	}
}

func TestHubMemberRoleRejectsRoleFromAnotherHub(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("cross-role-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("cross-role-target", "", "Target", "#00aa88")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Role destination", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	foreignHub, err := st.CreateHub(target.ID, "Role source", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	foreignRole, err := st.CreateHubRole(foreignHub.ID, "Foreign", "#e5484d", 511)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, target.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}
	request := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/hubs/%d/members/%d/role", hub.ID, target.ID), strings.NewReader(fmt.Sprintf(`{"roleId":%d}`, foreignRole)))
	route := chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(hub.ID))
	route.URLParams.Add("userId", fmt.Sprint(target.ID))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, owner)
	response := httptest.NewRecorder()
	app.hubMemberRole(response, request.WithContext(ctx))
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404: %s", response.Code, response.Body.String())
	}
	hubAfter, err := st.HubByID(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, member := range hubAfter.Members {
		if member.User.ID == target.ID && member.RoleID != nil {
			t.Fatalf("foreign role ID persisted: %d", *member.RoleID)
		}
	}
}

func TestAcceptHubInviteReturnsForbiddenForBannedAccount(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("invite-api-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("invite-api-target", "", "Target", "#00aa88")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Invite API ban", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.BanFromHub(hub.ID, target.ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, voice: newVoiceManager()}
	request := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/hubs/%d/invites/accept", hub.ID), nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", fmt.Sprint(hub.ID))
	ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
	ctx = context.WithValue(ctx, userKey, target)
	response := httptest.NewRecorder()
	app.acceptHubInvite(response, request.WithContext(ctx))
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 for the invite revoked by the ban: %s", response.Code, response.Body.String())
	}
	if !strings.Contains(response.Body.String(), "Приглашение не найдено") {
		t.Fatalf("response does not explain that the invite was revoked: %s", response.Body.String())
	}
}
