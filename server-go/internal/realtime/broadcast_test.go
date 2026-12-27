package realtime

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type countedUpdate struct{ encoded int }

func (m *countedUpdate) MarshalJSON() ([]byte, error) {
	m.encoded++
	return []byte(`{"type":"room:updated"}`), nil
}

func TestSendManyEncodesOnceAndOnlySendsToSelectedAccounts(t *testing.T) {
	hub := NewHub()
	connections := make(chan *websocket.Conn, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		connections <- ws
	}))
	defer server.Close()
	connect := func(id int64) *websocket.Conn {
		t.Helper()
		client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		socket := <-connections
		t.Cleanup(func() { client.Close(); socket.Close() })
		hub.Add(NewConn(id, "test", socket))
		return client
	}
	clients := []*websocket.Conn{connect(1), connect(1), connect(2), connect(3)}
	update := new(countedUpdate)
	hub.SendMany([]int64{4}, update)
	if update.encoded != 0 {
		t.Fatal("encoded an update with no live recipients")
	}
	hub.SendMany([]int64{1, 2, 4}, update)
	if update.encoded != 1 {
		t.Fatalf("encoded %d times", update.encoded)
	}
	// A marker makes duplicate delivery and any delivery to the outsider observable
	// without waiting for a negative assertion to time out.
	hub.SendMany([]int64{1, 2, 3}, map[string]string{"type": "marker"})
	for i, client := range clients {
		if err := client.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
			t.Fatal(err)
		}
		expect := func(kind string) {
			t.Helper()
			var msg map[string]string
			if err := client.ReadJSON(&msg); err != nil {
				t.Fatal(err)
			}
			if msg["type"] != kind {
				t.Fatalf("device %d got %q, want %q", i, msg["type"], kind)
			}
		}
		if i < 3 {
			expect("room:updated")
		}
		expect("marker")
	}
}
