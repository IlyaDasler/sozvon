package store

import (
	"errors"
	"strconv"
	"testing"
)

func TestSovonHistoryDevices(t *testing.T) {
	s := newStore(t)
	u, err := s.CreateUser("owlhistory", "hash", "Анна", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.SetPublicKey(u.ID, "account"); err != nil {
		t.Fatal(err)
	}
	appendEntry := func(i int, gen int64, key string) (int64, error) {
		return s.AppendSovon(u.ID, "account", gen, key, SovonEntry{ID: strconv.Itoa(i), CT: "encrypted", IV: "nonce"})
	}
	for i := 1; i <= 95; i++ {
		if n, err := appendEntry(i, 1, "key"); err != nil || n != int64(i) {
			t.Fatal(n, err)
		}
	}
	if n, err := appendEntry(1, 1, "key"); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if _, err := appendEntry(96, 1, "other"); !errors.Is(err, ErrHistoryChanged) {
		t.Fatal(err)
	}
	for _, test := range []struct{ user, before, after, first, n int64 }{
		{u.ID, 0, 0, 56, 40}, {u.ID, 56, 0, 16, 40}, {u.ID, 16, 0, 1, 15}, {u.ID, 0, 2, 3, 40}, {u.ID, 0, 93, 94, 2}, {u.ID + 1, 0, 0, 0, 0},
	} {
		p, err := s.SovonPage(test.user, test.before, test.after)
		if err != nil || int64(len(p.Entries)) != test.n || test.n > 0 && p.Entries[0].Seq != test.first {
			t.Fatal(test, p, err)
		}
	}
	if err := s.ClearSovon(u.ID, 1, 94); !errors.Is(err, ErrHistoryChanged) {
		t.Fatal(err)
	}
	if err := s.ClearSovon(u.ID, 1, 95); err != nil {
		t.Fatal(err)
	}
	if _, err := appendEntry(96, 1, "key"); !errors.Is(err, ErrHistoryChanged) {
		t.Fatal(err)
	}
	if n, err := appendEntry(97, 2, "new"); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	p, err := s.SovonPage(u.ID, 0, 0)
	if err != nil || p.Generation != 2 || p.Last != 1 || p.Sealed != "new" {
		t.Fatal(p, err)
	}
}
