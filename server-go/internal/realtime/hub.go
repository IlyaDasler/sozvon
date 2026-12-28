package realtime

import (
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

// Hub — кто сейчас онлайн. У человека может быть несколько клиентов (устройств).
type Hub struct {
	mu    sync.Mutex
	users map[int64]map[*Conn]struct{}
}

var nextConnection atomic.Uint64

type Conn struct {
	generation  uint64
	UserID      int64
	SID         string
	idle        bool // accessed under Hub.mu
	lastRevoked bool // pending offline notification, also under Hub.mu
	ws          *websocket.Conn
	// mu protects the queue only. No network operation holds it.
	mu          sync.Mutex
	pending     [][]byte
	queuedBytes int
	writing     bool
	closed      bool
}

func NewHub() *Hub {
	return &Hub{users: map[int64]map[*Conn]struct{}{}}
}

func (h *Hub) Add(conn *Conn) (first bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	set, exists := h.users[conn.UserID]
	if !exists {
		set = map[*Conn]struct{}{}
		h.users[conn.UserID] = set
	}
	set[conn] = struct{}{}
	return !exists
}

func (h *Hub) Remove(conn *Conn) (last bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	set := h.users[conn.UserID]
	if conn.lastRevoked {
		conn.lastRevoked = false
		return len(set) == 0
	}
	if _, exists := set[conn]; !exists {
		return false
	}
	delete(set, conn)
	if len(set) == 0 {
		delete(h.users, conn.UserID)
		return true
	}
	return false
}

func (h *Hub) IsOnline(userID int64) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.users[userID]) > 0
}

// SetIdle records one live connection's activity. A single device must not
// mark a user idle while another connected device is active.
func (h *Hub) SetIdle(conn *Conn, idle bool) {
	if h == nil || conn == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	set := h.users[conn.UserID]
	if _, exists := set[conn]; !exists || len(set) == 0 {
		return
	}
	conn.idle = idle
}

// Activity reports whether an account has live connections and whether any
// of them is active. The account is considered idle only when all are idle.
func (h *Hub) Activity(userID int64) (connected, active bool) {
	if h == nil {
		return false, false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	set := h.users[userID]
	for conn := range set {
		connected = true
		if !conn.idle {
			active = true
		}
	}
	return connected, active
}

func (h *Hub) Send(userID int64, message any) {
	h.SendMany([]int64{userID}, message)
}

// SendMany encodes a shared update once. Take a snapshot of the recipients
// without holding the hub lock during JSON encoding or network writes.
func (h *Hub) SendMany(ids []int64, message any) {
	h.mu.Lock()
	var targets []*Conn
	for _, id := range ids {
		for c := range h.users[id] {
			targets = append(targets, c)
		}
	}
	h.mu.Unlock()
	if len(targets) == 0 {
		return
	}
	body, err := json.Marshal(message)
	if err != nil {
		return
	}
	for _, c := range targets {
		c.sendJSON(body)
	}
}

// SendExcept — всем живым соединениям пользователя, кроме одного.
// Нужно для звонка: ответившее устройство не должно получить «answered elsewhere»,
// а остальные устройства обязаны погасить входящий звонок.
func (h *Hub) SendExcept(userID int64, except *Conn, message any) {
	h.mu.Lock()
	set := h.users[userID]
	conns := make([]*Conn, 0, len(set))
	for conn := range set {
		if conn != except {
			conns = append(conns, conn)
		}
	}
	h.mu.Unlock()
	for _, conn := range conns {
		conn.Send(message)
	}
}

func (h *Hub) DropSession(userID int64, sid string) {
	h.mu.Lock()
	set := h.users[userID]
	conns := make([]*Conn, 0, len(set))
	for conn := range set {
		if conn.SID == sid {
			conns = append(conns, conn)
		}
	}
	h.mu.Unlock()
	for _, conn := range conns {
		conn.Close(4401, "session closed")
	}
}

func (c *Conn) Send(message any) {
	if c == nil || c.ws == nil {
		return
	}
	PrepareEvent(message).SendTo(c)
}

// PreparedEvent is immutable. A voice room can encode a validated chunk
// once, before taking its lock, and replay it to newly joined sockets.
type PreparedEvent struct{ body []byte }

func PrepareEvent(message any) PreparedEvent {
	body, _ := json.Marshal(message)
	return PreparedEvent{body}
}

func (event PreparedEvent) SendTo(c *Conn) {
	if len(event.body) > 0 {
		c.sendJSON(event.body)
	}
}

// Allow bursts during reconnect, but never retain an unlimited history for a
// device whose TCP connection has stalled. A single larger event can still be
// written when the queue is empty. Overflow forces a normal client resync.
const (
	maxQueuedEvents = 512
	maxQueuedBytes  = 8 << 20
)

func (c *Conn) sendJSON(body []byte) {
	if c == nil || c.ws == nil {
		return
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	if len(c.pending) >= maxQueuedEvents || (len(c.pending) > 0 && c.queuedBytes+len(body) > maxQueuedBytes) {
		c.mu.Unlock()
		c.CloseRaw()
		return
	}
	if c.writing {
		c.pending = append(c.pending, body)
		c.queuedBytes += len(body)
		c.mu.Unlock()
		return
	}
	c.writing = true
	c.mu.Unlock()
	go c.writeLoop(body)
}

// Exactly one writer per busy connection. All sends use the same FIFO,
// including direct call signals and shared room events.
func (c *Conn) writeLoop(body []byte) {
	for {
		if c.ws.SetWriteDeadline(time.Now().Add(10*time.Second)) != nil ||
			c.ws.WriteMessage(websocket.TextMessage, body) != nil {
			c.CloseRaw()
			return
		}
		c.mu.Lock()
		if len(c.pending) == 0 {
			c.writing = false
			c.mu.Unlock()
			return
		}
		body = c.pending[0]
		c.pending[0] = nil
		c.pending = c.pending[1:]
		c.queuedBytes -= len(body)
		c.mu.Unlock()
	}
}

func (c *Conn) Close(code int, reason string) {
	if c == nil || c.ws == nil {
		return
	}
	_ = c.ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, reason), deadline())
	c.CloseRaw()
}

// Closing the socket interrupts a stalled write, including during revocation.
func (c *Conn) CloseRaw() {
	if c == nil || c.ws == nil {
		return
	}
	c.mu.Lock()
	c.closed = true
	c.pending = nil
	c.queuedBytes = 0
	c.mu.Unlock()
	_ = c.ws.Close()
}

func NewConn(userID int64, sid string, ws *websocket.Conn) *Conn {
	return &Conn{UserID: userID, SID: sid, ws: ws, generation: nextConnection.Add(1)}
}

// Generation orders connections on this server, including when a new socket
// is ready before the previous TCP connection has timed out.
func (c *Conn) Generation() uint64 { return c.generation }

func deadline() time.Time { return time.Now().Add(2 * time.Second) }

// CloseSession — закрыть живые соединения конкретного устройства.
func (h *Hub) CloseSession(userID int64, sid string) {
	h.closeMatching(userID, func(conn *Conn) bool { return conn.SID == sid })
}

// CloseOtherSessions — закрыть все соединения человека, кроме указанного.
func (h *Hub) CloseOtherSessions(userID int64, sid string) {
	h.closeMatching(userID, func(conn *Conn) bool { return conn.SID != sid })
}

// CloseUserSessions immediately drops every live socket for an account whose
// sessions have been revoked or whose access has been suspended.
func (h *Hub) CloseUserSessions(userID int64) {
	if h == nil {
		return
	}
	h.closeMatching(userID, func(*Conn) bool { return true })
}

func (h *Hub) closeMatching(userID int64, match func(*Conn) bool) {
	h.mu.Lock()
	set := h.users[userID]
	var closing []*Conn
	for conn := range set {
		if match(conn) {
			closing = append(closing, conn)
			delete(set, conn)
		}
	}
	if len(set) == 0 && len(closing) > 0 {
		delete(h.users, userID)
		// Stop routing immediately. Let one socket's normal cleanup notify
		// contacts unless a new device has connected in the meantime.
		closing[0].lastRevoked = true
	}
	h.mu.Unlock()
	for _, conn := range closing {
		conn.CloseRaw()
	}
}
