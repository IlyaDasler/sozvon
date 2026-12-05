package store

import "testing"

func TestAddConvKeysKeepsSameRecipientKeyImmutableButRefreshesChangedIdentity(t *testing.T) {
	st := newStore(t)
	conv := "room:77"

	if err := st.AddConvKeys(conv, 1, 10, map[int64]string{10: "owner-envelope", 11: "member-envelope"}, map[int64]string{10: "identity-a", 11: "identity-b"}); err != nil {
		t.Fatal(err)
	}
	// A competing rotation may offer a different random key at the same epoch.
	// Same identity fingerprints must keep the first accepted envelopes.
	if err := st.AddConvKeys(conv, 1, 11, map[int64]string{10: "competing-owner", 11: "competing-member", 12: "new-member"}, map[int64]string{10: "identity-a", 11: "identity-b", 12: "identity-c"}); err != nil {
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

	// A real public-key change gets a new fingerprint, so the existing key can
	// be resealed for that identity without allowing same-key races to clobber it.
	if err := st.AddConvKeys(conv, 1, 10, map[int64]string{11: "member-resealed"}, map[int64]string{11: "identity-b-rotated"}); err != nil {
		t.Fatal(err)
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
