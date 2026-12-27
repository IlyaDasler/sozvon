package store

import "testing"

func TestDeleteDMRemovesReactionsAndPinsAtomically(t *testing.T) {
	st := newStore(t)
	alice, err := st.CreateUser("dm-delete-alice", "hash", "Alice", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	bob, err := st.CreateUser("dm-delete-bob", "hash", "Bob", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	message, err := st.InsertDM(alice.ID, bob.ID, "hello", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ToggleReaction("dm", message.ID, bob.ID, "👍"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddPin("dm", bob.ID, message.ID, alice.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteDM(message.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DMByID(message.ID); err == nil {
		t.Fatal("deleted DM still exists")
	}
	for _, table := range []string{"message_reactions", "message_pins"} {
		var count int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE kind='dm' AND message_id=?`, message.ID).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Errorf("%s rows remain for deleted DM: %d", table, count)
		}
	}
}

func TestPurgeUserRemovesOtherUsersDMReferences(t *testing.T) {
	st := newStore(t)
	victim, err := st.CreateUser("dm-purge-victim", "hash", "Victim", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUser("dm-purge-other", "hash", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := st.CreateUser("dm-purge-admin", "hash", "Admin", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	message, err := st.InsertDM(victim.ID, other.ID, "hello", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ToggleReaction("dm", message.ID, other.ID, "👍"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddPin("dm", other.ID, message.ID, other.ID); err != nil {
		t.Fatal(err)
	}
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := purgeUserTx(tx, victim.ID, admin.ID, "test purge"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"messages", "message_reactions", "message_pins"} {
		var count int
		query := "SELECT COUNT(*) FROM " + table + " WHERE "
		if table == "messages" {
			query += "id = ?"
		} else {
			query += "kind = 'dm' AND message_id = ?"
		}
		if err := st.db.QueryRow(query, message.ID).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Errorf("%s rows remain for purged user's DM: %d", table, count)
		}
	}
}
