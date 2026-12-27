package store

import "testing"

func TestDeletingRoomsAndHubsRemovesMessageReferences(t *testing.T) {
	tests := []struct {
		name   string
		remove func(*Store, int64, int64) error
	}{
		{name: "room", remove: func(st *Store, _, roomID int64) error { return st.DeleteRoom(roomID) }},
		{name: "hub", remove: func(st *Store, hubID, _ int64) error { return st.DeleteHub(hubID) }},
		{name: "moderation hub route", remove: func(st *Store, hubID, _ int64) error { return st.DeleteChannel("hub", hubID) }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st := newStore(t)
			owner, err := st.CreateUser("delete-ref-"+tt.name, "hash", "Owner", "#0090ff")
			if err != nil {
				t.Fatal(err)
			}
			hub, err := st.CreateHub(owner.ID, "delete references", "#0090ff")
			if err != nil {
				t.Fatal(err)
			}
			room, err := st.CreateRoom(hub.ID, owner.ID, "chat", "text", false)
			if err != nil {
				t.Fatal(err)
			}
			message, err := st.CreateRoomMessage(room.ID, owner.ID, "message", false, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := st.ToggleReaction("room", message.ID, owner.ID, "👍"); err != nil {
				t.Fatal(err)
			}
			if err := st.AddPin("room", room.ID, message.ID, owner.ID); err != nil {
				t.Fatal(err)
			}
			if err := tt.remove(st, hub.ID, room.ID); err != nil {
				t.Fatal(err)
			}
			for _, table := range []string{"room_messages", "message_reactions", "message_pins"} {
				var count int
				query := "SELECT COUNT(*) FROM " + table + " WHERE "
				if table == "room_messages" {
					query += "id = ?"
				} else {
					query += "kind = 'room' AND message_id = ?"
				}
				if err := st.db.QueryRow(query, message.ID).Scan(&count); err != nil {
					t.Fatal(err)
				}
				if count != 0 {
					t.Errorf("%s rows remain for deleted message: %d", table, count)
				}
			}
		})
	}
}
