package store

import (
	"errors"
	"testing"
)

func TestAssistantRoleIsolation(t *testing.T) {
	s := newStore(t)
	owner, err := s.CreateUser("owlowner", "hash", "Владелец", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	member, err := s.CreateUser("owlguest", "hash", "Гость", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	h, err := s.CreateHub(owner.ID, "Тест", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.AddHubMember(h.ID, member.ID); err != nil {
		t.Fatal(err)
	}
	if h.Sovon != nil || s.CanLeadAssistant(h.ID, member.ID, 0) {
		t.Fatal("enabled by default")
	}
	all := AssistantRole{Music: true, AssistantRules: AssistantRules{DJEveryone: true}}
	if err = s.SetAssistant(h.ID, owner.ID, true, all); err != nil {
		t.Fatal(err)
	}
	saved, err := s.Assistant(h.ID)
	if err != nil || saved == nil || !saved.DJEveryone || !s.CanHostMusic(h.ID, member.ID, saved.AssistantRules) || s.CanHostMusic(h.ID, member.ID+100, saved.AssistantRules) || s.CanLeadAssistant(h.ID, member.ID, 0) {
		t.Fatal("everyone must be limited to channel members and music")
	}
	all.DJRole = 1
	if all.Valid() {
		t.Fatal("contradictory settings")
	}
	if err = s.SetAssistant(h.ID, owner.ID, true, AssistantRole{Music: false}); err != nil {
		t.Fatal(err)
	}
	if err = s.SetAssistant(h.ID, member.ID, true, AssistantRole{Music: true}); !errors.Is(err, ErrNotFound) {
		t.Fatal("member changed role")
	}
	role, err := s.CreateHubRole(h.ID, "Ведущий", "#123456", HubAdmin)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.AssignHubRole(h.ID, member.ID, role); err != nil {
		t.Fatal(err)
	}
	if !s.CanLeadAssistant(h.ID, member.ID, 0) || !s.CanLeadAssistant(h.ID, owner.ID, 0) {
		t.Fatal("hosts missing")
	}
	if err = s.SetAssistant(h.ID, member.ID, false, AssistantRole{}); !errors.Is(err, ErrNotFound) {
		t.Fatal("admin removed assistant")
	}
	if err = s.SetAssistant(h.ID, owner.ID, true, AssistantRole{Music: true}); err != nil {
		t.Fatal(err)
	}
	loaded, err := s.HubByID(h.ID)
	if err != nil || loaded.Sovon == nil || !loaded.Sovon.Music || len(loaded.Members) != 2 {
		t.Fatal("role changed human membership", err)
	}
	if err = s.SetAssistant(h.ID, owner.ID, false, AssistantRole{Music: false}); err != nil {
		t.Fatal(err)
	}
	if role, err := s.Assistant(h.ID); err != nil || role != nil {
		t.Fatal(err)
	}
}
