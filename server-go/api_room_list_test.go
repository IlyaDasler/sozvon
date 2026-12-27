package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func roomListFixture(t testing.TB) (*server, *store.User, *store.HubRow) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("owner", "test-hash", "Owner", "#993399")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Company", "#993399")
	if err != nil {
		t.Fatal(err)
	}
	return &server{store: st, hub: realtime.NewHub(), voice: newVoiceManager()}, owner, hub
}

func roomListRequest(user *store.User) *http.Request {
	req := httptest.NewRequest(http.MethodGet, "/api/rooms", nil)
	return req.WithContext(context.WithValue(req.Context(), userKey, user))
}

func TestRoomListSeparatesChannelsAndRefreshesPolicy(t *testing.T) {
	app, owner, first := roomListFixture(t)
	st := app.store
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	second, err := st.CreateHub(owner.ID, "Second", "#993399")
	must(err)
	member, err := st.CreateUser("visitor", "test-hash", "Visitor", "#336699")
	must(err)
	guest, err := st.CreateUser("guest", "test-hash", "Guest", "#339988")
	must(err)
	must(st.InviteToHub(first.ID, owner.ID, []int64{guest.ID}))
	invites, err := st.HubInvitesOf(guest.ID)
	must(err)
	if len(invites) != 1 || invites[0].From.ID != owner.ID || invites[0].From.PasswordHash != "" || invites[0].MemberCount != 1 {
		t.Fatal("wrong invitation or private data in invite")
	}
	must(st.BanFromHub(first.ID, guest.ID, owner.ID))
	must(st.AddHubMemberWithRooms(first.ID, member.ID, 0))
	must(st.AddHubMemberWithRooms(second.ID, member.ID, 0))
	role, err := st.CreateHubRole(first.ID, "Editors", "#887755", 11)
	must(err)
	must(st.AssignHubRole(first.ID, member.ID, role))
	must(st.SetHubNickname(first.ID, member.ID, "Editor"))
	private, err := st.CreateRoom(first.ID, owner.ID, "Private", "text", true)
	must(err)
	must(st.AddContactPair(owner.ID, member.ID))
	must(st.UpdateUserStatus(member.ID, "invisible"))
	app.hub.Add(&realtime.Conn{UserID: member.ID})
	game := "Chess"
	must(st.SetGame(member.ID, &game))
	must(st.SetPrivacy(member.ID, true, true, false, true, "friends"))
	contacts, err := st.ContactsOf(owner.ID)
	must(err)
	if len(contacts) != 1 || contacts[0].User.PasswordHash != "" || contacts[0].User.Game != "" {
		t.Fatal("unexpected private contact data")
	}
	type listedRoom struct {
		ID, HubID int64
		Members   []struct {
			ID             int64
			Online         bool
			Status         string
			Game, Nickname *string
			RoleID         *int64
		}
		Roles []struct{ ID, Perms int64 }
		Bans  []struct{ ID int64 }
	}
	read := func() []listedRoom {
		t.Helper()
		w := httptest.NewRecorder()
		app.rooms(w, roomListRequest(member))
		if w.Code != 200 {
			t.Fatalf("rooms: %d", w.Code)
		}
		var rooms []listedRoom
		must(json.Unmarshal(w.Body.Bytes(), &rooms))
		return rooms
	}
	check := func(perms int64, hidden bool) {
		t.Helper()
		counts := map[int64]int{}
		for _, room := range read() {
			counts[room.HubID]++
			if room.ID == private.ID || len(room.Members) != 2 {
				t.Fatal("unexpected private room or membership")
			}
			primary := room.HubID == first.ID
			if len(room.Bans) != 0 {
				if !primary || !hidden || len(room.Bans) != 1 || room.Bans[0].ID != guest.ID {
					t.Fatal("wrong channel bans")
				}
			} else if primary && hidden {
				t.Fatal("missing ban")
			}
			matched := false
			for _, r := range room.Roles {
				if r.ID == role {
					matched = true
					if r.Perms != perms {
						t.Fatal("stale role")
					}
				}
			}
			if matched != primary {
				t.Fatal("wrong channel roles")
			}
			found := false
			for _, m := range room.Members {
				if m.ID != member.ID {
					continue
				}
				found = true
				if primary && (m.Nickname == nil || *m.Nickname != "Editor" || m.RoleID == nil || *m.RoleID != role) {
					t.Fatal("missing role or nickname")
				}
				if !primary && (m.Nickname != nil || m.RoleID != nil) {
					t.Fatal("nickname or role crossed channels")
				}
				if hidden && (m.Status != "offline" || m.Online || m.Game != nil) {
					t.Fatal("invisible presence or hidden game exposed")
				}
				if !hidden && (m.Status != "dnd" || !m.Online || m.Game == nil || *m.Game != game) {
					t.Fatal("status or game not refreshed")
				}
			}
			if !found {
				t.Fatal("missing member")
			}
		}
		if len(counts) != 2 || counts[first.ID] != 2 || counts[second.ID] != 2 {
			t.Fatalf("unexpected room counts: %v", counts)
		}
	}
	check(11, true)
	must(st.UnbanFromHub(first.ID, guest.ID))
	perms := int64(7)
	must(st.UpdateHubRole(first.ID, role, nil, nil, &perms))
	must(st.SetPrivacy(member.ID, true, true, true, true, "friends"))
	must(st.UpdateUserStatus(member.ID, "dnd"))
	check(perms, false)
	must(st.SetChannelBlocked("hub", first.ID, true))
	rooms := read()
	if len(rooms) != 2 || rooms[0].HubID != second.ID || rooms[1].HubID != second.ID {
		t.Fatal("blocked channel still visible")
	}
}

func BenchmarkRoomList(b *testing.B) {
	app, owner, hub := roomListFixture(b)
	for i := 1; i < 50; i++ {
		name := fmt.Sprintf("member%d", i)
		user, err := app.store.CreateUser(name, "test-hash", name, "#336699")
		if err != nil {
			b.Fatal(err)
		}
		if err := app.store.AddHubMemberWithRooms(hub.ID, user.ID, 0); err != nil {
			b.Fatal(err)
		}
		app.hub.Add(&realtime.Conn{UserID: user.ID})
	}
	// A new channel includes two rooms already.
	for i := 2; i < 120; i++ {
		if _, err := app.store.CreateRoom(hub.ID, owner.ID, fmt.Sprintf("room%d", i), "text", false); err != nil {
			b.Fatal(err)
		}
	}
	req := roomListRequest(owner)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w := httptest.NewRecorder()
		app.rooms(w, req)
		if w.Code != http.StatusOK {
			b.Fatalf("room listing: %d", w.Code)
		}
		b.StopTimer()
		var rooms []struct{ Members []json.RawMessage }
		if err := json.Unmarshal(w.Body.Bytes(), &rooms); err != nil {
			b.Fatal(err)
		}
		if len(rooms) != 120 {
			b.Fatalf("got %d rooms", len(rooms))
		}
		for _, room := range rooms {
			if len(room.Members) != 50 {
				b.Fatalf("got %d members", len(room.Members))
			}
		}
		b.StartTimer()
	}
}
