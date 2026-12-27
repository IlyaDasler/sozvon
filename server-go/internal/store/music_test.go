package store

import "testing"

func TestChannelMusicPermissions(t *testing.T) {
	s := newStore(t)
	owner, _ := s.CreateUser("djowner", "hash", "Владелец", "#123456")
	member, _ := s.CreateUser("djguest", "hash", "Гость", "#123456")
	outsider, _ := s.CreateUser("djother", "hash", "Другой", "#123456")
	h, _ := s.CreateHub(owner.ID, "Канал", "#123456")
	other, _ := s.CreateHub(owner.ID, "Второй", "#123456")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.AddHubMember(h.ID, member.ID))
	if s.MusicAllowed(h.ID, owner.ID, 0) {
		t.Fatal("disabled")
	}
	for _, hub := range []int64{h.ID, other.ID} {
		must(s.SetAssistant(hub, owner.ID, true, AssistantRole{Music: true}))
	}
	if s.MusicAllowed(h.ID, outsider.ID, 0) || !s.MusicAllowed(h.ID, member.ID, 0) {
		t.Fatal("membership")
	}
	if s.SetMusicPermissions(h.ID, member.ID, member.ID, MusicRights) == nil || s.SetMusicPermissions(h.ID, owner.ID, member.ID, HubAdmin) == nil || s.CreatePlaylist(h.ID, member.ID, "one") == nil {
		t.Fatal("role escalation")
	}
	must(s.SetMusicPermissions(h.ID, owner.ID, member.ID, CreatePlaylists))
	must(s.CreatePlaylist(h.ID, member.ID, "one"))
	lists, err := s.MusicLists(h.ID, owner.ID)
	must(err)
	if len(lists) != 1 || lists[0].Mine {
		t.Fatal("visibility")
	}
	list := lists[0].ID
	upload := func(hub int64, user int64) error {
		return s.UploadTrack(hub, user, list, "test.wav", "audio/wav", []byte("fixture"))
	}
	if upload(h.ID, member.ID) == nil || upload(other.ID, owner.ID) == nil {
		t.Fatal("wrong uploader or channel")
	}
	must(s.SetMusicPermissions(h.ID, owner.ID, member.ID, UploadTracks))
	must(upload(h.ID, member.ID))
	if s.CreatePlaylist(h.ID, member.ID, "two") == nil {
		t.Fatal("upload cannot create")
	}
	lists, err = s.MusicLists(h.ID, member.ID)
	must(err)
	track := lists[0].Tracks[0].ID
	if _, _, err = s.ReadMusic(other.ID, owner.ID, list, track); err == nil {
		t.Fatal("cross channel")
	}
	if _, _, err = s.ReadMusic(h.ID, outsider.ID, list, track); err == nil {
		t.Fatal("outsider")
	}
	must(s.DeleteMusic(h.ID, owner.ID, list, track))
	must(s.DeleteMusic(h.ID, member.ID, list, 0))
}
