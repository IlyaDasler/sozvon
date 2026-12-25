package store

import (
	"errors"
	"testing"
	"time"
)

func TestAccountSoftDeleteRestoreAndPurge(t *testing.T) {
	store := newStore(t)
	user, err := store.CreateUser("deleteme", "scrypt$x$y", "Удалить", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	if err := store.SoftDeleteUser(user.ID, now); err != nil {
		t.Fatal(err)
	}
	got, err := store.UserByID(user.ID)
	if err != nil || got.DeletedAt != now {
		t.Fatalf("soft delete: %+v %v", got, err)
	}
	if err := store.RestoreUser(user.ID); err != nil {
		t.Fatal(err)
	}
	got, _ = store.UserByID(user.ID)
	if got.DeletedAt != 0 {
		t.Fatal("restore не сбросил deleted_at")
	}
	if err := store.SoftDeleteUser(user.ID, now-31*86400); err != nil {
		t.Fatal(err)
	}
	n, err := store.PurgeDeletedUsers(now - 30*86400)
	if err != nil || n != 1 {
		t.Fatalf("purge n=%d err=%v", n, err)
	}
	if _, err := store.UserByID(user.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("аккаунт не удалён: %v", err)
	}
}

func TestIdentityCannotBeMovedToAnotherUser(t *testing.T) {
	store := newStore(t)
	first, err := store.CreateUser("identity-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.CreateUser("identity-contender", "hash", "Contender", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AddIdentity("yandex", "provider-account", first.ID, "owner@example.com"); err != nil {
		t.Fatal(err)
	}
	if err := store.AddIdentity("yandex", "provider-account", second.ID, "contender@example.com"); !errors.Is(err, ErrIdentityTaken) {
		t.Fatalf("identity move error = %v, want ErrIdentityTaken", err)
	}
	userID, _, exists, err := store.FindIdentity("yandex", "provider-account")
	if err != nil || !exists || userID != first.ID {
		t.Fatalf("identity owner changed: user=%d exists=%v err=%v", userID, exists, err)
	}
}

func TestOAuthUserAndIdentityCreationRollBackTogether(t *testing.T) {
	store := newStore(t)
	if _, err := store.db.Exec(`CREATE TRIGGER reject_new_identity BEFORE INSERT ON identities
		BEGIN SELECT RAISE(FAIL, 'simulated identity persistence failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateUserWithIdentity("oauth-atomic", "OAuth Atomic", "#0090ff", "yandex", "provider-account", "test@example.com"); err == nil {
		t.Fatal("expected identity persistence failure")
	}
	if _, err := store.UserByUsername("oauth-atomic"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("orphan user persisted after identity failure: %v", err)
	}
}

func TestOAuthSessionRequiresCurrentLink(t *testing.T) {
	st := newStore(t)
	user, err := st.CreateUser("linked", "hash", "Linked", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err = st.CreateSession("active", user.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if err = st.LinkIdentity(user, "expired", "yandex", "first", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired session: %v", err)
	}
	if err = st.LinkIdentity(user, "active", "yandex", "first", ""); err != nil {
		t.Fatal(err)
	}
	if err = st.LinkIdentity(user, "active", "yandex", "second", ""); !errors.Is(err, ErrIdentityTaken) {
		t.Fatalf("replaced provider account: %v", err)
	}
	identity := &LoginIdentity{Provider: "yandex", ProviderID: "first"}
	if _, err = st.CreateLoginSession("initial", user, "desktop", "device", false, identity); err != nil {
		t.Fatal(err)
	}
	if err = st.DeleteIdentity(user.ID, "yandex"); err != nil {
		t.Fatal(err)
	}
	if _, err = st.CreateLoginSession("late", user, "desktop", "device", false, identity); !errors.Is(err, ErrCredentialsChanged) {
		t.Fatalf("stale authorization: %v", err)
	}
	if _, err = st.SessionByID("initial"); err != nil {
		t.Fatal("valid session replaced by interrupted login", err)
	}
}
