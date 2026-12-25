package store

import (
	"errors"
	"testing"
)

func TestChangeEmailAndFirstPasswordAreAtomic(t *testing.T) {
	st := newStore(t)
	u, err := st.CreateUser("email-change", "", "Аня", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("active", u.ID, "desktop"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateUserWithEmail("taken", "hash", "Друг", "#0090ff", "taken@example.com", "taken@example.com"); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangeEmail(u, "active", "taken@example.com", "first"); err == nil {
		t.Fatal("duplicate address accepted")
	}
	got, err := st.UserByID(u.ID)
	if err != nil || got.Email != "" || got.PasswordHash != "" {
		t.Fatal("failed link changed credentials")
	}
	if err := st.ChangeEmail(u, "expired", "a@example.com", "first"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired session: %v", err)
	}
	if err := st.ChangeEmail(u, "active", "a@example.com", "first"); err != nil {
		t.Fatal(err)
	}
	got, err = st.UserByID(u.ID)
	if err != nil || got.Email != "a@example.com" || got.PasswordHash != "first" {
		t.Fatal("missing email or password")
	}
	if err := st.ChangeEmail(u, "active", "b@example.com", "other"); !errors.Is(err, ErrCredentialsChanged) {
		t.Fatalf("late link: %v", err)
	}
	if err := st.ChangeEmail(got, "active", "", ""); err != nil {
		t.Fatal(err)
	}
	if err := st.ChangeEmail(got, "active", "c@example.com", ""); !errors.Is(err, ErrCredentialsChanged) {
		t.Fatalf("late relink: %v", err)
	}
	got, err = st.UserByID(u.ID)
	if err != nil || got.Email != "" || got.PasswordHash != "first" {
		t.Fatal("unlink changed password or retained address")
	}
}
