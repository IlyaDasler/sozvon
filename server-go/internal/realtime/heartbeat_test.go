package realtime

import (
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestHeartbeatRequiresRepliesAndExtendsLiveConnections(t *testing.T) {
	results := make(chan error, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		defer heartbeat(ws, 50*time.Millisecond, 600*time.Millisecond)()
		_, _, err = ws.ReadMessage()
		results <- err
	}))
	defer server.Close()
	dial := func() *websocket.Conn {
		ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.Close() })
		return ws
	}
	_ = dial() // TCP stays open but this peer never reads or sends pong.
	live := dial()
	liveErr := make(chan error, 1)
	go func() { _, _, err := live.ReadMessage(); liveErr <- err }()
	select {
	case err := <-results:
		var failure net.Error
		if !errors.As(err, &failure) || !failure.Timeout() {
			t.Fatalf("expected read timeout: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("silent device did not time out")
	}
	select {
	case err := <-liveErr:
		t.Fatalf("responsive device lost connection: %v", err)
	case <-time.After(350 * time.Millisecond):
	}
	if err := live.WriteMessage(websocket.TextMessage, []byte("ok")); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-results:
		if err != nil {
			t.Fatalf("live read: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no reply from healthy socket")
	}
}
