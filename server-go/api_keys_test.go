package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestConvKeyRecipientHash(t *testing.T) {
	if got := convKeyRecipientHash(""); got != "" {
		t.Fatalf("empty public key hash = %q, want empty", got)
	}
	const publicKey = "test-public-key"
	const want = "c88e80202a4d650841e48649b4c3f553e48131b415db680476fd0d65632ff2b0"
	if got := convKeyRecipientHash(publicKey); got != want {
		t.Fatalf("hash = %q, want %q", got, want)
	}
}

func TestConvKeysRotationPreservesCanonicalEnvelopeAndRefreshesChangedIdentity(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateUser("key-rotation-a", "hash", "A", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.CreateUser("key-rotation-b", "hash", "B", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetPublicKey(a.ID, "public-a-v1"); err != nil {
		t.Fatal(err)
	}
	if err := st.SetPublicKey(b.ID, "public-b-v1"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddContactPair(a.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, hub: realtime.NewHub()}
	conv := "dm:" + stringID(a.ID) + "-" + stringID(b.ID)
	call := func(user *store.User, method string, payload any) *httptest.ResponseRecorder {
		var body bytes.Buffer
		if payload != nil {
			if err := json.NewEncoder(&body).Encode(payload); err != nil {
				t.Fatal(err)
			}
		}
		req := httptest.NewRequest(method, "/api/keys/"+conv, &body)
		route := chi.NewRouteContext()
		route.URLParams.Add("conv", conv)
		ctx := context.WithValue(req.Context(), userKey, user)
		ctx = context.WithValue(ctx, chi.RouteCtxKey, route)
		req = req.WithContext(ctx)
		response := httptest.NewRecorder()
		app.convKeys(response, req)
		return response
	}
	keyHashes := map[string]string{
		stringID(a.ID): convKeyRecipientHash("public-a-v1"),
		stringID(b.ID): convKeyRecipientHash("public-b-v1"),
	}
	first := call(a, http.MethodPost, map[string]any{
		"epoch":     1,
		"sealed":    map[string]string{stringID(a.ID): "canonical-a", stringID(b.ID): "canonical-b"},
		"keyHashes": keyHashes,
	})
	if first.Code != http.StatusOK {
		t.Fatalf("initial rotation = %d: %s", first.Code, first.Body.String())
	}
	competing := call(b, http.MethodPost, map[string]any{
		"epoch":     1,
		"sealed":    map[string]string{stringID(a.ID): "competing-a", stringID(b.ID): "competing-b"},
		"keyHashes": keyHashes,
	})
	if competing.Code != http.StatusOK {
		t.Fatalf("competing rotation = %d: %s", competing.Code, competing.Body.String())
	}
	if got, err := st.ConvKeyMine(conv, b.ID, 1); err != nil || got != "canonical-b" {
		t.Fatalf("canonical envelope = %q, err=%v", got, err)
	}

	if err := st.SetPublicKey(b.ID, "public-b-v2"); err != nil {
		t.Fatal(err)
	}
	get := call(a, http.MethodGet, nil)
	if get.Code != http.StatusOK {
		t.Fatalf("keys GET = %d: %s", get.Code, get.Body.String())
	}
	var response struct {
		Missing []int64 `json:"missing"`
	}
	if err := json.Unmarshal(get.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Missing) != 1 || response.Missing[0] != b.ID {
		t.Fatalf("missing recipients after identity rotation = %v, want [%d]", response.Missing, b.ID)
	}
	stale := call(a, http.MethodPost, map[string]any{
		"epoch":     1,
		"sealed":    map[string]string{stringID(b.ID): "stale-envelope"},
		"keyHashes": map[string]string{stringID(b.ID): convKeyRecipientHash("public-b-v1")},
	})
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale recipient key = %d, want 409: %s", stale.Code, stale.Body.String())
	}
	refreshed := call(a, http.MethodPost, map[string]any{
		"epoch":     1,
		"sealed":    map[string]string{stringID(b.ID): "refreshed-envelope"},
		"keyHashes": map[string]string{stringID(b.ID): convKeyRecipientHash("public-b-v2")},
	})
	if refreshed.Code != http.StatusOK {
		t.Fatalf("recipient envelope refresh = %d: %s", refreshed.Code, refreshed.Body.String())
	}
	if got, err := st.ConvKeyMine(conv, b.ID, 1); err != nil || got != "refreshed-envelope" {
		t.Fatalf("refreshed envelope = %q, err=%v", got, err)
	}
}

func stringID(id int64) string { return strconv.FormatInt(id, 10) }
