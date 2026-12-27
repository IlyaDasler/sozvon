package realtime

import (
	"time"

	"github.com/gorilla/websocket"
)

// StartHeartbeat must be called before the read loop. A successful ping write
// alone doesn't mean the peer is still reachable. Allow two missed replies.
func StartHeartbeat(ws *websocket.Conn) func() {
	return heartbeat(ws, 30*time.Second, 75*time.Second)
}

func heartbeat(ws *websocket.Conn, interval, timeout time.Duration) func() {
	extend := func(string) error {
		return ws.SetReadDeadline(time.Now().Add(timeout))
	}
	if err := extend(""); err != nil {
		_ = ws.Close()
		return func() {}
	}
	ws.SetPongHandler(extend)
	done := make(chan struct{})
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				if err := ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)); err != nil {
					_ = ws.Close()
					return
				}
			}
		}
	}()
	return func() { close(done) }
}
