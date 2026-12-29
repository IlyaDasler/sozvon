package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestRoomOrderHiddenSlots(t *testing.T) {
	rooms := []*store.RoomRow{
		{ID: 1, Kind: "voice"},
		{ID: 2, Kind: "voice", Private: true},
		{ID: 3, Kind: "text"},
		{ID: 4, Kind: "voice", Private: true, Members: []store.RoomMember{{User: &store.User{ID: 10}}}},
	}
	got := roomOrderWithHidden(rooms, 10, "voice", []int64{4, 1})
	if !reflect.DeepEqual(got, []int64{4, 2, 1}) || visibleForOrder(rooms[1], 10) {
		t.Fatal(got)
	}
	if roomOrderWithHidden(rooms, 10, "voice", []int64{4}) != nil {
		t.Fatal("incomplete order accepted")
	}
}

func TestHubLayoutOwnDevices(t *testing.T) {
	dir := t.TempDir()
	open := func() *store.Store {
		db, err := store.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Migrate(); err != nil {
			t.Fatal(err)
		}
		return db
	}
	a := &server{hub: realtime.NewHub(), store: open()}
	t.Cleanup(func() { a.store.Close() })
	user := func(name string) *store.User {
		u, err := a.store.CreateUser(name, "hash", name, "#123456")
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	owner, other := user("owner"), user("other")
	hub := func(u *store.User, name string) int64 {
		h, err := a.store.CreateHub(u.ID, name, "#654321")
		if err != nil {
			t.Fatal(err)
		}
		return h.ID
	}
	x, y, z, foreign := hub(owner, "A"), hub(owner, "B"), hub(owner, "C"), hub(other, "D")
	connect := callDevices(t, a)
	desktop, laptop, outsider := connect(owner.ID, "desktop"), connect(owner.ID, "laptop"), connect(other.ID, "other")
	request := func(u *store.User, method, query, body string, status int) map[string]any {
		t.Helper()
		r := httptest.NewRequest(method, "/me/hub-layout"+query, strings.NewReader(body))
		w := httptest.NewRecorder()
		a.hubLayout(w, r.WithContext(context.WithValue(r.Context(), userKey, u)))
		if w.Code != status || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("status %d, body %s", w.Code, w.Body)
		}
		var data map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	empty := request(owner, "GET", "", "", 200)
	if empty["revision"] != float64(0) || empty["layout"] != nil {
		t.Fatal(empty)
	}
	first := fmt.Sprintf(`{"items":[%d,{"folder":"f1","name":"Работа","collapsed":true,"color":"#abcd01","hubs":[%d,%d]}],"pins":[%d]}`, z, y, x, x)
	second := fmt.Sprintf(`{"items":[%d,%d,%d],"pins":[]}`, y, z, x)
	for i, body := range []string{first, second} {
		query := ""
		if i == 0 {
			query = "?initial=1"
		}
		got := request(owner, "PUT", query, body, 200)
		var want map[string]any
		if err := json.Unmarshal([]byte(body), &want); err != nil {
			t.Fatal(err)
		}
		if got["revision"] != float64(i+1) || !reflect.DeepEqual(got["layout"], want) {
			t.Fatal(got)
		}
		if stale := request(owner, "PUT", "?initial=1", first, 200); !reflect.DeepEqual(stale, got) {
			t.Fatalf("late migration overwrote order: %v", stale)
		}
		for _, device := range []callDevice{desktop, laptop} {
			events := device.events(t)
			if len(events) != 1 || events[0]["type"] != "hub:layout" || !reflect.DeepEqual(events[0]["data"], got) {
				t.Fatalf("device %s got %v", device.SID, events)
			}
		}
		if len(outsider.events(t)) != 0 || !reflect.DeepEqual(request(other, "GET", "", "", 200), empty) {
			t.Fatal("account layout leaked")
		}
	}
	for _, invalid := range []string{
		"{}", first + "{}",
		fmt.Sprintf(`{"items":[%d],"pins":[]}`, foreign),
		fmt.Sprintf(`{"items":[%d,%d],"pins":[]}`, x, x),
		fmt.Sprintf(`{"items":[%d],"pins":[%d]}`, x, y),
		fmt.Sprintf(`{"items":[%d],"pins":[%d,%d]}`, x, x, x),
		fmt.Sprintf(`{"items":[{"folder":"group","hubs":[%d,%d],"color":"url(x)"}],"pins":[]}`, x, y),
	} {
		request(owner, "PUT", "", invalid, 400)
	}
	if len(laptop.events(t)) != 0 {
		t.Fatal("invalid update broadcast")
	}
	last := request(owner, "GET", "", "", 200)
	if err := a.store.Close(); err != nil {
		t.Fatal(err)
	}
	a.store = open()
	if last["revision"] != float64(2) || !reflect.DeepEqual(request(owner, "GET", "", "", 200), last) {
		t.Fatal("layout did not survive restart")
	}
}
