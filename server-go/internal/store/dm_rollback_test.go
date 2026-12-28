package store

import "testing"

func TestInsertDMOnceRollsBackUnreadableMessage(t *testing.T) {
	s := newStore(t)
	a, err := s.CreateUser("dm-sender", "hash", "Alice", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.CreateUser("dm-recipient", "hash", "Bob", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	// Legacy Node tables let the INSERT succeed but lack a column read by scanDM.
	if _, err := s.db.Exec("ALTER TABLE messages DROP COLUMN mention_all"); err != nil {
		t.Fatal(err)
	}
	const sendID = "7da835ca-c8cb-46ff-9ab9-4619aeb0d7b1"
	send := func() (*DMMessage, bool, error) {
		return s.InsertDMOnce(a.ID, b.ID, "hello", "[]", "", "", nil, sendID)
	}
	m, created, err := send()
	if err == nil {
		t.Fatal("expected readback failure")
	}
	var count int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM messages").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 || m != nil || created {
		t.Fatalf("failed send left %d rows, message returned=%t, created=%t", count, m != nil, created)
	}
	if _, err := s.db.Exec("ALTER TABLE messages ADD COLUMN mention_all INTEGER NOT NULL DEFAULT 0"); err != nil {
		t.Fatal(err)
	}
	first, created, err := send()
	if err != nil || !created || first == nil {
		t.Fatalf("retry after repair must create the message: %v", err)
	}
	retry, created, err := send()
	if err != nil || created || retry == nil || retry.ID != first.ID {
		t.Fatalf("retry after commit must return the original message: %v", err)
	}
}
