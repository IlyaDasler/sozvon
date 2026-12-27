package store

import (
	"sync"
	"testing"
)

func TestMessageRetry(t *testing.T) {
	s := newStore(t)
	user := func(name string) int64 {
		u, err := s.CreateUser(name, "hash", name, "#0090ff")
		if err != nil {
			t.Fatal(err)
		}
		return u.ID
	}
	a, b, c := user("alpha"), user("bravo"), user("charlie")
	const id = "11b9fff3-f59d-4c0a-b067-6c2d8d27cd1c"
	var wg sync.WaitGroup
	type ack struct {
		message int64
		created bool
	}
	acks := make(chan ack, 6)
	for range cap(acks) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m, created, err := s.InsertDMOnce(a, b, "same", "", "", "sealed", nil, id)
			if err != nil {
				t.Error(err)
				return
			}
			acks <- ack{m.ID, created}
		}()
	}
	wg.Wait()
	close(acks)
	var first int64
	var created, total int
	for result := range acks {
		total++
		if first != 0 && result.message != first {
			t.Fatal("duplicate DM")
		}
		first = result.message
		if result.created {
			created++
		}
	}
	if total != cap(acks) || created != 1 {
		t.Fatalf("%d acknowledgements, %d new messages", total, created)
	}
	for _, pair := range [][2]int64{{a, c}, {b, a}, {c, b}} {
		if _, fresh, err := s.InsertDMOnce(pair[0], pair[1], "same", "", "", "", nil, id); err != nil || !fresh {
			t.Fatalf("different participants: %v", err)
		}
	}
	for range 2 {
		if _, fresh, err := s.InsertDMOnce(a, b, "same", "", "", "", nil, ""); err != nil || !fresh {
			t.Fatalf("legacy DM: %v", err)
		}
	}
	if _, err := s.CreateHub(a, "test", "#0090ff"); err != nil {
		t.Fatal(err)
	}
	rooms, err := s.RoomsOf(a)
	if err != nil || len(rooms) < 2 {
		t.Fatalf("rooms: %v", err)
	}
	room := rooms[0].ID
	root, err := s.CreateRoomMessage(room, a, "root", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, thread := range []*int64{nil, &root.ID} {
		sender := a
		if thread != nil {
			sender = b
		}
		m, fresh, err := s.CreateRoomMessageOnce(room, sender, "", false, thread, nil, "", "", "first", id)
		if err != nil || !fresh {
			t.Fatalf("first insert: %v", err)
		}
		retry, fresh, err := s.CreateRoomMessageOnce(room, sender, "", false, thread, nil, "", "", "second", id)
		if err != nil || fresh || retry.ID != m.ID || retry.Enc != "first" {
			t.Fatalf("room retry: %v", err)
		}
	}
	if _, _, err := s.CreateRoomMessageOnce(room, a, "wrong thread", false, &root.ID, nil, "", "", "", id); err == nil {
		t.Fatal("reused an acknowledgement from another thread")
	}
	if _, fresh, err := s.CreateRoomMessageOnce(rooms[1].ID, a, "", false, nil, nil, "", "", "first", id); err != nil || !fresh {
		t.Fatalf("different room: %v", err)
	}
	root, err = s.RoomMessageByID(root.ID)
	if err != nil || root.Replies != 1 {
		t.Fatalf("wrong reply count: %v", err)
	}
}
