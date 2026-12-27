package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

func TestRoomMessageAccountCopyPersistsForThreadReplyAndRejectsNonMembers(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("copy-owner", "hash", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	member, err := st.CreateUser("copy-member", "hash", "Member", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	outsider, err := st.CreateUser("copy-outsider", "hash", "Outsider", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "History test", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddHubMember(hub.ID, member.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddMemberToHubRooms(hub.ID, member.ID); err != nil {
		t.Fatal(err)
	}
	rooms, err := st.RoomsOf(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	var room *store.RoomRow
	for _, candidate := range rooms {
		if candidate.HubID != nil && *candidate.HubID == hub.ID && candidate.Kind == "text" {
			room = candidate
			break
		}
	}
	if room == nil {
		t.Fatal("text room not created")
	}
	root, err := st.CreateRoomMessageWithData(room.ID, member.ID, "", false, nil, nil, "", "",
		fmt.Sprintf(`{"v":4,"conv":"room:%d","from":%d,"payload":{"iv":"iv","ct":"ct"},"copies":[{"userId":%d,"deviceHash":"device"}],"accountCopies":[]}`, room.ID, member.ID, member.ID))
	if err != nil {
		t.Fatal(err)
	}
	reply, err := st.CreateRoomMessageWithData(room.ID, member.ID, "", false, &root.ID, nil, "", "",
		fmt.Sprintf(`{"v":4,"conv":"room:%d","from":%d,"payload":{"iv":"iv2","ct":"ct2"},"copies":[{"userId":%d,"deviceHash":"device"}],"accountCopies":[]}`, room.ID, member.ID, member.ID))
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter()}
	call := func(user *store.User, messageID int64) *httptest.ResponseRecorder {
		t.Helper()
		body := `{"sealedKey":"opaque-account-key-copy"}`
		request := httptest.NewRequest(http.MethodPost,
			fmt.Sprintf("/api/rooms/%d/messages/%d/account-copy", room.ID, messageID), strings.NewReader(body))
		routeContext := chi.NewRouteContext()
		routeContext.URLParams.Add("id", fmt.Sprint(room.ID))
		routeContext.URLParams.Add("messageId", fmt.Sprint(messageID))
		ctx := context.WithValue(request.Context(), chi.RouteCtxKey, routeContext)
		request = request.WithContext(context.WithValue(ctx, userKey, user))
		response := httptest.NewRecorder()
		app.roomMessageAccountCopy(response, request)
		return response
	}

	response := call(member, reply.ID)
	if response.Code != http.StatusOK {
		t.Fatalf("member account-copy request: status %d, body %s", response.Code, response.Body.String())
	}
	updated, err := st.RoomMessageByID(reply.ID)
	if err != nil {
		t.Fatal(err)
	}
	var envelope struct {
		AccountCopies []struct {
			UserID    int64  `json:"userId"`
			SealedKey string `json:"sealedKey"`
		} `json:"accountCopies"`
	}
	if err := json.Unmarshal([]byte(updated.Enc), &envelope); err != nil {
		t.Fatal(err)
	}
	if len(envelope.AccountCopies) != 1 || envelope.AccountCopies[0].UserID != member.ID || envelope.AccountCopies[0].SealedKey != "opaque-account-key-copy" {
		t.Fatalf("account copy not persisted on thread reply: %+v", envelope.AccountCopies)
	}
	threadRequest := httptest.NewRequest(http.MethodGet,
		fmt.Sprintf("/api/rooms/%d/messages/%d/thread", room.ID, root.ID), nil)
	threadRoute := chi.NewRouteContext()
	threadRoute.URLParams.Add("id", fmt.Sprint(room.ID))
	threadRoute.URLParams.Add("messageId", fmt.Sprint(root.ID))
	threadRequest = threadRequest.WithContext(context.WithValue(threadRequest.Context(), chi.RouteCtxKey, threadRoute))
	threadRequest = threadRequest.WithContext(context.WithValue(threadRequest.Context(), userKey, member))
	threadResponse := httptest.NewRecorder()
	app.threadMessages(threadResponse, threadRequest)
	if threadResponse.Code != http.StatusOK {
		t.Fatalf("thread history fetch: status %d, body %s", threadResponse.Code, threadResponse.Body.String())
	}
	var history []map[string]any
	if err := json.Unmarshal(threadResponse.Body.Bytes(), &history); err != nil {
		t.Fatal(err)
	}
	var replyFromHistory map[string]any
	for _, message := range history {
		if int64(message["id"].(float64)) == reply.ID {
			replyFromHistory = message
			break
		}
	}
	if replyFromHistory == nil {
		t.Fatalf("thread history omitted reply %d: %#v", reply.ID, history)
	}
	historyEnvelope, ok := replyFromHistory["enc"].(map[string]any)
	if !ok {
		t.Fatalf("thread history omitted encrypted envelope: %#v", replyFromHistory["enc"])
	}
	historyCopies, ok := historyEnvelope["accountCopies"].([]any)
	if !ok || len(historyCopies) != 1 {
		t.Fatalf("thread history omitted the account key copy: %#v", historyEnvelope["accountCopies"])
	}
	response = call(member, reply.ID)
	if response.Code != http.StatusOK {
		t.Fatalf("idempotent account-copy retry: status %d, body %s", response.Code, response.Body.String())
	}
	updated, err = st.RoomMessageByID(reply.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(updated.Enc), &envelope); err != nil {
		t.Fatal(err)
	}
	if len(envelope.AccountCopies) != 1 {
		t.Fatalf("retry duplicated account copy: %+v", envelope.AccountCopies)
	}

	before := updated.Enc
	response = call(outsider, reply.ID)
	if response.Code != http.StatusNotFound {
		t.Fatalf("non-member request: status %d, body %s", response.Code, response.Body.String())
	}
	after, err := st.RoomMessageByID(reply.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Enc != before {
		t.Fatal("non-member request modified the encrypted envelope")
	}
}
