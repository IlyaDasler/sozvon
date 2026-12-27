package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func TestDMMessageAccountCopyEndpointIsRecipientOnly(t *testing.T) {
	st := newStoreForDMAccountCopy(t)
	sender, err := st.CreateUser("dm-copy-sender-api", "hash", "Sender", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	recipient, err := st.CreateUser("dm-copy-recipient-api", "hash", "Recipient", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SendFriendRequest(sender.ID, recipient.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptFriendRequest(sender.ID, recipient.ID); err != nil {
		t.Fatal(err)
	}
	deviceHash := strings.Repeat("a", 64)
	envelope := `{"v":3,"copies":[{"deviceHash":"` + deviceHash + `","ratchet":{"v":3}}]}`
	message, err := st.InsertDM(sender.ID, recipient.ID, "🔒", "[]", "", envelope, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter()}
	ctx := context.WithValue(context.Background(), userKey, recipient)
	route := chi.NewRouteContext()
	route.URLParams.Add("peerId", itoa(sender.ID))
	route.URLParams.Add("id", itoa(message.ID))
	ctx = context.WithValue(ctx, chi.RouteCtxKey, route)
	request := httptest.NewRequest(http.MethodPost, "/api/messages/1/1/account-copy", strings.NewReader(`{"deviceHash":"`+deviceHash+`","sealedKey":"opaque-sealed-key"}`)).WithContext(ctx)
	response := httptest.NewRecorder()
	app.addDMMessageAccountCopy(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("account-copy status=%d body=%s", response.Code, response.Body.String())
	}
	var result struct {
		Enc struct {
			AccountCopies []struct {
				UserID     int64  `json:"userId"`
				DeviceHash string `json:"deviceHash"`
				SealedKey  string `json:"sealedKey"`
			} `json:"accountCopies"`
		} `json:"enc"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Enc.AccountCopies) != 1 || result.Enc.AccountCopies[0].UserID != recipient.ID || result.Enc.AccountCopies[0].DeviceHash != deviceHash || result.Enc.AccountCopies[0].SealedKey != "opaque-sealed-key" {
		t.Fatalf("unexpected response account copies: %+v", result.Enc.AccountCopies)
	}
	historyCtx := context.WithValue(context.Background(), userKey, recipient)
	historyRoute := chi.NewRouteContext()
	historyRoute.URLParams.Add("peerId", itoa(sender.ID))
	historyCtx = context.WithValue(historyCtx, chi.RouteCtxKey, historyRoute)
	historyRequest := httptest.NewRequest(http.MethodGet, "/api/messages/1?after=0", nil).WithContext(historyCtx)
	historyResponse := httptest.NewRecorder()
	app.dmMessages(historyResponse, historyRequest)
	var history []map[string]any
	if historyResponse.Code != http.StatusOK || json.Unmarshal(historyResponse.Body.Bytes(), &history) != nil || len(history) != 1 || int64(history[0]["id"].(float64)) != message.ID {
		t.Fatalf("ascending history page status=%d body=%s", historyResponse.Code, historyResponse.Body.String())
	}
	if err := st.AddDMMessageAccountCopy(message.ID, sender.ID, deviceHash, "sender-copy"); err == nil {
		t.Fatal("sender must not add the recipient's account copy")
	}
}

func newStoreForDMAccountCopy(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		_ = st.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestDMMessageAccountCopyRouteRequiresAuthentication(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/messages/2/1/account-copy", strings.NewReader(`{"deviceHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sealedKey":"opaque"}`))
	response := httptest.NewRecorder()
	(&server{}).routes().ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated DM account-copy status=%d body=%s; want 401", response.Code, response.Body.String())
	}
}
