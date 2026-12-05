package store

import (
	"reflect"
	"testing"
)

func TestMessageHistoryPaginationHasNoGapsOrDuplicates(t *testing.T) {
	st := newStore(t)
	first, err := st.CreateUser("history-page-first", "hash", "First", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.CreateUser("history-page-second", "hash", "Second", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(first.ID, "History pages", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, first.ID, "History", "text", false)
	if err != nil {
		t.Fatal(err)
	}

	const count = 137
	wantDM := make([]int64, 0, count)
	wantRoom := make([]int64, 0, count)
	for i := 0; i < count; i++ {
		dm, err := st.InsertDM(first.ID, second.ID, "dm", "", "", "", nil)
		if err != nil {
			t.Fatal(err)
		}
		wantDM = append(wantDM, dm.ID)
		message, err := st.CreateRoomMessage(room.ID, first.ID, "room", false, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		wantRoom = append(wantRoom, message.ID)
	}

	collectPages := func(readPage func(before int64) ([]int64, error)) []int64 {
		t.Helper()
		var got []int64
		var before int64
		for {
			page, err := readPage(before)
			if err != nil {
				t.Fatal(err)
			}
			if len(page) > 50 {
				t.Fatalf("history page has %d messages, max is 50", len(page))
			}
			if len(page) == 0 {
				return got
			}
			for i := 1; i < len(page); i++ {
				if page[i-1] >= page[i] {
					t.Fatalf("page is not strictly chronological: %v", page)
				}
			}
			// The API starts at the newest page; prepend each next older page.
			got = append(page, got...)
			if len(page) < 50 {
				return got
			}
			before = page[0]
		}
	}

	gotDM := collectPages(func(before int64) ([]int64, error) {
		page, err := st.DMHistory(first.ID, second.ID, before, 50)
		ids := make([]int64, len(page))
		for i, message := range page {
			ids[i] = message.ID
		}
		return ids, err
	})
	if !reflect.DeepEqual(gotDM, wantDM) {
		t.Fatalf("DM pagination lost or duplicated messages: got %d IDs, want %d", len(gotDM), len(wantDM))
	}

	gotRoom := collectPages(func(before int64) ([]int64, error) {
		var cursor *int64
		if before != 0 {
			cursor = &before
		}
		page, err := st.RoomMessages(room.ID, 50, cursor)
		ids := make([]int64, len(page))
		for i, message := range page {
			ids[i] = message.ID
		}
		return ids, err
	})
	if !reflect.DeepEqual(gotRoom, wantRoom) {
		t.Fatalf("room pagination lost or duplicated messages: got %d IDs, want %d", len(gotRoom), len(wantRoom))
	}
}
