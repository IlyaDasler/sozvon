package store

import (
	"errors"
	"testing"
)

func TestHubPacksRequireAssignedAdminAndChannelMembership(t *testing.T) {
	s := newStore(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	owner, err := s.CreateUser("packowner", "hash", "Владелец", "#123456")
	must(err)
	member, err := s.CreateUser("packmember", "hash", "Участник", "#123456")
	must(err)
	hub, err := s.CreateHub(owner.ID, "Первый", "#123456")
	must(err)
	other, err := s.CreateHub(owner.ID, "Второй", "#123456")
	must(err)
	room, err := s.CreateRoom(hub.ID, owner.ID, "Общий", "text", false)
	must(err)
	foreign, err := s.CreateRoom(other.ID, owner.ID, "Другой", "text", false)
	must(err)
	meta := HubPack{Name: "Набор", Kind: "emoji", Count: 1}
	must(s.PublishPack(hub.ID, owner.ID, meta, []byte("test")))
	if _, err = s.ReadPack(hub.ID, member.ID, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("outsider: %v", err)
	}
	must(s.AddHubMember(hub.ID, member.ID))
	must(s.AddHubMember(other.ID, member.ID))
	must(s.SetHubManager(hub.ID, member.ID, true))
	check := func(want bool) {
		t.Helper()
		ok, err := s.CanManagePacks(hub.ID, member.ID)
		must(err)
		if ok != want {
			t.Fatalf("manage=%v, want %v", ok, want)
		}
	}
	check(false)
	role, err := s.CreateHubRole(hub.ID, "Админ", "#123456", HubAdmin)
	must(err)
	must(s.AssignHubRole(hub.ID, member.ID, role))
	check(false)
	perms := int64(packAdmin)
	must(s.UpdateHubRole(hub.ID, role, nil, nil, &perms))
	check(true)
	meta.Name = "Ещё"
	must(s.PublishPack(hub.ID, member.ID, meta, []byte("test2")))
	perms = HubAdmin
	must(s.UpdateHubRole(hub.ID, role, nil, nil, &perms))
	check(false)
	if !errors.Is(s.RemovePack(hub.ID, member.ID, 1), ErrNotFound) {
		t.Fatal("removed after revocation")
	}
	meta.Name = "Закрыт"
	if !errors.Is(s.PublishPack(hub.ID, member.ID, meta, nil), ErrNotFound) {
		t.Fatal("published after revocation")
	}
	if _, err = s.ReadPack(hub.ID, member.ID, 1); err != nil {
		t.Fatal(err)
	}
	if !s.ValidHubReaction(room.ID, member.ID, "p:1:0") || s.ValidHubReaction(foreign.ID, member.ID, "p:1:0") {
		t.Fatal("wrong channel scope")
	}
	for _, token := range []string{"p:1:1", "p:1:-1", "p:01:0", "p:1:00", "p:0:0", "e:1:0"} {
		if s.ValidHubReaction(room.ID, member.ID, token) {
			t.Fatalf("accepted %q", token)
		}
	}
	must(s.RemovePack(hub.ID, owner.ID, 1))
	if s.ValidHubReaction(room.ID, member.ID, "p:1:0") {
		t.Fatal("removed reaction is still available")
	}
}
