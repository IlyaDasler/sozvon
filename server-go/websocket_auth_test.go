package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/store"
)

func TestWebSocketRejectsSessionJWTInQuery(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("wsquery", "test-hash", "WS Query", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	sessionID := "valid-session-for-query-test"
	if err := st.CreateSession(sessionID, user.ID, "test"); err != nil {
		t.Fatal(err)
	}
	secret := []byte("websocket-query-auth-test-secret")
	token := auth.SignToken(secret, user.ID, sessionID)
	app := &server{store: st, secret: secret, tickets: map[string]ticket{}}
	request := httptest.NewRequest(http.MethodGet, "/ws?token="+url.QueryEscape(token), nil)
	response := httptest.NewRecorder()

	app.websocket(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("session JWT in query returned %d, want %d (no WebSocket upgrade should be attempted)", response.Code, http.StatusUnauthorized)
	}
}

func TestWebSocketTicketIsSingleUse(t *testing.T) {
	app := &server{tickets: map[string]ticket{
		"one-use": {userID: 42, sid: "session-42", expires: time.Now().Add(time.Minute)},
	}}
	userID, sid, ok := app.redeemTicket("one-use")
	if !ok || userID != 42 || sid != "session-42" {
		t.Fatalf("first ticket redemption = (%d, %q, %v), want (42, session-42, true)", userID, sid, ok)
	}
	if _, _, ok := app.redeemTicket("one-use"); ok {
		t.Fatal("ticket was accepted more than once")
	}
}

func TestWebSocketRejectsRevokedSessionAndSuspendedAccount(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("ws-suspended", "hash", "Suspended", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, tickets: map[string]ticket{}}
	check := func(ticketValue string) int {
		request := httptest.NewRequest(http.MethodGet, "/ws?ticket="+ticketValue, nil)
		response := httptest.NewRecorder()
		app.websocket(response, request)
		return response.Code
	}

	if err := st.CreateSession("revoked-session", user.ID, "test"); err != nil {
		t.Fatal(err)
	}
	app.tickets["revoked-ticket"] = ticket{userID: user.ID, sid: "revoked-session", expires: time.Now().Add(time.Minute)}
	if err := st.DeleteSession("revoked-session"); err != nil {
		t.Fatal(err)
	}
	if got := check("revoked-ticket"); got != http.StatusUnauthorized {
		t.Fatalf("revoked-session ticket status = %d, want 401", got)
	}

	if err := st.SetUserSuspended(user.ID, 99, 0, "test reason"); err != nil {
		t.Fatal(err)
	}
	// Simulate a stale ticket/session created just before a concurrent suspension.
	if err := st.CreateSession("suspended-session", user.ID, "test"); err != nil {
		t.Fatal(err)
	}
	app.tickets["suspended-ticket"] = ticket{userID: user.ID, sid: "suspended-session", expires: time.Now().Add(time.Minute)}
	if got := check("suspended-ticket"); got != http.StatusUnauthorized {
		t.Fatalf("suspended-account ticket status = %d, want 401", got)
	}
}
