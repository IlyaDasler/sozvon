package store

import (
	"sync"
	"testing"
)

func TestReactionsForScopesQueryToRequestedMessages(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("reaction-reader", "", "Reader", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{10, 20} {
		if _, err := st.db.Exec(`INSERT INTO message_reactions(kind, message_id, user_id, emoji, created_at) VALUES ('room', ?, ?, '👍', ?)`, id, user.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	got, err := st.ReactionsFor("room", []int64{20}, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || len(got[20]) != 1 || got[20][0]["count"] != int64(1) {
		t.Fatalf("unexpected scoped reactions: %#v", got)
	}
}

func TestConcurrentReactionTogglesAreLinearized(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("reaction-racer", "", "Racer", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for round := 0; round < 25; round++ {
		var wg sync.WaitGroup
		errs := make(chan error, 2)
		for range 2 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err := st.ToggleReaction("room", 42, user.ID, "🔥")
				errs <- err
			}()
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			if err != nil {
				t.Fatalf("round %d concurrent toggle failed: %v", round, err)
			}
		}
		reactions, err := st.ReactionUsers("room", 42)
		if err != nil {
			t.Fatal(err)
		}
		if len(reactions) != 0 {
			t.Fatalf("round %d: two concurrent toggles should cancel out, got %#v", round, reactions)
		}
	}
}
