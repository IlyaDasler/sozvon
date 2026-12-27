package store

import (
	"errors"
	"sort"
	"testing"
)

func TestUserIdentifiersCollectsAllSecuritySources(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("identifier-test", "scrypt$x$y", "Identifier Test", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`INSERT INTO identities (provider, provider_user_id, user_id, created_at) VALUES ('yandex', 'provider-a', ?, 1)`, user.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`INSERT INTO sessions (id, user_id, device, created_at, last_seen, device_key_hash, ip_hash) VALUES
		('session-a', ?, 'desktop', 1, 1, 'device-a', 'ip-hash-a'),
		('session-b', ?, 'android', 1, 1, 'device-b', 'ip-hash-b')`, user.ID, user.ID); err != nil {
		t.Fatal(err)
	}

	ids, err := st.UserIdentifiers(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(ids.Devices)
	sort.Strings(ids.IPHashes)
	if len(ids.OAuthIDs) != 1 || ids.OAuthIDs[0] != "provider-a" ||
		len(ids.Devices) != 2 || ids.Devices[0] != "device-a" || ids.Devices[1] != "device-b" ||
		len(ids.IPHashes) != 2 || ids.IPHashes[0] != "ip-hash-a" || ids.IPHashes[1] != "ip-hash-b" {
		t.Fatalf("incomplete security identifiers: %+v", ids)
	}
}

func TestAdminRolesAndUserMetadata(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("owner", "scrypt$x$y", "Владелец", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	moderator, err := st.CreateUser("moderator", "scrypt$x$y", "Модератор", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnsureAdminRole(owner.ID, "super_admin", 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	role, err := st.ActiveAdminRole(owner.ID)
	if err != nil || !role.IsSuper() {
		t.Fatalf("super admin: %+v, %v", role, err)
	}
	if err := st.EnsureAdminRole(moderator.ID, "moderator", AdminPermUsersView|AdminPermUsersBan, owner.ID, 0); err != nil {
		t.Fatal(err)
	}
	if role, _ := st.ActiveAdminRole(moderator.ID); role == nil || role.IsSuper() || !role.Can(AdminPermUsersBan) {
		t.Fatalf("moderator: %+v", role)
	}
	users, total, err := st.AdminUsers("", "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if total != 2 || len(users) != 2 {
		t.Fatalf("users total=%d len=%d", total, len(users))
	}
	if err := st.RevokeAdminRole(moderator.ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ActiveAdminRole(moderator.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked role: %v", err)
	}
}

func TestGrantAdminRoleChecksEligibilityAndRevokesSessionsAtomically(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("grant-target", "hash", "Target", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnsureAdminRole(user.ID, "moderator", AdminPermUsersView, 8, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`INSERT INTO admin_sessions (token_hash, user_id, created_at, expires_at, last_seen, ip_hash, csrf_hash) VALUES ('grant-session', ?, 1, 2, 1, '', 'csrf')`, user.ID); err != nil {
		t.Fatal(err)
	}
	assertExistingRoleAndSession := func() {
		t.Helper()
		role, err := st.ActiveAdminRole(user.ID)
		if err != nil || role.Role != "moderator" || role.Permissions != AdminPermUsersView {
			t.Fatalf("failed grant changed existing role: role=%+v err=%v", role, err)
		}
		var sessions int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM admin_sessions WHERE user_id = ?`, user.ID).Scan(&sessions); err != nil || sessions != 1 {
			t.Fatalf("failed grant changed sessions: count=%d err=%v", sessions, err)
		}
	}
	for _, column := range []string{"banned_at", "suspended_at", "deleted_at"} {
		if _, err := st.db.Exec(`UPDATE users SET `+column+` = 1 WHERE id = ?`, user.ID); err != nil {
			t.Fatal(err)
		}
		if err := st.GrantAdminRole(user.ID, "super_admin", 0, 9, 0); !errors.Is(err, ErrAdminTargetIneligible) {
			t.Fatalf("grant to %s account error=%v", column, err)
		}
		assertExistingRoleAndSession()
		if _, err := st.db.Exec(`UPDATE users SET `+column+` = 0 WHERE id = ?`, user.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.db.Exec(`CREATE TRIGGER fail_admin_session_revoke BEFORE DELETE ON admin_sessions BEGIN SELECT RAISE(ABORT, 'forced failure'); END`); err != nil {
		t.Fatal(err)
	}
	if err := st.GrantAdminRole(user.ID, "super_admin", 0, 9, 0); err == nil {
		t.Fatal("grant succeeded despite failing admin-session revocation")
	}
	assertExistingRoleAndSession()
	if _, err := st.db.Exec(`DROP TRIGGER fail_admin_session_revoke`); err != nil {
		t.Fatal(err)
	}
	if err := st.GrantAdminRole(user.ID, "super_admin", 0, 9, 0); err != nil {
		t.Fatal(err)
	}
	role, err := st.ActiveAdminRole(user.ID)
	if err != nil || !role.IsSuper() {
		t.Fatalf("successful super-admin grant: role=%+v err=%v", role, err)
	}
	var sessions int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM admin_sessions WHERE user_id = ?`, user.ID).Scan(&sessions); err != nil || sessions != 0 {
		t.Fatalf("admin sessions remain after successful grant: count=%d err=%v", sessions, err)
	}
}

func TestSuspendUserAtomicallyRevokesSessions(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("suspend-atomic", "hash", "Suspend", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("suspend-session", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`INSERT INTO admin_sessions (token_hash, user_id, created_at, expires_at, last_seen, ip_hash, csrf_hash) VALUES ('admin-session', ?, 1, 2, 1, '', 'csrf')`, user.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserSuspended(user.ID, 99, 0, "test reason"); err != nil {
		t.Fatal(err)
	}
	updated, err := st.UserByID(user.ID)
	if err != nil || updated.SuspendedAt == 0 {
		t.Fatalf("user was not suspended: user=%+v err=%v", updated, err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil || len(sessions) != 0 {
		t.Fatalf("suspended user's sessions remain: %+v err=%v", sessions, err)
	}
	var adminSessions int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM admin_sessions WHERE user_id = ?`, user.ID).Scan(&adminSessions); err != nil || adminSessions != 0 {
		t.Fatalf("admin sessions remain: count=%d err=%v", adminSessions, err)
	}
}

func TestSuspendUserRollsBackIfSessionRevocationFails(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("suspend-rollback", "hash", "Suspend", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("suspend-rollback-session", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`DROP TABLE admin_sessions`); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserSuspended(user.ID, 99, 0, "test reason"); err == nil {
		t.Fatal("suspension succeeded despite failed admin-session revocation")
	}
	updated, err := st.UserByID(user.ID)
	if err != nil || updated.SuspendedAt != 0 {
		t.Fatalf("failed suspension changed user: user=%+v err=%v", updated, err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil || len(sessions) != 1 || sessions[0].ID != "suspend-rollback-session" {
		t.Fatalf("transaction did not restore session: %+v err=%v", sessions, err)
	}
}

func TestAppendAdminAuditRejectsStaleHeadAndKeepsLinearChain(t *testing.T) {
	st := newStore(t)
	firstID, err := st.AppendAdminAudit(1, "first", "user", 2, "", "null", "", "", "hash-first")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AppendAdminAudit(1, "stale", "user", 3, "", "null", "", "", "hash-stale"); err != ErrAdminAuditHeadChanged {
		t.Fatalf("stale append error=%v, want ErrAdminAuditHeadChanged", err)
	}
	secondID, err := st.AppendAdminAudit(1, "second", "user", 4, "", "null", "", "hash-first", "hash-second")
	if err != nil {
		t.Fatal(err)
	}
	if secondID <= firstID {
		t.Fatalf("audit IDs are not ordered: first=%d second=%d", firstID, secondID)
	}
	items, err := st.AdminAudit(0, 10)
	if err != nil || len(items) != 2 {
		t.Fatalf("audit entries=%+v err=%v", items, err)
	}
	if items[0].Hash != "hash-second" || items[0].PrevHash != "hash-first" || items[1].Hash != "hash-first" || items[1].PrevHash != "" {
		t.Fatalf("audit chain is not linear: %+v", items)
	}
}

func TestPurgeUserKeepsMessagesInForeignChannels(t *testing.T) {
	st := newStore(t)
	alice, _ := st.CreateUser("alice", "scrypt$x$y", "Алиса", "#0090ff")
	bob, _ := st.CreateUser("bob", "scrypt$x$y", "Боб", "#12a594")
	mallory, _ := st.CreateUser("mallory", "scrypt$x$y", "Мэллори", "#e5484d")

	ownedHub, err := st.CreateHub(alice.ID, "Свой канал", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	ownedRooms, _ := st.RoomsOfHub(ownedHub.ID)
	if len(ownedRooms) == 0 {
		t.Fatal("нет комнат своего канала")
	}
	if _, err := st.CreateRoomMessage(ownedRooms[len(ownedRooms)-1].ID, alice.ID, "своё сообщение", false, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(alice.ID, bob.ID, "личное", "", "", "", nil); err != nil {
		t.Fatal(err)
	}

	foreignHub, err := st.CreateHub(bob.ID, "Чужой канал", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	foreignRooms, _ := st.RoomsOfHub(foreignHub.ID)
	foreignRoom := foreignRooms[len(foreignRooms)-1]
	if _, err := st.CreateRoomMessage(foreignRoom.ID, alice.ID, "сообщение в чужом канале", false, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.AddRoomMember(foreignRoom.ID, alice.ID); err != nil {
		t.Fatal(err)
	}

	ids, err := st.UserIdentifiers(alice.ID)
	if err != nil || ids.Username != "alice" {
		t.Fatalf("identifiers: %+v, %v", ids, err)
	}
	if err := st.AddBlacklist("username", "alice-hmac", alice.ID, "тест", mallory.ID); err != nil {
		t.Fatal(err)
	}
	if blocked, _ := st.IsBlacklisted("username", "alice-hmac"); !blocked {
		t.Fatal("blacklist не сработал")
	}
	if err := st.PurgeUser(alice.ID, mallory.ID, "нарушение правил"); err != nil {
		t.Fatal(err)
	}

	user, err := st.UserByID(alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if user.BannedAt == 0 || user.PasswordHash != "!" || user.PublicKey != "" || user.PhoneHMAC != "" {
		t.Fatalf("tombstone: %+v", user)
	}
	if _, err := st.HubByID(ownedHub.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("свой канал остался: %v", err)
	}
	if _, err := st.RoomByID(ownedRooms[0].ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("своя комната осталась: %v", err)
	}
	if history, _ := st.DMHistory(alice.ID, bob.ID, 0, 50); len(history) != 0 {
		t.Fatalf("личная история осталась: %d", len(history))
	}
	if _, err := st.HubByID(foreignHub.ID); err != nil {
		t.Fatalf("чужой канал удалён: %v", err)
	}
	messages, err := st.RoomMessages(foreignRoom.ID, 50, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, message := range messages {
		if message.Text == "сообщение в чужом канале" {
			found = true
		}
	}
	if !found {
		t.Fatal("сообщение в чужом канале исчезло")
	}
}

func TestBanAndPurgeUserRollsBackWhenBlacklistWriteFails(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("ban-atomic", "password-hash", "Ban Atomic", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`CREATE TRIGGER reject_admin_blacklist BEFORE INSERT ON admin_blacklist
		BEGIN SELECT RAISE(FAIL, 'simulated blacklist failure'); END`); err != nil {
		t.Fatal(err)
	}

	err = st.BanAndPurgeUser(user.ID, 99, "test ban", []BlacklistEntry{{Kind: "username", ValueHMAC: "username-hmac"}})
	if err == nil {
		t.Fatal("expected blacklist write failure")
	}
	current, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.BannedAt != 0 || current.PasswordHash != "password-hash" || current.Username != "ban-atomic" {
		t.Fatalf("account changed despite failed blacklist insert: %+v", current)
	}
	var count int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM admin_blacklist WHERE kind = 'username' AND value_hmac = 'username-hmac'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("partial blacklist write persisted: %d rows", count)
	}
}

func TestRestoreBannedUserAndClearBlacklistRollsBackTogether(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("restore-atomic", "!", "Restore Atomic", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`UPDATE users SET banned_at = 1, banned_by = 99 WHERE id = ?`, user.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddBlacklist("username", "restore-hmac", user.ID, "test ban", 99); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`CREATE TRIGGER reject_blacklist_restore BEFORE UPDATE ON admin_blacklist
		BEGIN SELECT RAISE(FAIL, 'simulated blacklist restore failure'); END`); err != nil {
		t.Fatal(err)
	}

	err = st.RestoreBannedUserAndClearBlacklist(user.ID, 99, "temporary-password-hash")
	if err == nil {
		t.Fatal("expected blacklist restore failure")
	}
	current, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.BannedAt == 0 || current.PasswordHash != "!" {
		t.Fatalf("account restored despite blacklist failure: %+v", current)
	}
	if blocked, err := st.IsBlacklisted("username", "restore-hmac"); err != nil || !blocked {
		t.Fatalf("blacklist changed despite failed restore: blocked=%v err=%v", blocked, err)
	}
}

func TestApprovedBanAndApprovalStatusRollbackTogether(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("approved-ban-atomic", "password-hash", "Approved Ban", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	approvalID, err := st.CreateApproval("ban_user", "user", user.ID, "", "test ban", 20)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`CREATE TRIGGER reject_approved_blacklist BEFORE INSERT ON admin_blacklist
		BEGIN SELECT RAISE(FAIL, 'simulated blacklist failure'); END`); err != nil {
		t.Fatal(err)
	}

	err = st.ApproveBanAndPurgeUser(user.ID, 20, "test ban", []BlacklistEntry{{Kind: "username", ValueHMAC: "approved-hmac"}}, approvalID, 9)
	if err == nil {
		t.Fatal("expected blacklist write failure")
	}
	approval, err := st.AdminApprovalByID(approvalID)
	if err != nil {
		t.Fatal(err)
	}
	if approval.Status != "pending" {
		t.Fatalf("approval changed despite failed ban: %s", approval.Status)
	}
	current, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.BannedAt != 0 || current.PasswordHash != "password-hash" {
		t.Fatalf("account changed despite failed approved ban: %+v", current)
	}
}

func TestAdminChannelListAndPrivacy(t *testing.T) {
	st := newStore(t)
	owner, _ := st.CreateUser("owner", "scrypt$x$y", "Владелец", "#0090ff")
	hub, err := st.CreateHub(owner.ID, "Публичный", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	list, total, err := st.AdminChannels("", "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if total < 1 || len(list) == 0 {
		t.Fatalf("каналы: total=%d len=%d", total, len(list))
	}
	if err := st.SetChannelPrivacy("hub", hub.ID, "hidden"); err != nil {
		t.Fatal(err)
	}
	var privacy string
	if err := st.db.QueryRow(`SELECT privacy FROM hubs WHERE id = ?`, hub.ID).Scan(&privacy); err != nil {
		t.Fatal(err)
	}
	if privacy != "hidden" {
		t.Fatalf("privacy=%q", privacy)
	}
}
