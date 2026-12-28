package store

import "testing"

func TestAccountTour(t *testing.T) {
	s := newStore(t)
	for _, name := range []string{"owlfirst", "owlsecond"} {
		u, err := s.CreateUser(name, "hash", name, "#123456")
		if err != nil {
			t.Fatal(err)
		}
		if name == "owlfirst" {
			if err := s.SetSovonCloud(u.ID, true); err != nil {
				t.Fatal(err)
			}
		}
		for _, want := range []bool{true, false} {
			first, err := s.ClaimSovonTour(u.ID)
			if err != nil || first != want {
				t.Fatal(first, err)
			}
			on, err := s.SovonCloud(u.ID)
			if err != nil || on != (name == "owlfirst") {
				t.Fatal("dialog preference changed", err)
			}
			if err := s.SetSovonCloud(u.ID, on); err != nil {
				t.Fatal(err)
			}
		}
	}
}
