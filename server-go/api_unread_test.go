package main

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestUnreadReturnsErrorWhenDirectMessageUnreadQueryFails(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("unread-error", "hash", "Unread Error", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "sozvon.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DROP TABLE messages`); err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	app := &server{store: st, hub: realtime.NewHub()}
	request := httptest.NewRequest(http.MethodGet, "/api/unread", nil)
	request = request.WithContext(context.WithValue(request.Context(), userKey, owner))
	recorder := httptest.NewRecorder()
	app.unread(recorder, request)
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("ошибка личных непрочитанных скрыта: код %d, тело %s", recorder.Code, recorder.Body.String())
	}
}

// POST /read для комнаты должен отмечать и ответы в тредах: иначе после перезапуска
// клиента счётчик непрочитанного возвращается (баг из QA 3.4.6).
func TestReadConvCoversThreadReplies(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("owner", "hash", "Владелец", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Канал", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUser("other", "hash", "Другой", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, other.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddMemberToHubRooms(hub.ID, other.ID); err != nil {
		t.Fatal(err)
	}
	rooms, err := st.RoomsOf(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	var roomID int64
	for _, room := range rooms {
		if room.Kind == "text" {
			roomID = room.ID
		}
	}
	if roomID == 0 {
		t.Fatal("нет текстовой комнаты")
	}
	root, err := st.CreateRoomMessage(roomID, other.ID, "корень", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	reply, err := st.CreateRoomMessage(roomID, other.ID, "ответ в треде", false, &root.ID, nil)
	if err != nil {
		t.Fatal(err)
	}

	app := &server{store: st, hub: realtime.NewHub()}
	// A delayed read of the root must not clear the reply that followed it.
	request := httptest.NewRequest(http.MethodPost, "/api/read", strings.NewReader(fmt.Sprintf(`{"conv":"room:%d","lastId":%d}`, roomID, root.ID)))
	request = request.WithContext(context.WithValue(request.Context(), userKey, owner))
	partial := httptest.NewRecorder()
	app.readConv(partial, request)
	if got, err := st.UnreadRooms(owner.ID); err != nil || partial.Code != http.StatusOK || len(got) != 1 || got[0]["lastId"] != reply.ID || got[0]["count"] != int64(1) {
		t.Fatalf("new reply lost: %v %v", got, err)
	}
	app.handleRead(owner, map[string]any{"roomId": float64(roomID), "lastId": float64(reply.ID + 100)})
	if got, err := st.UnreadRooms(owner.ID); err != nil || len(got) != 1 {
		t.Fatalf("invalid read changed counter: %v %v", got, err)
	}
	request = httptest.NewRequest(http.MethodPost, "/api/read", strings.NewReader(fmt.Sprintf(`{"conv":"room:%d"}`, roomID)))
	request = request.WithContext(context.WithValue(request.Context(), userKey, owner))
	recorder := httptest.NewRecorder()
	app.readConv(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("код %d: %s", recorder.Code, recorder.Body.String())
	}

	unread, err := st.UnreadRooms(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(unread) != 0 {
		t.Fatalf("после прочтения осталось: %v", unread)
	}
	newest, err := st.RoomNewestMessageID(roomID)
	if err != nil {
		t.Fatal(err)
	}
	if newest != reply.ID {
		t.Fatalf("самый новый id %d, ждали ответ %d", newest, reply.ID)
	}
}
