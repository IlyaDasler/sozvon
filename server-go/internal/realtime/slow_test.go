package realtime

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// Block exactly one upgraded connection after the handshake, independent of OS
// buffer sizes. Close must interrupt a pending write just like a real socket.
type stalledSocket struct {
	net.Conn
	started chan struct{}
	closed  chan struct{}
	once    sync.Once
}

func (s *stalledSocket) Write(body []byte) (int, error) {
	select {
	case <-s.started:
	default:
		close(s.started)
	}
	<-s.closed
	return 0, net.ErrClosed
}

func (s *stalledSocket) Close() error {
	s.once.Do(func() { close(s.closed) })
	return s.Conn.Close()
}

type testListener struct {
	net.Listener
	first bool
	slow  chan *stalledSocket
}

func (l *testListener) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if err != nil || l.first {
		return conn, err
	}
	l.first = true
	socket := &stalledSocket{Conn: conn, started: make(chan struct{}), closed: make(chan struct{})}
	l.slow <- socket
	return &handshakeSocket{stalledSocket: socket}, nil
}

// The HTTP upgrade response must go out before the write stall starts.
type handshakeSocket struct {
	*stalledSocket
	upgraded bool
}

func (s *handshakeSocket) Write(body []byte) (int, error) {
	if !s.upgraded {
		s.upgraded = true
		return s.Conn.Write(body)
	}
	return s.stalledSocket.Write(body)
}

func slowAndFast(t *testing.T) (*Hub, *stalledSocket, *websocket.Conn) {
	t.Helper()
	hub := NewHub()
	upgraded := make(chan *websocket.Conn, 1)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		upgraded <- ws
	}))
	listener := &testListener{Listener: server.Listener, slow: make(chan *stalledSocket, 1)}
	server.Listener = listener
	server.Start()
	t.Cleanup(server.Close)
	var fast *websocket.Conn
	for _, id := range []int64{1, 2} {
		client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		socket := <-upgraded
		t.Cleanup(func() { socket.Close(); client.Close() })
		hub.Add(NewConn(id, "desktop", socket))
		fast = client
	}
	return hub, <-listener.slow, fast
}

func TestStalledDeviceResyncsWhenQueueIsFull(t *testing.T) {
	for _, tc := range []struct {
		name  string
		body  string
		count int
	}{
		{"events", "0", maxQueuedEvents},
		{"bytes", strings.Repeat("a", maxQueuedBytes/2-2), 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub, slow, _ := slowAndFast(t)
			hub.Send(1, "start")
			select {
			case <-slow.started:
			case <-time.After(2 * time.Second):
				t.Fatal("writer didn't start")
			}
			for range tc.count {
				hub.Send(1, tc.body)
			}
			select {
			case <-slow.closed:
				t.Fatal("premature disconnect")
			default:
			}
			hub.Send(1, "overflow")
			select {
			case <-slow.closed:
			case <-time.After(2 * time.Second):
				t.Fatal("queue overflow failed to disconnect")
			}
		})
	}
}

func TestSlowDeviceDoesNotBlockRoomOrSessionRevocation(t *testing.T) {
	hub, slow, fast := slowAndFast(t)
	go hub.SendMany([]int64{1, 2}, "first")
	select {
	case <-slow.started:
	case <-time.After(2 * time.Second):
		t.Fatal("no write to first device")
	}
	if err := fast.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var message string
	if err := fast.ReadJSON(&message); err != nil || message != "first" {
		t.Fatalf("healthy device waited for stalled client: %q, %v", message, err)
	}
	for i := range 128 {
		hub.SendMany([]int64{1, 2}, i)
	}
	for i := range 128 {
		var seq int
		if err := fast.ReadJSON(&seq); err != nil || seq != i {
			t.Fatalf("event %d received %d, %v", i, seq, err)
		}
	}
	go hub.CloseSession(1, "desktop")
	select {
	case <-slow.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("session revocation waited for socket writer")
	}
	if hub.IsOnline(1) || !hub.IsOnline(2) {
		t.Fatal("unexpected session state")
	}
}
