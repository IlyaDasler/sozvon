package realtime

import "testing"

func TestRevocationAnnouncesLastDisconnectOnce(t *testing.T) {
	hub := NewHub()
	first := NewConn(7, "desktop", nil)
	second := NewConn(7, "desktop", nil)
	other := NewConn(7, "web", nil)
	hub.Add(first)
	hub.Add(second)
	hub.Add(other)
	hub.CloseOtherSessions(7, "desktop")
	if hub.Remove(other) || !hub.IsOnline(7) {
		t.Fatal("revoking a spare session must not announce offline")
	}
	hub.CloseSession(7, "desktop")
	if hub.IsOnline(7) {
		t.Fatal("revoked devices still receive events")
	}
	if hub.Remove(first) == hub.Remove(second) {
		t.Fatal("exactly one disconnect must announce offline")
	}
	if hub.Remove(first) || hub.Remove(second) {
		t.Fatal("duplicate announcement on repeated cleanup")
	}
}

func TestRevocationDoesNotReportReplacementOffline(t *testing.T) {
	hub := NewHub()
	old := NewConn(7, "old", nil)
	replacement := NewConn(7, "new", nil)
	hub.Add(old)
	hub.CloseUserSessions(7)
	hub.Add(replacement)
	if hub.Remove(old) || !hub.IsOnline(7) || !hub.Remove(replacement) {
		t.Fatal("late cleanup interfered with the new session")
	}
}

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
