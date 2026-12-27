package store

import "testing"

func TestBanRevokesPendingHubInviteAndBlocksStaleInvite(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("invite-ban-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("invite-ban-target", "", "Target", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Invite ban", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "Public", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.InviteToHub(hub.ID, owner.ID, []int64{target.ID}); err != nil {
		t.Fatal(err)
	}
	if err := st.BanFromHub(hub.ID, target.ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptHubInvite(hub.ID, target.ID); err != ErrNotFound {
		t.Fatalf("accept revoked invite error = %v, want ErrNotFound", err)
	}
	// Simulate a stale invite written before the ban or restored from legacy data.
	if _, err := st.db.Exec(`INSERT INTO hub_invites (hub_id, user_id, by_id, created_at) VALUES (?, ?, ?, ?)`, hub.ID, target.ID, owner.ID, 1); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptHubInvite(hub.ID, target.ID); err != ErrHubBanned {
		t.Fatalf("accept stale invite error = %v, want ErrHubBanned", err)
	}
	if member, err := st.IsHubMember(hub.ID, target.ID); err != nil || member {
		t.Fatalf("hub membership after banned acceptance = %v, error = %v", member, err)
	}
	if member, err := st.IsRoomMember(room.ID, target.ID); err != nil || member {
		t.Fatalf("room membership after banned acceptance = %v, error = %v", member, err)
	}
	var invites int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM hub_invites WHERE hub_id = ? AND user_id = ?`, hub.ID, target.ID).Scan(&invites); err != nil {
		t.Fatal(err)
	}
	if invites != 0 {
		t.Fatalf("stale invite count = %d, want 0", invites)
	}
}

func TestAddHubMemberWithRoomsCommitsMembershipSetTogether(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("atomic-hub-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	member, err := st.CreateUser("atomic-hub-member", "", "Member", "#00aa88")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Atomic membership", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	privateRoom, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Private target", "text", true, false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	otherPrivate, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Other private", "text", true, false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMemberWithRooms(hub.ID, member.ID, privateRoom.ID); err != nil {
		t.Fatal(err)
	}
	memberInHub, err := st.IsHubMember(hub.ID, member.ID)
	if err != nil || !memberInHub {
		t.Fatalf("hub membership = %v, error = %v", memberInHub, err)
	}
	rooms, err := st.RoomsOfHub(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, room := range rooms {
		inRoom, err := st.IsRoomMember(room.ID, member.ID)
		if err != nil {
			t.Fatal(err)
		}
		want := !room.Private || room.ID == privateRoom.ID
		if inRoom != want {
			t.Errorf("membership in room %q = %v, want %v", room.Name, inRoom, want)
		}
	}
	if inOther, err := st.IsRoomMember(otherPrivate.ID, member.ID); err != nil {
		t.Fatal(err)
	} else if inOther {
		t.Fatal("adding the target private room also granted access to another private room")
	}
}

func TestAddHubMemberWithRoomsRechecksBan(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("atomic-ban-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("atomic-ban-target", "", "Target", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Atomic ban", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.BanFromHub(hub.ID, target.ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMemberWithRooms(hub.ID, target.ID, 0); err != ErrHubBanned {
		t.Fatalf("re-add error = %v, want ErrHubBanned", err)
	}
	member, err := st.IsHubMember(hub.ID, target.ID)
	if err != nil {
		t.Fatal(err)
	}
	if member {
		t.Fatal("banned member was re-added to the hub")
	}
}

func TestRoleUpdateAndDeleteRejectUnknownScope(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("role-scope-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Role scope", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "Role scope room", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	name := "Replacement"
	for _, tc := range []struct {
		name string
		err  error
	}{
		{name: "update missing hub role", err: st.UpdateHubRole(hub.ID, 999999, &name, nil, nil)},
		{name: "delete missing hub role", err: st.DeleteHubRole(hub.ID, 999999)},
		{name: "update missing room role", err: st.UpdateRoomRole(room.ID, 999999, &name, nil, nil)},
		{name: "delete missing room role", err: st.DeleteRoomRole(room.ID, 999999)},
	} {
		if tc.err != ErrNotFound {
			t.Errorf("%s error = %v, want ErrNotFound", tc.name, tc.err)
		}
	}
}
