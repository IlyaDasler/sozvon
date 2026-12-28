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
	must(s.SetHubManager(h.ID, member.ID, true))
	legacy, err := s.CreateHubRole(h.ID, "Помощник", "#123456", MusicRights)
	must(err)
	must(s.AssignHubRole(h.ID, member.ID, legacy))
	imported := []PlaylistLink{{Resource: "ya:album/823"}}
	if s.MusicAllowed(h.ID, member.ID, CreatePlaylists) || s.CreatePlaylist(h.ID, member.ID, "one") == nil ||
		s.CreatePlaylistWithLinks(h.ID, member.ID, "copy", imported) == nil {
		t.Fatal("management and legacy music flags may not grant creation or import")
	}
	admin, err := s.CreateHubRole(h.ID, "Админ", "#123456", HubAdmin)
	must(err)
	must(s.AssignHubRole(h.ID, member.ID, admin))
	must(s.SetMusicPermissions(h.ID, owner.ID, member.ID, 0))
	must(s.CreatePlaylistWithLinks(h.ID, member.ID, "copy", imported))
	copies, err := s.MusicLists(h.ID, member.ID)
	must(err)
	if len(copies) != 1 || len(copies[0].Links) != 1 || copies[0].Links[0] != imported[0] {
		t.Fatal("admin import without extra upload bit")
	}
	must(s.DeleteMusic(h.ID, member.ID, copies[0].ID, 0))
	must(s.CreatePlaylist(h.ID, member.ID, "one"))
	must(s.AssignHubRole(h.ID, member.ID, 0))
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
	links := []PlaylistLink{{Resource: "ya:album/823", Label: "Альбом"}, {Resource: "vk:music/playlist/-12_3"}}
	must(s.SavePlaylistLinks(h.ID, member.ID, list, 0, links))
	if s.SavePlaylistLinks(h.ID, owner.ID, list, 0, links) == nil || s.SavePlaylistLinks(other.ID, owner.ID, list, 1, links) == nil || s.SavePlaylistLinks(h.ID, outsider.ID, list, 1, links) == nil {
		t.Fatal("stale revision or cross-channel update")
	}
	lists, err = s.MusicLists(h.ID, owner.ID)
	must(err)
	if len(lists[0].Tracks) != 1 || len(lists[0].Links) != 2 || lists[0].Links[1] != links[1] || lists[0].Revision != 1 {
		t.Fatal("shared links and files")
	}
	contributor, _ := s.CreateUser("contributor", "hash", "Участник", "#123456")
	must(s.AddHubMember(h.ID, contributor.ID))
	must(s.SetMusicPermissions(h.ID, owner.ID, contributor.ID, UploadTracks))
	if s.SavePlaylistLinks(h.ID, contributor.ID, list, 1, links[:1]) == nil {
		t.Fatal("cannot delete other members' links")
	}
	must(s.SavePlaylistLinks(h.ID, contributor.ID, list, 1, append(links, PlaylistLink{Resource: "zv:artist/10"})))
	must(s.SetMusicPermissions(h.ID, owner.ID, member.ID, 0))
	if s.SavePlaylistLinks(h.ID, member.ID, list, 2, []PlaylistLink{{Resource: "ya:album/999"}}) == nil {
		t.Fatal("cannot replace without upload rights")
	}
	must(s.SavePlaylistLinks(h.ID, owner.ID, list, 2, []PlaylistLink{links[1], links[0]}))
	must(s.SetMusicPermissions(h.ID, owner.ID, member.ID, UploadTracks))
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
