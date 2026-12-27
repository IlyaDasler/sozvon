package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func TestDMReactionAndPinRequireTheURLPeerToMatchTheMessage(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("dm-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := st.CreateUser("dm-peer", "", "Peer", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	unrelated, err := st.CreateUser("dm-unrelated", "", "Unrelated", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	message, err := st.InsertDM(owner.ID, peer.ID, "private", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st}

	call := func(method, body string, handler http.HandlerFunc) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(method, "/", strings.NewReader(body))
		route := chi.NewRouteContext()
		route.URLParams.Add("peerId", fmt.Sprint(unrelated.ID))
		route.URLParams.Add("id", fmt.Sprint(message.ID))
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
		request = request.WithContext(context.WithValue(ctx, userKey, owner))
		recorder := httptest.NewRecorder()
		handler(recorder, request)
		return recorder
	}

	if response := call(http.MethodPut, "", app.dmPin); response.Code != http.StatusNotFound {
		t.Fatalf("cross-chat pin returned %d: %s", response.Code, response.Body.String())
	}
	pins, err := st.PinnedIDs("dm", unrelated.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(pins) != 0 {
		t.Fatalf("cross-chat pin was persisted: %v", pins)
	}

	if response := call(http.MethodPost, `{"emoji":"🔥"}`, app.dmReactions); response.Code != http.StatusNotFound {
		t.Fatalf("cross-chat reaction returned %d: %s", response.Code, response.Body.String())
	}
	reactions, err := st.ReactionUsers("dm", message.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(reactions) != 0 {
		t.Fatalf("cross-chat reaction was persisted: %v", reactions)
	}
}

func TestDMReactionRejectsOversizedEmojiAndRateLimitsWrites(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("reaction-owner", "", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := st.CreateUser("reaction-peer", "", "Peer", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SendFriendRequest(owner.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptFriendRequest(owner.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	message, err := st.InsertDM(owner.ID, peer.ID, "message", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter()}
	call := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		route := chi.NewRouteContext()
		route.URLParams.Add("peerId", fmt.Sprint(peer.ID))
		route.URLParams.Add("id", fmt.Sprint(message.ID))
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, route)
		request = request.WithContext(context.WithValue(ctx, userKey, owner))
		recorder := httptest.NewRecorder()
		app.dmReactions(recorder, request)
		return recorder
	}
	if response := call(`{"emoji":"123456789"}`); response.Code != http.StatusBadRequest {
		t.Fatalf("oversized emoji status = %d, want 400: %s", response.Code, response.Body.String())
	}
	for range 60 {
		if !app.userLimit(owner.ID, "reaction", 60, time.Minute) {
			t.Fatal("failed to prepare reaction limiter")
		}
	}
	if response := call(`{"emoji":"🔥"}`); response.Code != http.StatusTooManyRequests {
		t.Fatalf("rate-limited reaction status = %d, want 429: %s", response.Code, response.Body.String())
	}
	reactions, err := st.ReactionUsers("dm", message.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(reactions) != 0 {
		t.Fatalf("rejected reactions were persisted: %#v", reactions)
	}
}
