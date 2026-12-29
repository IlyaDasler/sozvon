package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

type callDevice struct {
	*realtime.Conn
	ws *websocket.Conn
}

func callDevices(t *testing.T, a *server) func(int64, string) callDevice {
	t.Helper()
	in := make(chan *websocket.Conn, 1)
	ws := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		if c, err := up.Upgrade(w, r, nil); err == nil {
			in <- c
		}
	}))
	t.Cleanup(ws.Close)
	return func(id int64, sid string) callDevice {
		t.Helper()
		client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ws.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		socket := <-in
		t.Cleanup(func() { client.Close(); socket.Close() })
		c := realtime.NewConn(id, sid, socket)
		a.hub.Add(c)
		return callDevice{c, client}
	}
}

// A sentinel in the same FIFO makes the absence of an event deterministic.
func (d callDevice) events(t *testing.T) []map[string]any {
	t.Helper()
	d.Send(map[string]any{"type": "sync"})
	d.ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	var out []map[string]any
	for {
		var m map[string]any
		if err := d.ws.ReadJSON(&m); err != nil {
			t.Fatal(err)
		}
		if m["type"] == "sync" {
			return out
		}
		out = append(out, m)
	}
}

func (d callDevice) expect(t *testing.T, kind, id, reason string) {
	t.Helper()
	got := d.events(t)
	if kind == "" && len(got) == 0 {
		return
	}
	if len(got) != 1 || got[0]["type"] != kind || got[0]["callId"] != id || reason != "" && got[0]["reason"] != reason {
		t.Fatalf("%s: want %s %s %s, got %v", d.SID, kind, id, reason, got)
	}
}

func TestCallDeclineAllRecipientDevices(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Migrate(); err != nil {
		t.Fatal(err)
	}
	user := func(name string) *store.User {
		u, err := db.CreateUser(name, "hash", name, "#123456")
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	caller, recipient := user("caller"), user("recipient")
	if err := db.AcceptFriendRequest(caller.ID, recipient.ID); err != nil {
		t.Fatal(err)
	}
	a := &server{calls: newCallManager(), hub: realtime.NewHub(), store: db}
	connect := callDevices(t, a)
	from, first, second := connect(caller.ID, "caller"), connect(recipient.ID, "desktop"), connect(recipient.ID, "laptop")
	other := connect(99, "other")
	a.calls.create("independent", other.UserID, other.Conn)
	start := func() string {
		t.Helper()
		a.callInvite(from.Conn, caller, map[string]any{"to": float64(recipient.ID)})
		got := from.events(t)
		if len(got) != 1 || got[0]["type"] != "call:ringing" {
			t.Fatalf("expected ringing: %v", got)
		}
		id := got[0]["callId"].(string)
		t.Cleanup(func() { a.endCall(id, "cleanup") })
		first.expect(t, "call:incoming", id, "")
		second.expect(t, "call:incoming", id, "")
		return id
	}
	id := start()
	msg := map[string]any{"callId": id}
	a.callDecline(other.Conn, &store.User{ID: 99}, msg)
	a.callDecline(first.Conn, recipient, msg)
	a.callDecline(second.Conn, recipient, msg)
	from.expect(t, "call:ended", id, "declined")
	for _, d := range []callDevice{second, first} {
		got := d.events(t)
		if len(got) != 1 || got[0]["type"] != "call:ended" || got[0]["callId"] != id || got[0]["reason"] != "answered-elsewhere" || got[0]["decision"] != "declined" {
			t.Fatalf("wrong decline event: %v", got)
		}
	}
	if a.calls.busy(recipient.ID) || a.calls.busy(caller.ID) || !a.calls.busy(other.UserID) {
		t.Fatal("wrong call ended")
	}
	other.expect(t, "", "", "")
	// До принятия hangup с устройства адресата не имеет права завершать
	// чужой вызов. При отмене звонящим обе сессии обязаны замолчать.
	cancelled := start()
	cancel := map[string]any{"callId": cancelled}
	a.callHangup(first.Conn, recipient, cancel)
	for _, d := range []callDevice{from, first, second} {
		d.expect(t, "", "", "")
	}
	a.callHangup(from.Conn, caller, cancel)
	a.callAccept(second.Conn, recipient, cancel)
	a.callDecline(first.Conn, recipient, cancel)
	for _, d := range []callDevice{first, second} {
		d.expect(t, "call:ended", cancelled, "hangup")
	}
	from.expect(t, "", "", "")
	next := start()
	a.callDecline(first.Conn, recipient, msg)
	if a.calls.get(next) == nil {
		t.Fatal("late decline ended next call")
	}
	a.callAccept(second.Conn, recipient, map[string]any{"callId": next})
	a.callDecline(first.Conn, recipient, map[string]any{"callId": next})
	first.expect(t, "call:ended", next, "answered-elsewhere")
	second.expect(t, "", "", "")
	from.expect(t, "call:accepted", next, "")
	a.callAccept(first.Conn, recipient, map[string]any{"callId": next})
	first.expect(t, "call:ended", next, "answered-elsewhere")
	second.expect(t, "", "", "")
	from.expect(t, "", "", "")
}

func TestCallGroupInviteMultisession(t *testing.T) {
	a := &server{calls: newCallManager(), hub: realtime.NewHub()}
	connect := callDevices(t, a)
	from, peer := connect(1, "caller"), connect(2, "peer")
	first, second := connect(3, "desktop"), connect(3, "laptop")
	c := a.calls.create("group", 1, from.Conn)
	c.state = "active"
	c.members[2] = &callMember{conn: peer.Conn}
	defer a.endCall(c.id, "cleanup")
	msg := map[string]any{"callId": c.id}
	user := &store.User{ID: 3}
	c.ringing[3] = time.NewTimer(time.Hour)
	oldTimer := c.ringing[3]
	a.callDecline(first.Conn, user, msg)
	for _, d := range []callDevice{first, second} {
		d.expect(t, "call:ended", c.id, "answered-elsewhere")
	}
	for _, d := range []callDevice{from, peer} {
		got := d.events(t)
		if len(got) != 1 || got[0]["type"] != "call:member" || got[0]["state"] != "declined" || got[0]["userId"] != float64(3) {
			t.Fatalf("wrong group state: %v", got)
		}
	}
	c.ringing[3] = time.NewTimer(time.Hour)
	a.stopRinging(c.id, 3, oldTimer)
	a.callAccept(first.Conn, user, msg)
	first.expect(t, "call:joined", c.id, "")
	second.expect(t, "call:ended", c.id, "answered-elsewhere")
}

func TestCallTwoDevicesAcceptConcurrently(t *testing.T) {
	a := &server{calls: newCallManager(), hub: realtime.NewHub()}
	connect := callDevices(t, a)
	from, first, second := connect(1, "caller"), connect(2, "desktop"), connect(2, "laptop")
	c := a.calls.create("race", 1, from.Conn)
	defer a.endCall(c.id, "cleanup")
	c.ringing[2] = time.NewTimer(time.Hour)
	timer := c.ringing[2]
	user := &store.User{ID: 2}
	var wg sync.WaitGroup
	for _, d := range []callDevice{first, second} {
		wg.Go(func() { a.callAccept(d.Conn, user, map[string]any{"callId": c.id}) })
	}
	wg.Wait()
	a.stopRinging(c.id, 2, timer)
	from.expect(t, "call:accepted", c.id, "")
	for _, d := range []callDevice{first, second} {
		if c.members[2].conn == d.Conn {
			d.expect(t, "", "", "")
			continue
		}
		events := d.events(t)
		if len(events) == 0 {
			t.Fatal("second device is still ringing")
		}
		for _, m := range events {
			if m["type"] != "call:ended" || m["callId"] != c.id || m["reason"] != "answered-elsewhere" {
				t.Fatalf("wrong answer event: %v", m)
			}
		}
	}
}

func TestCallAcceptAndDeclineConcurrently(t *testing.T) {
	a := &server{calls: newCallManager(), hub: realtime.NewHub()}
	connect := callDevices(t, a)
	from, first, second := connect(1, "caller"), connect(2, "desktop"), connect(2, "laptop")
	c := a.calls.create("race", 1, from.Conn)
	defer a.endCall(c.id, "cleanup")
	c.ringing[2] = time.NewTimer(time.Hour)
	user := &store.User{ID: 2}
	msg := map[string]any{"callId": c.id}
	var wg sync.WaitGroup
	wg.Go(func() { a.callAccept(first.Conn, user, msg) })
	wg.Go(func() { a.callDecline(second.Conn, user, msg) })
	wg.Wait()
	if a.calls.get(c.id) == nil {
		from.expect(t, "call:ended", c.id, "declined")
		for _, d := range []callDevice{first, second} {
			d.expect(t, "call:ended", c.id, "answered-elsewhere")
		}
		return
	}
	from.expect(t, "call:accepted", c.id, "")
	first.expect(t, "", "", "")
	second.expect(t, "call:ended", c.id, "answered-elsewhere")
}
