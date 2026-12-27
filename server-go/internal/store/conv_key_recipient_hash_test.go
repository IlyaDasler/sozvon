package store

import (
	"strconv"
	"testing"
)

func largeKeyRoom(t testing.TB) (*Store, []int64) {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if err := s.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1200)
        INSERT INTO users (id, username, password_hash, display_name, avatar_color, created_at, public_key)
        SELECT i, 'test'||i, 'hash', 'name', '#0090ff', 1, 'fixture'||i FROM n`); err != nil {
		t.Fatal(err)
	}
	ids := make([]int64, 1200)
	for i := range ids {
		ids[i] = int64(i + 1)
	}
	return s, ids
}

func TestConvPublicKeysLargeRoom(t *testing.T) {
	s, ids := largeKeyRoom(t)
	if err := s.SetPublicKey(777, ""); err != nil {
		t.Fatal(err)
	}
	keys, err := s.ConvPublicKeys(ids[1:])
	if err != nil || len(keys) != 1199 {
		t.Fatalf("recipients: %d, err=%v", len(keys), err)
	}
	if _, ok := keys[1]; ok {
		t.Fatal("included a nonmember")
	}
	for _, id := range ids[1:] {
		expected := "fixture" + strconv.FormatInt(id, 10)
		if id == 777 {
			expected = ""
		}
		if got, ok := keys[id]; !ok || got != expected {
			t.Fatalf("wrong recipient %d", id)
		}
	}
}

func BenchmarkConvPublicKeys(b *testing.B) {
	s, ids := largeKeyRoom(b)
	b.Run("individual", func(b *testing.B) {
		for b.Loop() {
			for _, id := range ids {
				if _, err := s.UserByID(id); err != nil {
					b.Fatal(err)
				}
			}
		}
	})
	b.Run("batch", func(b *testing.B) {
		for b.Loop() {
			keys, err := s.ConvPublicKeys(ids)
			if err != nil || len(keys) != len(ids) {
				b.Fatal("missing recipient", err)
			}
		}
	})
}

func TestAddConvKeysKeepsSameRecipientKeyImmutableButRefreshesChangedIdentity(t *testing.T) {
	st := newStore(t)
	conv := "room:77"

	if _, err := st.AddConvKeys(conv, 1, 10, map[int64]string{10: "owner-envelope", 11: "member-envelope"}, map[int64]string{10: "identity-a", 11: "identity-b"}); err != nil {
		t.Fatal(err)
	}
	// A competing rotation may offer a different random key at the same epoch.
	// Same identity fingerprints must keep the first accepted envelopes.
	if _, err := st.AddConvKeys(conv, 1, 11, map[int64]string{10: "competing-owner", 11: "competing-member", 12: "new-member"}, map[int64]string{10: "identity-a", 11: "identity-b", 12: "identity-c"}); err != nil {
		t.Fatal(err)
	}
	for userID, want := range map[int64]string{10: "owner-envelope", 11: "member-envelope", 12: "new-member"} {
		got, err := st.ConvKeyMine(conv, userID, 1)
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("user %d envelope = %q, want %q", userID, got, want)
		}
	}

	changed, err := st.AddConvKeys(conv, 1, 11, map[int64]string{10: "retry", 11: "retry"}, map[int64]string{10: "identity-a", 11: "identity-b"})
	if err != nil || changed {
		t.Fatalf("duplicate envelopes triggered a notification: changed=%v err=%v", changed, err)
	}

	// A real public-key change gets a new fingerprint, so the existing key can
	// be resealed for that identity without allowing same-key races to clobber it.
	if changed, err := st.AddConvKeys(conv, 1, 10, map[int64]string{11: "member-resealed"}, map[int64]string{11: "identity-b-rotated"}); err != nil || !changed {
		t.Fatalf("expected notification after identity change: changed=%v err=%v", changed, err)
	}
	got, err := st.ConvKeyMine(conv, 11, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got != "member-resealed" {
		t.Fatalf("rotated identity envelope = %q, want member-resealed", got)
	}
	keyHash, err := st.ConvKeyRecipientHash(conv, 11, 1)
	if err != nil {
		t.Fatal(err)
	}
	if keyHash != "identity-b-rotated" {
		t.Fatalf("stored recipient hash = %q, want rotated fingerprint", keyHash)
	}
}
