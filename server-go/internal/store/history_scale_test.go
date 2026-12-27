package store

import "testing"

func TestLargeHistoryPages(t *testing.T) {
	if testing.Short() {
		t.Skip("large history fixture")
	}
	st := newStore(t)
	alice, err := st.CreateUser("alice", "fixture", "Alice", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	bob, err := st.CreateUser("bob", "fixture", "Bob", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(alice.ID, "History", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	rooms, err := st.RoomsOfHub(hub.ID)
	if err != nil || len(rooms) == 0 {
		t.Fatalf("rooms: %v", err)
	}
	room := rooms[0].ID
	const count = 100000
	const ids = `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < ?) `
	if _, err := st.db.Exec(ids+`INSERT INTO messages(from_id, to_id, text, created_at)
		SELECT CASE WHEN i%2 THEN ? ELSE ? END, CASE WHEN i%2 THEN ? ELSE ? END, 'dm-' || i, i
		FROM seq`, count, alice.ID, bob.ID, bob.ID, alice.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(ids+`INSERT INTO room_messages(room_id, from_id, text, created_at)
		SELECT ?, ?, 'room-' || i, i FROM seq`, count, room, alice.ID); err != nil {
		t.Fatal(err)
	}
	// Проверяем стыки страниц в обоих направлениях, в том числе после переподключения.
	before := int64(count + 1)
	for before > 1 {
		dm, err := st.DMHistory(bob.ID, alice.ID, before, 50)
		if err != nil || len(dm) != 50 {
			t.Fatalf("dm before %d: %v, %d rows", before, err, len(dm))
		}
		page, err := st.RoomMessages(room, 50, &before)
		if err != nil || len(page) != 50 {
			t.Fatalf("room before %d: %v, %d rows", before, err, len(page))
		}
		newer, err := st.DMHistoryAfter(alice.ID, bob.ID, before-51, 50)
		if err != nil || len(newer) != 50 {
			t.Fatalf("dm after %d: %v, %d rows", before-51, err, len(newer))
		}
		next, err := st.RoomMessagesAfter(room, before-51, 50)
		if err != nil || len(next) != 50 {
			t.Fatalf("room after %d: %v, %d rows", before-51, err, len(next))
		}
		for i, m := range dm {
			want := before - 50 + int64(i)
			if next[i].ID != want {
				t.Fatalf("room after reconnect expected %d, got %d", want, next[i].ID)
			}
			if newer[i].ID != want {
				t.Fatalf("after reconnect expected %d, got %d", want, newer[i].ID)
			}
			if m.ID != want || page[i].ID != want {
				t.Fatalf("expected %d, dm %d, room %d", want, m.ID, page[i].ID)
			}
		}
		before = page[0].ID
	}
	root := int64(1)
	reply, err := st.CreateRoomMessage(room, bob.ID, "reply", false, &root, nil)
	if err != nil {
		t.Fatal(err)
	}
	last, err := st.CreateRoomMessage(room, alice.ID, "last", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	next, err := st.RoomMessagesAfter(room, count-1, 50)
	if err != nil || len(next) != 2 || next[0].ID != count || next[1].ID != last.ID || last.ID <= reply.ID {
		t.Fatalf("forward paging must skip thread replies: %v, %d rows", err, len(next))
	}
}
