package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestAutoStatusIsAggregatedAcrossLiveDevices(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("presence-sync", "hash", "Presence Sync", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, hub: realtime.NewHub()}
	phone := realtime.NewConn(user.ID, "phone", nil)
	desktop := realtime.NewConn(user.ID, "desktop", nil)
	app.hub.Add(phone)
	app.hub.Add(desktop)

	app.hub.SetIdle(phone, true)
	if changed := app.reconcileAutoStatus(user.ID); changed {
		t.Fatal("idle phone must not mark active desktop user idle")
	}
	app.hub.SetIdle(desktop, true)
	if changed := app.reconcileAutoStatus(user.ID); !changed {
		t.Fatal("account should become idle once all devices are idle")
	}
	current, err := st.UserByID(user.ID)
	if err != nil || current.Status != "idle" {
		t.Fatalf("status after all devices idle = %q, err=%v", current.Status, err)
	}

	app.hub.SetIdle(phone, false)
	if changed := app.reconcileAutoStatus(user.ID); !changed {
		t.Fatal("activity on one device should restore online status")
	}
	app.hub.SetIdle(phone, true)
	app.hub.Remove(desktop)
	if changed := app.reconcileAutoStatus(user.ID); !changed {
		t.Fatal("disconnecting the last active device should leave account idle")
	}

	if err := st.UpdateUserStatus(user.ID, "dnd"); err != nil {
		t.Fatal(err)
	}
	if changed := app.reconcileAutoStatus(user.ID); changed {
		t.Fatal("automatic activity reconciliation must preserve Do Not Disturb")
	}
	current, err = st.UserByID(user.ID)
	if err != nil || current.Status != "dnd" {
		t.Fatalf("explicit DND status was overwritten: status=%q err=%v", current.Status, err)
	}
}

func TestAutoStatusTransitionIsSentToEveryOwnDevice(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("presence-events", "hash", "Presence Events", "#123456")
	if err != nil {
		t.Fatal(err)
	}

	connections := make(chan *websocket.Conn, 2)
	testUpgrader := upgrader
	testUpgrader.CheckOrigin = func(*http.Request) bool { return true }
	wsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := testUpgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		connections <- conn
	}))
	defer wsServer.Close()

	app := &server{store: st, hub: realtime.NewHub()}
	clients := make([]*websocket.Conn, 0, 2)
	liveConns := make([]*realtime.Conn, 0, 2)
	for _, sid := range []string{"phone", "desktop"} {
		client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(wsServer.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		clients = append(clients, client)
		serverConn := <-connections
		liveConn := realtime.NewConn(user.ID, sid, serverConn)
		liveConns = append(liveConns, liveConn)
		app.hub.Add(liveConn)
	}
	defer func() {
		for _, client := range clients {
			_ = client.Close()
		}
	}()

	app.hub.SetIdle(liveConns[0], true)
	app.hub.SetIdle(liveConns[1], true)
	if !app.reconcileAutoStatus(user.ID) {
		t.Fatal("expected online account status to transition to idle")
	}

	for index, client := range clients {
		_ = client.SetReadDeadline(time.Now().Add(2 * time.Second))
		var event map[string]any
		if err := client.ReadJSON(&event); err != nil {
			t.Fatalf("device %d did not receive self status: %v", index, err)
		}
		if event["type"] != "me:status" || event["status"] != "idle" {
			t.Fatalf("device %d received unexpected status event: %#v", index, event)
		}
	}
}
