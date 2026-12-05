package store

import (
	"errors"
	"testing"
)

func TestDeleteRoomThreadRootDeletesThreadAndDependencies(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("thread-delete-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "thread delete", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "chat", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	root, err := st.CreateRoomMessage(room.ID, owner.ID, "root", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	firstReply, err := st.CreateRoomMessage(room.ID, owner.ID, "first reply", false, &root.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	secondReply, err := st.CreateRoomMessage(room.ID, owner.ID, "second reply", false, &root.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{root.ID, firstReply.ID, secondReply.ID} {
		if _, err := st.ToggleReaction("room", id, owner.ID, "👍"); err != nil {
			t.Fatal(err)
		}
		if err := st.AddPin("room", room.ID, id, owner.ID); err != nil {
			t.Fatal(err)
		}
	}

	if err := st.DeleteMessage(root.ID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{root.ID, firstReply.ID, secondReply.ID} {
		if _, err := st.RoomMessageByID(id); !errors.Is(err, ErrNotFound) {
			t.Errorf("message %d remains after deleting thread root: err=%v", id, err)
		}
		var reactions, pins int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM message_reactions WHERE kind='room' AND message_id=?`, id).Scan(&reactions); err != nil {
			t.Fatal(err)
		}
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM message_pins WHERE kind='room' AND message_id=?`, id).Scan(&pins); err != nil {
			t.Fatal(err)
		}
		if reactions != 0 || pins != 0 {
			t.Errorf("dependent rows remain for message %d: reactions=%d pins=%d", id, reactions, pins)
		}
	}
}

func TestDeleteRoomThreadReplyDoesNotDeleteSiblingOrRoot(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("thread-reply-delete-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "thread reply delete", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "chat", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	root, err := st.CreateRoomMessage(room.ID, owner.ID, "root", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	firstReply, err := st.CreateRoomMessage(room.ID, owner.ID, "first reply", false, &root.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	secondReply, err := st.CreateRoomMessage(room.ID, owner.ID, "second reply", false, &root.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMessage(firstReply.ID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{root.ID, secondReply.ID} {
		if _, err := st.RoomMessageByID(id); err != nil {
			t.Errorf("message %d should remain: %v", id, err)
		}
	}
	if _, err := st.RoomMessageByID(firstReply.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted reply remains: %v", err)
	}
}
