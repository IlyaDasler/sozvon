package main

import (
	"fmt"
	"net/http"
	"testing"

	"sozvon/server/internal/store"
)

func TestAdminChannelBlockPreservesMembershipAndHistory(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	owner, err := c.store.UserByUsername("target")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := c.store.CreateHub(owner.ID, "Test channel", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	rooms, err := c.store.RoomsOfHub(hub.ID)
	if err != nil || len(rooms) == 0 {
		t.Fatalf("seeded rooms: %v", err)
	}
	room := rooms[0]
	message, err := c.store.CreateRoomMessage(room.ID, owner.ID, "Preserved message", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	mutate := func(kind string, id int64, blocked bool, csrf bool, want int) {
		t.Helper()
		res, body := c.do(http.MethodPut, fmt.Sprintf("/api/admin/channels/%s/%d/block", kind, id),
			map[string]any{"blocked": blocked, "reason": "Test moderation decision"}, csrf)
		if res.StatusCode != want {
			t.Fatalf("%s blocked=%t: %d %v", kind, blocked, res.StatusCode, body)
		}
	}
	mutate("hub", hub.ID, true, false, http.StatusForbidden)
	mutate("room", room.ID, true, true, http.StatusOK)
	mutate("hub", hub.ID, true, true, http.StatusOK)
	if list, err := c.store.HubsOf(owner.ID); err != nil || len(list) != 0 {
		t.Fatalf("blocked hub listed: %v %v", list, err)
	}
	if list, err := c.store.RoomsOf(owner.ID); err != nil || len(list) != 0 {
		t.Fatalf("blocked rooms listed: %v %v", list, err)
	}
	if member, err := c.store.IsRoomMember(room.ID, owner.ID); err != nil || member {
		t.Fatalf("room access remained open: %t %v", member, err)
	}
	adminRows, _, err := c.store.AdminChannels(fmt.Sprint(room.ID), "room", 10, 0)
	if err != nil || len(adminRows) != 1 || adminRows[0].BlockedAt == 0 || adminRows[0].HubBlockedAt == 0 {
		t.Fatalf("admin listing lost lock state: %+v %v", adminRows, err)
	}
	mutate("hub", hub.ID, false, true, http.StatusOK)
	if available, err := c.store.ChannelAvailable("room", room.ID); err != nil || available {
		t.Fatalf("hub unlock cleared a separate room lock: %t %v", available, err)
	}
	mutate("room", room.ID, false, true, http.StatusOK)
	if member, err := c.store.IsRoomMember(room.ID, owner.ID); err != nil || !member {
		t.Fatalf("membership lost after unlock: %t %v", member, err)
	}
	if saved, err := c.store.RoomMessageByID(message.ID); err != nil || saved.Text != "Preserved message" {
		t.Fatalf("message lost after unlock: %v", err)
	}

	reader, err := c.store.UserByUsername("moder")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.store.GrantAdminRole(reader.ID, "moderator", store.AdminPermChannelsView, c.owner.ID, 0); err != nil {
		t.Fatal(err)
	}
	c.login("moder")
	mutate("hub", hub.ID, true, true, http.StatusForbidden)
	if available, err := c.store.ChannelAvailable("hub", hub.ID); err != nil || !available {
		t.Fatalf("denied action changed access: %t %v", available, err)
	}
}
