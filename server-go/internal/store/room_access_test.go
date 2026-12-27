package store

import "testing"

func TestForumRoleAccess(t *testing.T) {
	s := newStore(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	owner, err := s.CreateUser("forumowner", "hash", "Владелец", "#0090ff")
	check(err)
	guest, err := s.CreateUser("forumguest", "hash", "Гость", "#0090ff")
	check(err)
	hub, err := s.CreateHub(owner.ID, "Канал", "#0090ff")
	check(err)
	check(s.AddHubMember(hub.ID, guest.ID))
	role, err := s.CreateHubRole(hub.ID, "Авторы", "#0090ff", 31)
	check(err)
	room, err := s.CreateChannelRoom(hub.ID, owner.ID, "Темы", "forum", true, nil, nil, []int64{role})
	check(err)
	if room.Kind != "forum" {
		t.Fatal(room.Kind)
	}
	access := func(r *RoomRow, want bool) {
		t.Helper()
		ok, err := s.IsRoomMember(r.ID, guest.ID)
		check(err)
		if ok != want {
			t.Fatalf("room %d access %v", r.ID, ok)
		}
	}
	access(room, false)
	check(s.AssignHubRole(hub.ID, guest.ID, role))
	access(room, true)
	voice, err := s.CreateChannelRoom(hub.ID, owner.ID, "Эфир", "voice", true, nil, nil, []int64{role})
	check(err)
	access(voice, true)
	check(s.AddRoomMember(voice.ID, guest.ID))
	check(s.AssignHubRole(hub.ID, guest.ID, 0))
	access(room, false)
	access(voice, true)
	other, err := s.CreateHub(owner.ID, "Другой", "#0090ff")
	check(err)
	if _, err = s.CreateChannelRoom(other.ID, owner.ID, "Недоступно", "forum", true, nil, nil, []int64{role}); err != ErrNotFound {
		t.Fatal(err)
	}
	check(s.AssignHubRole(hub.ID, guest.ID, role))
	grants, err := s.RoleGrants(hub.ID, 0, role)
	check(err)
	if len(grants) != 1 || grants[0][0] != room.ID {
		t.Fatal(grants)
	}
	check(s.DeleteHubRole(hub.ID, role))
	access(room, false)
	access(voice, true)
}
