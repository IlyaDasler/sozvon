package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func resetKeyTransfers(t *testing.T) {
	t.Helper()
	transfers.mu.Lock()
	previous := transfers.data
	transfers.data = make(map[string]transferEntry)
	transfers.mu.Unlock()
	t.Cleanup(func() {
		transfers.mu.Lock()
		transfers.data = previous
		transfers.mu.Unlock()
	})
}

func transferRequest(method, path string, userID int64, body []byte) *http.Request {
	request := httptest.NewRequest(method, path, bytes.NewReader(body))
	return request.WithContext(context.WithValue(request.Context(), userKey, &store.User{ID: userID}))
}

func TestKeyTransferCodeCannotBeOverwrittenAcrossAccounts(t *testing.T) {
	resetKeyTransfers(t)
	app := &server{limits: newLimiter()}
	const id = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	put := func(userID int64, blob string) *httptest.ResponseRecorder {
		payload, err := json.Marshal(map[string]string{"id": id, "blob": blob})
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		app.keyTransferPut(response, transferRequest(http.MethodPost, "/api/key-transfer", userID, payload))
		return response
	}
	if response := put(11, "owner-secret"); response.Code != http.StatusOK {
		t.Fatalf("first put = %d, want 200", response.Code)
	}
	if response := put(22, "attacker-overwrite"); response.Code != http.StatusConflict {
		t.Fatalf("cross-account overwrite = %d, want 409", response.Code)
	}
	get := func(userID int64) *httptest.ResponseRecorder {
		request := transferRequest(http.MethodGet, "/api/key-transfer/"+id, userID, nil)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", id)
		request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, route))
		response := httptest.NewRecorder()
		app.keyTransferGet(response, request)
		return response
	}
	if response := get(22); response.Code != http.StatusNotFound {
		t.Fatalf("foreign get = %d, want 404", response.Code)
	}
	response := get(11)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), "owner-secret") {
		t.Fatalf("owner could not retrieve original transfer: status=%d body=%s", response.Code, response.Body.String())
	}
	if response := get(11); response.Code != http.StatusNotFound {
		t.Fatalf("second get = %d, want one-time 404", response.Code)
	}
}

func TestKeyTransferPutLimitsRequestsAndPendingMemory(t *testing.T) {
	t.Run("per user request limit", func(t *testing.T) {
		resetKeyTransfers(t)
		app := &server{limits: newLimiter()}
		for i := 0; i < 10; i++ {
			id := fmt.Sprintf("%064x", i+1)
			payload, _ := json.Marshal(map[string]string{"id": id, "blob": "sealed"})
			response := httptest.NewRecorder()
			app.keyTransferPut(response, transferRequest(http.MethodPost, "/api/key-transfer", 77, payload))
			if response.Code != http.StatusOK {
				t.Fatalf("put %d = %d, want 200", i+1, response.Code)
			}
		}
		payload, _ := json.Marshal(map[string]string{"id": fmt.Sprintf("%064x", 11), "blob": "sealed"})
		response := httptest.NewRecorder()
		app.keyTransferPut(response, transferRequest(http.MethodPost, "/api/key-transfer", 77, payload))
		if response.Code != http.StatusTooManyRequests {
			t.Fatalf("11th put = %d, want 429", response.Code)
		}
	})

	t.Run("global pending-entry cap", func(t *testing.T) {
		resetKeyTransfers(t)
		app := &server{limits: newLimiter()}
		now := time.Now()
		transfers.mu.Lock()
		for i := 0; i < maxPendingTransfers; i++ {
			transfers.data[fmt.Sprintf("%064x", i+1)] = transferEntry{userID: int64(i + 1), blob: "sealed", expires: now.Add(time.Minute)}
		}
		transfers.mu.Unlock()
		const id = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
		payload, _ := json.Marshal(map[string]string{"id": id, "blob": "sealed"})
		response := httptest.NewRecorder()
		app.keyTransferPut(response, transferRequest(http.MethodPost, "/api/key-transfer", 9999, payload))
		if response.Code != http.StatusTooManyRequests {
			t.Fatalf("put at capacity = %d, want 429", response.Code)
		}
		transfers.mu.Lock()
		count := len(transfers.data)
		transfers.mu.Unlock()
		if count != maxPendingTransfers {
			t.Fatalf("pending entries = %d, want cap %d", count, maxPendingTransfers)
		}
	})
}
