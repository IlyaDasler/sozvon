package main

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"sozvon/server/internal/store"
)

// Restore only the snapshot and media, with the live database still open.
// All reads must resolve against a fresh data directory.
func TestRestoreRoomAndProfileMedia(t *testing.T) {
	source, backup, restored := t.TempDir(), t.TempDir(), t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	live, err := store.Open(source)
	must(err)
	defer live.Close()
	must(live.Migrate())
	owner, err := live.CreateUser("alice", "hash", "Alice", "#0090ff")
	must(err)
	friend, err := live.CreateUser("bob", "hash", "Bob", "#0090ff")
	must(err)
	must(live.AddContactPair(owner.ID, friend.ID))
	hub, err := live.CreateHub(owner.ID, "Backup", "#0090ff")
	must(err)
	room, err := live.CreateRoom(hub.ID, owner.ID, "Room", "text", false)
	must(err)
	root, err := live.CreateRoomMessage(room.ID, owner.ID, "root", false, nil, nil)
	must(err)
	upload := strings.Repeat("0", 32)
	_, err = live.CreateUpload(upload, owner.ID, "reply", "application/octet-stream", 4, "file")
	must(err)
	refs := `[{"id":"` + upload + `"}]`
	reply, err := live.CreateRoomMessageWithData(room.ID, owner.ID, "answer", false, &root.ID, nil, refs, "", "")
	must(err)
	avatar, icon, cover := strings.Repeat("a", 32), strings.Repeat("b", 32), strings.Repeat("c", 32)
	background, emoji := strings.Repeat("d", 32), strings.Repeat("e", 32)
	legacy, wallpaper, banner := strings.Repeat("f", 32)+".gif", strings.Repeat("1", 32)+".png", strings.Repeat("2", 32)
	must(live.SetUserAvatar(owner.ID, avatar))
	must(live.SetUserBanner(owner.ID, legacy))
	must(live.SetUserBanner(friend.ID, banner))
	must(live.SetChatWallpaper(owner.ID, friend.ID, &wallpaper))
	must(live.SetHubIcon(hub.ID, icon))
	must(live.SetHubCover(hub.ID, cover))
	must(live.SetRoomBackground(room.ID, background))
	must(live.AddHubEmoji(hub.ID, "owl", emoji, owner.ID))
	pack := store.HubPack{Kind: "sticker", Name: "Owl", Count: 1, Labels: []string{"🦉"}}
	payload := `[{"type":"image/gif","data":"R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="}]`
	must(live.PublishPack(hub.ID, owner.ID, pack, []byte(payload)))
	files := map[string]string{
		"files/" + upload:                 "data",
		"avatars/" + avatar + ".webp":     "avatar",
		"avatars/" + icon + ".webp":       "icon",
		"avatars/" + cover + ".webp":      "cover",
		"avatars/" + background + ".webp": "room",
		"avatars/" + emoji + ".webp":      "owl",
		"avatars/" + banner + ".webp":     "current banner",
		"banners/" + legacy:               "legacy banner",
		"wallpapers/" + wallpaper:         "wallpaper",
	}
	for path, body := range files {
		name := filepath.Join(source, path)
		must(os.MkdirAll(filepath.Dir(name), 0700))
		must(os.WriteFile(name, []byte(body), 0600))
	}
	db, _, err := runBackup(source, backup, 14)
	must(err)
	// An edit after the snapshot must not affect the recovered profile.
	must(live.SetUserBanner(owner.ID, ""))
	// A damaged live image must not overwrite the retained bytes.
	must(os.WriteFile(filepath.Join(source, "avatars", cover+".webp"), []byte("cut"), 0600))
	if next, _, err := runBackup(source, backup, 14); err == nil || next != "" {
		t.Fatal("snapshot with truncated cover was accepted")
	}
	snapshot, err := os.ReadFile(db)
	must(err)
	must(os.WriteFile(filepath.Join(restored, "sozvon.db"), snapshot, 0600))
	for _, folder := range []string{"files", "avatars", "banners", "wallpapers"} {
		if err := os.CopyFS(filepath.Join(restored, folder), os.DirFS(filepath.Join(backup, folder))); err != nil {
			t.Fatalf("restore folder %s: %v", folder, err)
		}
	}
	for path, want := range files {
		got, err := os.ReadFile(filepath.Join(restored, path))
		if err != nil || string(got) != want {
			t.Fatalf("restore %s: bytes differ, err=%v", path, err)
		}
	}
	recovered, err := store.Open(restored)
	must(err)
	defer recovered.Close()
	must(recovered.Migrate())
	profile, err := recovered.UserByID(owner.ID)
	must(err)
	peer, err := recovered.UserByID(friend.ID)
	must(err)
	wall, err := recovered.ChatWallpaperOf(friend.ID, owner.ID)
	must(err)
	if profile.Avatar != avatar || profile.Banner != legacy || peer.Banner != banner || wall != wallpaper {
		t.Fatal("profile media references changed")
	}
	channel, err := recovered.HubByID(hub.ID)
	must(err)
	if channel.Icon != icon || channel.Cover != cover || len(channel.Emojis) != 1 || channel.Emojis[0].File != emoji || len(channel.Packs) != 1 {
		t.Fatal("channel media missing")
	}
	p := channel.Packs[0]
	if p.Kind != pack.Kind || p.Name != pack.Name || p.Count != 1 || !slices.Equal(p.Labels, pack.Labels) {
		t.Fatal("sticker metadata changed")
	}
	data, err := recovered.ReadPack(hub.ID, owner.ID, p.ID)
	must(err)
	if string(data) != payload {
		t.Fatal("sticker data changed")
	}
	if _, err := recovered.ReadPack(hub.ID, friend.ID, p.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("non-member read after restore: %v", err)
	}
	restoredRoom, err := recovered.RoomByID(room.ID)
	must(err)
	msg, err := recovered.RoomMessageByID(reply.ID)
	must(err)
	original, err := recovered.RoomMessageByID(root.ID)
	must(err)
	if restoredRoom.Background != background || original.Text != "root" || msg.Text != "answer" || msg.ThreadRoot == nil || *msg.ThreadRoot != original.ID || msg.RoomID != room.ID || msg.Attachments != refs {
		t.Fatal("room, thread or attachment changed")
	}
}
