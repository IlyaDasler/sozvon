package store

import (
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	if err := store.Migrate(); err != nil {
		t.Fatal(err)
	}
	return store
}

func TestOpenProtectsDatabaseAndDataDirectoryPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX file modes do not model Windows ACLs")
	}
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(dir, "sozvon.db")
	if err := os.Chmod(dbPath, 0o644); err != nil {
		t.Fatal(err)
	}

	st, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	dirInfo, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := dirInfo.Mode().Perm(); got != 0o700 {
		t.Fatalf("data directory mode = %04o, want 0700", got)
	}
	dbInfo, err := os.Stat(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := dbInfo.Mode().Perm(); got != 0o600 {
		t.Fatalf("database mode = %04o, want 0600", got)
	}
}

func TestOpenUsesReadOnlyBackupGroupModesOnlyWhenEnabled(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX group modes are not modeled on Windows")
	}
	t.Setenv("SOZVON_BACKUP_READ_GROUP", "1")
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	dirInfo, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if dirInfo.Mode().Perm() != 0o750 || dirInfo.Mode()&os.ModeSetgid == 0 {
		t.Fatalf("data directory mode = %v, want setgid 0750", dirInfo.Mode())
	}
	dbInfo, err := os.Stat(filepath.Join(dir, "sozvon.db"))
	if err != nil {
		t.Fatal(err)
	}
	if got := dbInfo.Mode().Perm(); got != 0o640 {
		t.Fatalf("database mode = %04o, want 0640", got)
	}
}

func TestOpenRejectsSymlinkedDataDirectory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks may require Windows developer mode")
	}
	root := t.TempDir()
	target := filepath.Join(root, "real-data")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "data-link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(link); err == nil || !strings.Contains(err.Error(), "data dir must be a real directory") {
		t.Fatalf("Open error = %v, want data-directory symlink rejection", err)
	}
	if got, err := os.Stat(target); err != nil || got.Mode().Perm() != 0o700 {
		t.Fatalf("symlink target permissions changed: mode=%v err=%v", got, err)
	}
}

func TestOpenRejectsSymlinkedSQLiteFilesAndSidecars(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks may require Windows developer mode")
	}
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		t.Run(suffix, func(t *testing.T) {
			dir := t.TempDir()
			target := filepath.Join(t.TempDir(), "outside")
			if err := os.WriteFile(target, []byte("outside data"), 0o600); err != nil {
				t.Fatal(err)
			}
			link := filepath.Join(dir, "sozvon.db"+suffix)
			if err := os.Symlink(target, link); err != nil {
				t.Fatal(err)
			}
			opened, err := Open(dir)
			if err == nil {
				_ = opened.Close()
				t.Fatal("Open succeeded with a symlinked SQLite database path")
			}
			if got, readErr := os.ReadFile(target); readErr != nil || string(got) != "outside data" {
				t.Fatalf("symlink target changed or unreadable: %q, %v", got, readErr)
			}
		})
	}
}

func TestOpenUsesDurableWALCommits(t *testing.T) {
	st := newStore(t)
	var journalMode string
	if err := st.db.QueryRow(`PRAGMA journal_mode`).Scan(&journalMode); err != nil {
		t.Fatal(err)
	}
	if journalMode != "wal" {
		t.Fatalf("journal_mode = %q, want wal", journalMode)
	}
	var synchronous int
	if err := st.db.QueryRow(`PRAGMA synchronous`).Scan(&synchronous); err != nil {
		t.Fatal(err)
	}
	if synchronous != 2 {
		t.Fatalf("synchronous = %d, want FULL (2)", synchronous)
	}
}

func TestMigrationsAreIdempotent(t *testing.T) {
	store := newStore(t)
	first, err := store.Applied()
	if err != nil {
		t.Fatal(err)
	}
	if len(first) == 0 {
		t.Fatal("ни одна миграция не применилась")
	}
	if err := store.Migrate(); err != nil {
		t.Fatalf("повторная миграция: %v", err)
	}
	second, err := store.Applied()
	if err != nil {
		t.Fatal(err)
	}
	if len(second) != len(first) {
		t.Fatalf("после повтора %d миграций вместо %d: %v", len(second), len(first), second)
	}
}

func TestDMHistoryPreservesMentionAllMetadata(t *testing.T) {
	st := newStore(t)
	from, err := st.CreateUser("mention-all-from", "hash", "From", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	to, err := st.CreateUser("mention-all-to", "hash", "To", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	message, err := st.InsertDM(from.ID, to.ID, "legacy mention", "", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`UPDATE messages SET mention_all = 1 WHERE id = ?`, message.ID); err != nil {
		t.Fatal(err)
	}
	loaded, err := st.DMByID(message.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.MentionAll {
		t.Fatal("DMByID discarded mention_all metadata")
	}
	history, err := st.DMHistory(from.ID, to.ID, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != 1 || !history[0].MentionAll {
		t.Fatalf("DM history did not preserve mention_all: %#v", history)
	}
}

func TestMediaNamesIncludesCustomHubEmojiFiles(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("emoji-media-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Emoji media", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	const fileID = "abcdef0123456789abcdef0123456789"
	if err := st.AddHubEmoji(hub.ID, "custom", fileID, owner.ID); err != nil {
		t.Fatal(err)
	}
	names, err := st.MediaNames()
	if err != nil {
		t.Fatal(err)
	}
	if !names[fileID] {
		t.Fatalf("custom hub emoji file %q omitted from media references", fileID)
	}
}

func TestDeviceSessionDedupMigrationKeepsMostRecentlyUsedSession(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("session-dedup-latest", "hash", "Session", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, session := range []struct {
		id      string
		created int64
		seen    int64
	}{
		{id: "z-random-id-but-old", created: 100, seen: 200},
		{id: "a-random-id-but-new", created: 150, seen: 300},
		{id: "no-device-key", created: 400, seen: 400},
	} {
		key := ""
		if session.id != "no-device-key" {
			key = "same-device"
		}
		if _, err := st.db.Exec(`INSERT INTO sessions (id, user_id, device, device_key_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)`,
			session.id, user.ID, "test device", key, session.created, session.seen); err != nil {
			t.Fatal(err)
		}
	}
	migration, err := migrations.ReadFile("migrations/031_session_device_dedup_latest.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(string(migration)); err != nil {
		t.Fatal(err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 2 || sessions[0].ID != "no-device-key" && sessions[1].ID != "no-device-key" || sessions[0].ID != "a-random-id-but-new" && sessions[1].ID != "a-random-id-but-new" {
		t.Fatalf("dedup should keep the most recently used keyed session and legacy unkeyed session; got %+v", sessions)
	}
}

func openBeforeMigration(t *testing.T, dir, before string) *Store {
	t.Helper()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if _, err := st.db.Exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	entries, err := migrations.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".sql") && entry.Name() < before {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	for _, name := range names {
		body, err := migrations.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.db.Exec(string(body)); err != nil {
			t.Fatalf("apply legacy migration %s: %v", name, err)
		}
		if _, err := st.db.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, unixepoch())`, name); err != nil {
			t.Fatal(err)
		}
	}
	return st
}

func TestUpgradeFromPre030KeepsMostRecentlyUsedDeviceSession(t *testing.T) {
	st := openBeforeMigration(t, t.TempDir(), "030_")
	user, err := st.CreateUser("pre030-session-upgrade", "hash", "Session", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, session := range []struct {
		id   string
		seen int64
	}{
		{id: "z-random-id-but-old", seen: 200},
		{id: "a-random-id-but-new", seen: 300},
	} {
		if _, err := st.db.Exec(`INSERT INTO sessions (id, user_id, device, device_key_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)`,
			session.id, user.ID, "test device", "same-device", session.seen-100, session.seen); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.Migrate(); err != nil {
		t.Fatalf("upgrade from pre-030 schema: %v", err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 1 || sessions[0].ID != "a-random-id-but-new" {
		t.Fatalf("upgrade should retain the most recently used session, got %+v", sessions)
	}
}

func TestCreateRoomWithMembersIsAtomic(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("room-atomic-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Atomic", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Must roll back", "text", false, true, nil, []int64{999999}); err == nil {
		t.Fatal("room creation succeeded despite invalid invited member")
	}
	rooms, err := st.RoomsOfHub(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rooms) != 2 {
		t.Fatalf("failed creation left %d rooms, want only the two default rooms", len(rooms))
	}
}

func TestCreateRoomWithMembersPersistsGroupAndInvites(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("room-atomic-owner-ok", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	invite, err := st.CreateUser("room-atomic-invite", "hash", "Invite", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Atomic", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	result, err := st.db.Exec(`INSERT INTO room_groups (hub_id, name) VALUES (?, ?)`, hub.ID, "Group")
	if err != nil {
		t.Fatal(err)
	}
	groupID, err := result.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(hub.ID, owner.ID, "Complete", "text", true, false, &groupID, []int64{invite.ID, invite.ID})
	if err != nil {
		t.Fatal(err)
	}
	if room.GroupID == nil || *room.GroupID != groupID {
		t.Fatalf("room group=%v, want %d", room.GroupID, groupID)
	}
	if len(room.Members) != 2 {
		t.Fatalf("room members=%d, want owner and one invited member", len(room.Members))
	}
}

func TestUpdateHubSettingsUpdatesAllFieldsTogether(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("hub-settings-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Before", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	name, color, privacy := "After", "#e5484d", "hidden"
	visible := false
	if err := st.UpdateHubSettings(hub.ID, &name, &color, &privacy, &visible); err != nil {
		t.Fatal(err)
	}
	updated, err := st.HubByID(hub.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Name != name || updated.IconColor != color || updated.Privacy != privacy || updated.ReactionsVisible != visible {
		t.Fatalf("hub settings mismatch: name=%q color=%q privacy=%q reactions=%v", updated.Name, updated.IconColor, updated.Privacy, updated.ReactionsVisible)
	}
	if err := st.UpdateHubSettings(hub.ID, &name, &color, &privacy, &visible); err != nil {
		t.Fatalf("idempotent settings update failed: %v", err)
	}
}

func TestSetPublicKeyWithHistoryIsAtomic(t *testing.T) {
	st := newStore(t)
	signer := func(string) string { return "test-signature" }
	user, err := st.CreateUser("key-history-atomic", "hash", "Key History", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("current", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	key := "public-key-material-0123456789"
	if _, changed, revoked, err := st.SetPublicKeyWithHistory(user, key, "127.0.0.1", "current", signer, nil); err != nil || !changed || len(revoked) != 0 {
		t.Fatalf("publish key: changed=%v err=%v", changed, err)
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil || fresh.PublicKey != key {
		t.Fatalf("published key=%q err=%v", fresh.PublicKey, err)
	}
	items, err := st.KeyHistory(user.ID)
	if err != nil || len(items) != 1 || items[0].PublicKey != key {
		t.Fatalf("key history=%+v err=%v", items, err)
	}
	events, err := st.SecurityEvents(user.ID)
	if err != nil || len(events) != 1 || events[0].Kind != "key.publish" {
		t.Fatalf("security events=%+v err=%v", events, err)
	}
	for _, id := range []string{"old-device"} {
		if err := st.CreateSession(id, user.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	otherUser, err := st.CreateUser("key-history-other", "hash", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("other-account", otherUser.ID, "Other device"); err != nil {
		t.Fatal(err)
	}
	newKey := "replacement-public-key-material-987654"
	_, changed, revoked, err := st.SetPublicKeyWithHistory(fresh, newKey, "127.0.0.1", "current", signer, nil)
	if err != nil || !changed || len(revoked) != 1 || revoked[0] != "old-device" {
		t.Fatalf("rotate key: changed=%v revoked=%v err=%v", changed, revoked, err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil || len(sessions) != 1 || sessions[0].ID != "current" {
		t.Fatalf("remaining sessions=%+v err=%v", sessions, err)
	}
	otherSessions, err := st.SessionsOf(otherUser.ID)
	if err != nil || len(otherSessions) != 1 || otherSessions[0].ID != "other-account" {
		t.Fatalf("other account sessions=%+v err=%v", otherSessions, err)
	}
}

func TestSetPublicKeyWithHistoryRollsBackOnAuditWriteFailure(t *testing.T) {
	st := newStore(t)
	signer := func(string) string { return "test-signature" }
	user, err := st.CreateUser("key-history-rollback", "hash", "Key History", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("current", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`DROP TABLE security_events`); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := st.SetPublicKeyWithHistory(user, "public-key-material-0123456789", "127.0.0.1", "current", signer, &KeyBackup{CT: "ciphertext"}); err == nil {
		t.Fatal("key update succeeded without its security event")
	}
	if _, err := st.KeyBackup(user.ID); err != ErrNotFound {
		t.Fatalf("backup survived rollback: %v", err)
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil || fresh.PublicKey != "" {
		t.Fatalf("key update was not rolled back: key=%q err=%v", fresh.PublicKey, err)
	}
	items, err := st.KeyHistory(user.ID)
	if err != nil || len(items) != 0 {
		t.Fatalf("history was not rolled back: items=%+v err=%v", items, err)
	}
}

func TestSetPublicKeyWithHistoryRejectsStaleConfirmation(t *testing.T) {
	st := newStore(t)
	signer := func(string) string { return "test-signature" }
	user, err := st.CreateUser("key-history-stale", "hash", "Key History", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("current", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := st.SetPublicKeyWithHistory(user, "original-public-key-0123456789", "127.0.0.1", "current", signer, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := st.SetPublicKeyWithHistory(user, "stale-request-key-0123456789", "127.0.0.1", "current", nil, nil); err != ErrPublicKeyChanged {
		t.Fatalf("stale key confirmation err=%v, want ErrPublicKeyChanged", err)
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil || fresh.PublicKey != "original-public-key-0123456789" {
		t.Fatalf("stale confirmation changed key: key=%q err=%v", fresh.PublicKey, err)
	}
}

func TestSetPublicKeyWithHistoryRequiresSignature(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("key-history-no-signer", "hash", "Key History", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("current", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := st.SetPublicKeyWithHistory(user, "public-key-material-0123456789", "127.0.0.1", "current", nil, nil); err != ErrKeyHistorySignerUnavailable {
		t.Fatalf("missing signer err=%v, want ErrKeyHistorySignerUnavailable", err)
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil || fresh.PublicKey != "" {
		t.Fatalf("missing signer changed key: key=%q err=%v", fresh.PublicKey, err)
	}
}

func TestDeleteOtherSessionsPreservesCurrentAndOtherAccounts(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("session-revoke", "hash", "Session", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	otherUser, err := st.CreateUser("session-other", "hash", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, session := range []struct {
		id     string
		userID int64
	}{
		{"current", user.ID}, {"second-device", user.ID}, {"other-account", otherUser.ID},
	} {
		if err := st.CreateSession(session.id, session.userID, "test device"); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.DeleteOtherSessions(user.ID, ""); err == nil {
		t.Fatal("empty current session must fail closed")
	}
	if err := st.DeleteOtherSessions(user.ID, "current"); err != nil {
		t.Fatal(err)
	}
	current, err := st.SessionsOf(user.ID)
	if err != nil || len(current) != 1 || current[0].ID != "current" {
		t.Fatalf("current account sessions=%+v err=%v", current, err)
	}
	other, err := st.SessionsOf(otherUser.ID)
	if err != nil || len(other) != 1 || other[0].ID != "other-account" {
		t.Fatalf("other account sessions=%+v err=%v", other, err)
	}
}

func TestCreateSessionReplacingDeviceKeyIsAtomic(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("session-replace", "hash", "Session", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	otherUser, err := st.CreateUser("session-replace-other", "hash", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSessionWithKey("old-install-session", user.ID, "old device", "same-install"); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("conflicting-session-id", otherUser.ID, "other device"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateLoginSession("conflicting-session-id", user, "new device", "same-install", true, nil); err == nil {
		t.Fatal("expected duplicate session ID to fail")
	}
	userSessions, err := st.SessionsOf(user.ID)
	if err != nil || len(userSessions) != 1 || userSessions[0].ID != "old-install-session" {
		t.Fatalf("old session was lost after failed new session: sessions=%+v err=%v", userSessions, err)
	}
	stale := *user
	stale.PasswordHash = "outdated"
	if b, err := st.CreateLoginSession("stale", &stale, "new device", "same-install", true, nil); err != ErrCredentialsChanged || b != nil {
		t.Fatalf("stale login: %v", err)
	}
	if _, err := st.SessionByID("old-install-session"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateLoginSession("new-install-session", user, "new device", "same-install", true, nil); err != nil {
		t.Fatal(err)
	}
	userSessions, err = st.SessionsOf(user.ID)
	if err != nil || len(userSessions) != 1 || userSessions[0].ID != "new-install-session" {
		t.Fatalf("stale install sessions were not replaced: sessions=%+v err=%v", userSessions, err)
	}
}

func TestBindSessionDeviceKeyIsFirstWriterWins(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("device-key-bind-race", "hash", "Device", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("legacy-device-session", user.ID, "legacy"); err != nil {
		t.Fatal(err)
	}
	type result struct {
		requested string
		bound     string
		err       error
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	for _, hash := range []string{"device-key-hash-a", "device-key-hash-b"} {
		go func(requested string) {
			<-start
			bound, err := st.BindSessionDeviceKey("legacy-device-session", requested)
			results <- result{requested: requested, bound: bound, err: err}
		}(hash)
	}
	close(start)
	firstMatched, secondMatched := false, false
	for i := 0; i < 2; i++ {
		got := <-results
		if got.err != nil {
			t.Fatalf("bind %q: %v", got.requested, got.err)
		}
		matched := got.bound == got.requested
		if i == 0 {
			firstMatched = matched
		} else {
			secondMatched = matched
		}
		if got.bound != "device-key-hash-a" && got.bound != "device-key-hash-b" {
			t.Fatalf("unexpected committed binding %q", got.bound)
		}
	}
	if firstMatched == secondMatched {
		t.Fatalf("exactly one concurrent device should win, matched=(%v,%v)", firstMatched, secondMatched)
	}
	if _, err := st.BindSessionDeviceKey("missing-session", "device-key-hash"); err != ErrNotFound {
		t.Fatalf("missing session error = %v, want ErrNotFound", err)
	}
}

func TestResetPasswordAndRevokeSessionsIsAtomic(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUserWithEmail("password-reset-atomic", "old-hash", "Reset", "#0090ff", "reset@example.test", "reset@example.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("reset-session", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAdminSession("reset-admin-session", user.ID, time.Now().Add(time.Hour).UnixMilli(), "", ""); err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteEmailPasswordReset(user, "new-hash", 0); err != nil {
		t.Fatal(err)
	}
	updated, err := st.UserByID(user.ID)
	if err != nil || updated.PasswordHash != "new-hash" {
		t.Fatalf("password not reset: user=%+v err=%v", updated, err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil || len(sessions) != 0 {
		t.Fatalf("reset should revoke all sessions: sessions=%+v err=%v", sessions, err)
	}
	if _, err := st.AdminSessionByToken("reset-admin-session"); err != ErrNotFound {
		t.Fatalf("password reset should revoke admin session too: %v", err)
	}
}

func TestPasswordResetWithTotpStepIsAtomic(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUserWithEmail("password-reset-totp-atomic", "old-hash", "Reset", "#0090ff", "second@example.test", "second@example.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnableTotp(user.ID, "totp-secret", "[]"); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("totp-reset-session", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAdminSession("totp-reset-admin-session", user.ID, time.Now().Add(time.Hour).UnixMilli(), "", ""); err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteEmailPasswordReset(user, "unexpected", 0); err != ErrCredentialsChanged {
		t.Fatalf("changed second factor: %v", err)
	}
	user, err = st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteEmailPasswordReset(user, "new-hash", 1); err != nil {
		t.Fatal(err)
	}
	user, err = st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteEmailPasswordReset(user, "replayed-hash", 1); err != ErrTotpStepAlreadyUsed {
		t.Fatalf("replayed TOTP error = %v", err)
	}
	updated, err := st.UserByID(user.ID)
	if err != nil || updated.PasswordHash != "new-hash" {
		t.Fatalf("replayed step changed password: user=%+v err=%v", updated, err)
	}
}

func TestCredentialsChangeCancelsOutstandingPhoneResets(t *testing.T) {
	st := openBeforeMigration(t, t.TempDir(), "041_")
	u, err := st.CreateUserWithEmail("pending-reset", "before", "Test", "#0090ff", "first@example.test", "first@example.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("current", u.ID, "test"); err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUser("unchanged", "initial", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	for _, p := range []PhoneSignup{
		{ID: "original", Purpose: "reset", UserID: u.ID},
		{ID: "second-reset", Purpose: "reset", UserID: u.ID},
		{ID: "unrelated", Purpose: "reset", UserID: other.ID},
		{ID: "registration", Purpose: "signup"},
	} {
		p.TokenHash, p.Username, p.ExpiresAt = p.ID, p.ID, now+600
		if err := st.CreatePhoneSignup(p); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangeEmail(u, "current", "second@example.test", ""); err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteEmailPasswordReset(u, "unexpected", 0); err != ErrCredentialsChanged {
		t.Fatalf("stale email: %v", err)
	}
	if _, err := st.PhoneSignupByID("original"); err != nil {
		t.Fatal("unrelated edit cancelled pending reset")
	}
	u, err = st.UserByID(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(u, "current", "after", nil); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"original", "second-reset"} {
		if _, err := st.PhoneSignupByID(id); err != ErrPhoneSignupNotFound {
			t.Fatalf("%s still active", id)
		}
	}
	for _, id := range []string{"unrelated", "registration"} {
		if _, err := st.PhoneSignupByID(id); err != nil {
			t.Fatalf("%s unexpectedly removed", id)
		}
	}
}

func TestPhonePasswordResetRollsBackOnSessionRevocationFailure(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("phone-reset-rollback", "old-hash", "Reset", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("phone-reset-rollback-session", user.ID, "test device"); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAdminSession("phone-reset-rollback-admin", user.ID, time.Now().Add(time.Hour).UnixMilli(), "", ""); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	if err := st.SetUserPhone(user.ID, "phone-hmac", "", 0); err != nil {
		t.Fatal(err)
	}
	signup := PhoneSignup{ID: "phone-reset-rollback-request", UserID: user.ID, PhoneHMAC: "phone-hmac", Purpose: "reset", PollHash: "poll-hash", CreatedAt: now, ExpiresAt: now + 600}
	if err := st.CreatePhoneSignup(signup); err != nil {
		t.Fatal(err)
	}
	if err := st.BindPhoneSignupChat(signup.ID, 10); err != nil {
		t.Fatal(err)
	}
	if err := st.MarkPhoneSignupVerified(signup.ID, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`CREATE TRIGGER reject_admin_session_revocation BEFORE DELETE ON admin_sessions
		BEGIN SELECT RAISE(FAIL, 'simulated session revocation failure'); END`); err != nil {
		t.Fatal(err)
	}
	if err := st.CompletePhonePasswordReset(user.ID, signup.ID, "poll-hash", "new-hash", "", "", 0, now); err == nil {
		t.Fatal("expected session revocation failure")
	}
	current, err := st.UserByID(user.ID)
	if err != nil || current.PasswordHash != "old-hash" {
		t.Fatalf("password changed despite failed reset transaction: user=%+v err=%v", current, err)
	}
	if sessions, err := st.SessionsOf(user.ID); err != nil || len(sessions) != 1 {
		t.Fatalf("ordinary session changed after failed reset: sessions=%+v err=%v", sessions, err)
	}
	if _, err := st.AdminSessionByToken("phone-reset-rollback-admin"); err != nil {
		t.Fatalf("admin session changed after failed reset: %v", err)
	}
	if pending, err := st.PhoneSignupByID(signup.ID); err != nil || pending.UsedAt != 0 {
		t.Fatalf("phone reset request was consumed despite rollback: request=%+v err=%v", pending, err)
	}
}

func TestChangePasswordKeepsCurrentAndAtomicallyRevokesOtherSessions(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("password-change-atomic", "old-hash", "Reset", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	otherUser, err := st.CreateUser("password-change-other", "other-hash", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, session := range []struct {
		id     string
		userID int64
	}{
		{"current-session", user.ID}, {"other-device", user.ID}, {"unrelated-session", otherUser.ID},
	} {
		if err := st.CreateSession(session.id, session.userID, "test device"); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(user, "", "new-hash", nil); err == nil {
		t.Fatal("empty current session must fail closed")
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(user, "current-session", "new-hash", nil); err != nil {
		t.Fatal(err)
	}
	updated, err := st.UserByID(user.ID)
	if err != nil || updated.PasswordHash != "new-hash" {
		t.Fatalf("password not changed: user=%+v err=%v", updated, err)
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil || len(sessions) != 1 || sessions[0].ID != "current-session" {
		t.Fatalf("current device should remain and other sessions should be revoked: sessions=%+v err=%v", sessions, err)
	}
	unrelated, err := st.SessionsOf(otherUser.ID)
	if err != nil || len(unrelated) != 1 || unrelated[0].ID != "unrelated-session" {
		t.Fatalf("unrelated account changed: sessions=%+v err=%v", unrelated, err)
	}
}

func TestPasswordChangePreservesBackupAndSessionsOnFailure(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("backup-transaction", "before", "Backup", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, sid := range []string{"current", "other"} {
		if err := st.CreateSession(sid, user.ID, "device"); err != nil {
			t.Fatal(err)
		}
	}
	user.PublicKey = "published"
	if err := st.SetPublicKey(user.ID, user.PublicKey); err != nil {
		t.Fatal(err)
	}
	old := KeyBackup{Salt: "salt", IV: "iv", CT: "before", Iterations: 100000}
	if err := st.PutKeyBackup(user, "current", old); err != nil {
		t.Fatal(err)
	}
	next := old
	next.CT = "after"
	if _, err := st.db.Exec(`CREATE TRIGGER fail_rotation BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'test'); END`); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(user, "current", "after", &next); err == nil {
		t.Fatal("expected transaction rollback")
	}
	backup, err := st.KeyBackup(user.ID)
	if err != nil || backup.CT != "before" {
		t.Fatal("lost original backup")
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil || fresh.PasswordHash != "before" {
		t.Fatal("password committed separately")
	}
	sessions, err := st.SessionsOf(user.ID)
	if err != nil || len(sessions) != 2 {
		t.Fatal("sessions revoked despite failed change")
	}
	if _, err := st.db.Exec("DROP TRIGGER fail_rotation"); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(user, "current", "after", &next); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(user, "current", "stale", &old); err != ErrCredentialsChanged {
		t.Fatalf("stale request: %v", err)
	}
	if err := st.PutKeyBackup(user, "current", old); err != ErrCredentialsChanged {
		t.Fatalf("delayed backup from the old password: %v", err)
	}
	if err := st.PutKeyBackup(user, "other", old); err != ErrNotFound {
		t.Fatalf("delayed backup from a revoked session: %v", err)
	}
	backup, err = st.KeyBackup(user.ID)
	if err != nil || backup.CT != "after" {
		t.Fatal("lost updated backup")
	}
}

func TestHubSeedsAdminRoleAndRooms(t *testing.T) {
	store := newStore(t)
	owner, err := store.CreateUser("owner", "scrypt$x$y", "Владелец", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := store.CreateHub(owner.ID, "Канал", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	if len(hub.Roles) != 1 || hub.Roles[0].Name != adminRoleName || hub.Roles[0].Perms != adminRolePerms {
		t.Fatalf("роли канала: %+v", hub.Roles)
	}
	if len(hub.Members) != 1 || hub.Members[0].User.ID != owner.ID {
		t.Fatalf("участники канала: %+v", hub.Members)
	}
	rooms, err := store.RoomsOf(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rooms) != 2 {
		t.Fatalf("комнат %d, ждали голосовую и общий чат", len(rooms))
	}
	names := []string{rooms[0].Name + ":" + rooms[0].Kind, rooms[1].Name + ":" + rooms[1].Kind}
	if names[0] != "Голосовая:voice" || names[1] != "Общий чат:text" {
		t.Fatalf("комнаты: %v", names)
	}
	if rooms[0].Position != 1 || rooms[1].Position != 2 {
		t.Fatalf("позиции: %d, %d", rooms[0].Position, rooms[1].Position)
	}
	if len(rooms[0].Roles) != 1 || len(rooms[0].Members) != 1 {
		t.Fatalf("роль/участник комнаты: %+v %+v", rooms[0].Roles, rooms[0].Members)
	}
}

func TestFriendshipFlow(t *testing.T) {
	store := newStore(t)
	a, _ := store.CreateUser("alice", "hash", "Алиса", "#0090ff")
	b, _ := store.CreateUser("bob", "hash", "Боб", "#30a46c")
	if err := store.SendFriendRequest(a.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	incoming, err := store.IncomingRequests(b.ID)
	if err != nil || len(incoming) != 1 || incoming[0].User.ID != a.ID {
		t.Fatalf("входящие: %+v, %v", incoming, err)
	}
	if err := store.AcceptFriendRequest(a.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	friends, err := store.ContactsOf(b.ID)
	if err != nil || len(friends) != 1 || friends[0].User.ID != a.ID {
		t.Fatalf("контакты: %+v, %v", friends, err)
	}
	if ok, _ := store.AreFriends(a.ID, b.ID); !ok {
		t.Fatal("дружба не записалась в обе стороны")
	}
}
func TestMessagesAndThread(t *testing.T) {
	store := newStore(t)
	owner, err := store.CreateUser("writer", "hash", "Автор", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateHub(owner.ID, "Чат", "#12a594"); err != nil {
		t.Fatal(err)
	}
	rooms, err := store.RoomsOf(owner.ID)
	if err != nil || len(rooms) < 2 {
		t.Fatalf("комнаты: %v, %v", rooms, err)
	}
	room := rooms[1]

	root, err := store.CreateRoomMessage(room.ID, owner.ID, "привет", true, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !root.MentionAll || root.Replies != 0 || root.ThreadRoot != nil {
		t.Fatalf("корневое сообщение: %+v", root)
	}
	full, err := store.CreateRoomMessageWithData(room.ID, owner.ID, "", false, nil, nil, `[{"id":"file-1"}]`, `{"title":"preview"}`, `{"epoch":1,"ct":"ciphertext"}`)
	if err != nil {
		t.Fatal(err)
	}
	if full.Attachments != `[{"id":"file-1"}]` || full.Preview != `{"title":"preview"}` || full.Enc != `{"epoch":1,"ct":"ciphertext"}` {
		t.Fatalf("сообщение должно сохранять вложения, превью и конверт атомарно: %+v", full)
	}
	reply, err := store.CreateRoomMessage(room.ID, owner.ID, "ответ", false, &root.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	if reply.ThreadRoot == nil || *reply.ThreadRoot != root.ID || reply.Replies != 1 {
		t.Fatalf("ответ: %+v", reply)
	}
	if reply.RootFrom == nil || *reply.RootFrom != owner.ID {
		t.Fatalf("автор корня: %+v", reply.RootFrom)
	}

	feed, err := store.RoomMessages(room.ID, 50, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(feed) != 2 || feed[0].Replies != 1 {
		t.Fatalf("лента: %+v", feed)
	}
	history, err := store.RoomMessagesForHistory(room.ID, 50, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != 3 || history[2].ID != reply.ID || history[2].ThreadRoot == nil || *history[2].ThreadRoot != root.ID {
		t.Fatalf("страница recovery должна содержать root и reply в общем ID-порядке: %+v", history)
	}
	thread, err := store.ThreadMessages(room.ID, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(thread) != 2 || thread[0].ID != root.ID || thread[1].ID != reply.ID {
		t.Fatalf("тред: %+v", thread)
	}
	if store.RoomLastActivity(room.ID) == 0 {
		t.Fatal("активность комнаты не обновилась")
	}
}
