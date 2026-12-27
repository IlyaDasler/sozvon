package store

import (
	"errors"
	"testing"
)

func TestKeyBackupUpsertAndRead(t *testing.T) {
	store := newStore(t)
	user, err := store.CreateUser("backup", "scrypt$x$y", "Ключ", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.CreateSession("active", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.KeyBackup(user.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("пустая копия: %v", err)
	}
	first := KeyBackup{Salt: "salt-1", IV: "iv-1", CT: "ct-1", Iterations: 310000}
	if err := store.PutKeyBackup(user, "active", first); err != nil {
		t.Fatal(err)
	}
	got, err := store.KeyBackupForSession(user, "active")
	if err != nil {
		t.Fatal(err)
	}
	if got.Salt != first.Salt || got.CT != first.CT || got.Iterations != 310000 || got.UpdatedAt == 0 {
		t.Fatalf("копия прочиталась неверно: %+v", got)
	}
	second := KeyBackup{Salt: "salt-2", IV: "iv-2", CT: "ct-2", Iterations: 600000}
	if err := store.PutKeyBackup(user, "active", second); err != nil {
		t.Fatal(err)
	}
	got, err = store.KeyBackup(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.CT != "ct-2" || got.Iterations != 600000 {
		t.Fatalf("копия не обновилась: %+v", got)
	}
}

func TestResetRetainsBackupUntilRewrappedByLoggedInDevice(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUserWithEmail("recovery", "initial", "Recovery", "#0090ff", "recovery@example.test", "recovery@example.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("old", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	before := KeyBackup{Salt: "salt", IV: "iv", CT: "original", Iterations: 310000}
	if err := st.PutKeyBackup(user, "old", before); err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteEmailPasswordReset(user, "new", 0); err != nil {
		t.Fatal(err)
	}
	backup, err := st.KeyBackup(user.ID)
	if err != nil || !backup.NeedsRewrap || backup.CT != before.CT {
		t.Fatalf("reset dropped or replaced the original backup: %v %v", backup, err)
	}
	if err := st.PutKeyBackup(user, "old", before); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked session: %v", err)
	}
	fresh, err := st.UserByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("fresh", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.KeyBackupForSession(user, "old"); !errors.Is(err, ErrCredentialsChanged) {
		t.Fatalf("read from revoked session: %v", err)
	}
	if _, err := st.KeyBackupForSession(user, "fresh"); !errors.Is(err, ErrCredentialsChanged) {
		t.Fatalf("read with obsolete credentials: %v", err)
	}
	backup.CT = "rewrapped"
	if err := st.PutKeyBackup(fresh, "fresh", *backup); err != nil {
		t.Fatal(err)
	}
	saved, err := st.KeyBackup(user.ID)
	if err != nil || saved.NeedsRewrap || saved.CT != "rewrapped" {
		t.Fatalf("rewrap: %v %v", saved, err)
	}
}

func TestInterruptedLegacyPasswordChangePreservesRecoverableCopy(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("oldclient", "initial", "Legacy", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("legacy", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	before := KeyBackup{Salt: "salt", IV: "iv", CT: "original", Iterations: 310000}
	if err := st.PutKeyBackup(user, "legacy", before); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangePasswordAndRevokeOtherSessions(user, "legacy", "next", nil); err != nil {
		t.Fatal(err)
	}
	backup, err := st.KeyBackup(user.ID)
	if err != nil || backup.CT != before.CT || !backup.NeedsRewrap {
		t.Fatalf("interrupted old client password change: %v %v", backup, err)
	}
}
