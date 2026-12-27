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
	call := keyRequest(t, app, conv)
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

func keyRequest(t testing.TB, app *server, conv string) func(*store.User, string, any) *httptest.ResponseRecorder {
	t.Helper()
	return func(user *store.User, method string, payload any) *httptest.ResponseRecorder {
		t.Helper()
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
		response := httptest.NewRecorder()
		app.convKeys(response, req.WithContext(context.WithValue(ctx, chi.RouteCtxKey, route)))
		return response
	}
}

func TestConvKeysRoomMembershipAndRotation(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	var accounts []*store.User
	for _, name := range []string{"owner", "leaving", "joining", "unconfigured"} {
		u, err := st.CreateUser(name, "hash", name, "#0090ff")
		if err != nil {
			t.Fatal(err)
		}
		if name != "unconfigured" {
			if err := st.SetPublicKey(u.ID, name); err != nil {
				t.Fatal(err)
			}
		}
		accounts = append(accounts, u)
	}
	owner, leaving, joining := accounts[0], accounts[1], accounts[2]
	h, err := st.CreateHub(owner.ID, "test", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoomWithMembers(h.ID, owner.ID, "voice", "voice", true, false, nil, []int64{leaving.ID, accounts[3].ID})
	if err != nil {
		t.Fatal(err)
	}
	conv := "room:" + stringID(room.ID)
	call := keyRequest(t, &server{store: st, hub: realtime.NewHub()}, conv)
	post := func(epoch int64, recipient *store.User, want int) {
		t.Helper()
		res := call(owner, http.MethodPost, map[string]any{
			"epoch":     epoch,
			"sealed":    map[string]string{stringID(owner.ID): "mine", stringID(recipient.ID): "theirs"},
			"keyHashes": map[string]string{stringID(owner.ID): convKeyRecipientHash(owner.Username), stringID(recipient.ID): convKeyRecipientHash(recipient.Username)},
		})
		if res.Code != want {
			t.Fatalf("save status %d, want %d: %s", res.Code, want, res.Body.String())
		}
	}
	check := func(epoch int, rotate bool, missing ...int64) {
		t.Helper()
		res := call(owner, http.MethodGet, nil)
		var got struct {
			Epoch   int
			Mine    map[string]string
			Missing []int64
			Rotate  bool
		}
		if res.Code != http.StatusOK || json.Unmarshal(res.Body.Bytes(), &got) != nil ||
			got.Epoch != epoch || got.Rotate != rotate || len(got.Mine) != epoch || len(got.Missing) != len(missing) {
			t.Fatalf("unexpected room state: %s", res.Body.String())
		}
		for i, id := range missing {
			if got.Missing[i] != id {
				t.Fatal("wrong recipient")
			}
		}
		for _, sealed := range got.Mine {
			if sealed != "mine" {
				t.Fatal("wrong envelope")
			}
		}
	}
	post(1, leaving, http.StatusOK)
	check(1, false)
	if err := st.RemoveRoomMember(room.ID, leaving.ID); err != nil {
		t.Fatal(err)
	}
	if err := st.AddRoomMember(room.ID, joining.ID); err != nil {
		t.Fatal(err)
	}
	check(1, true, joining.ID)
	if call(leaving, http.MethodGet, nil).Code != http.StatusNotFound {
		t.Fatal("departed user still has access")
	}
	post(2, leaving, http.StatusBadRequest)
	check(1, true, joining.ID)
	post(2, joining, http.StatusOK)
	check(2, false)
}

func stringID(id int64) string { return strconv.FormatInt(id, 10) }
