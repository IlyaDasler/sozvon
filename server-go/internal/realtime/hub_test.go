package realtime

import "testing"

func TestSetIdleRequiresEveryConnectionToBeIdle(t *testing.T) {
	hub := NewHub()
	first := NewConn(7, "phone", nil)
	second := NewConn(7, "desktop", nil)
	hub.Add(first)
	hub.Add(second)

	hub.SetIdle(first, true)
	if connected, active := hub.Activity(7); !connected || !active {
		t.Fatal("the active desktop connection should keep the account active")
	}
	hub.SetIdle(second, true)
	if connected, active := hub.Activity(7); !connected || active {
		t.Fatal("account should have no active connections after both report idle")
	}
	hub.SetIdle(first, false)
	if connected, active := hub.Activity(7); !connected || !active {
		t.Fatal("activity on either device should restore active account presence")
	}
}

func TestSetIdleIgnoresRemovedConnection(t *testing.T) {
	hub := NewHub()
	conn := NewConn(7, "phone", nil)
	hub.Add(conn)
	hub.Remove(conn)
	hub.SetIdle(conn, true)
	if connected, _ := hub.Activity(7); connected {
		t.Fatal("a removed connection must not affect account activity")
	}
}
