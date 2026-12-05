package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"sort"
	"testing"

	"sozvon/server/internal/store"
)

func TestKeyTransparencyExportIsRateLimitedByClientAddress(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), secret: []byte("transparency-test-secret")}
	for i := 0; i < 4; i++ {
		request := httptest.NewRequest("GET", "/api/key-transparency/export", nil)
		response := httptest.NewRecorder()
		app.keyTransparencyExport(response, request)
		if response.Code != 200 {
			t.Fatalf("export request %d = %d, want 200: %s", i+1, response.Code, response.Body.String())
		}
	}
	request := httptest.NewRequest("GET", "/api/key-transparency/export", nil)
	response := httptest.NewRecorder()
	app.keyTransparencyExport(response, request)
	if response.Code != 429 {
		t.Fatalf("fifth export = %d, want 429", response.Code)
	}
}

func TestKeyTransparencyExportIsStableWithoutKeyChanges(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), secret: []byte("transparency-test-secret")}
	request := httptest.NewRequest("GET", "/api/key-transparency/export", nil)
	first := httptest.NewRecorder()
	app.keyTransparencyExport(first, request)
	second := httptest.NewRecorder()
	app.keyTransparencyExport(second, request)
	if first.Code != 200 || second.Code != 200 {
		t.Fatalf("exports returned %d and %d, want 200", first.Code, second.Code)
	}
	if !bytes.Equal(first.Body.Bytes(), second.Body.Bytes()) {
		t.Fatalf("unchanged key history produced different exports:\nfirst:  %s\nsecond: %s", first.Body.Bytes(), second.Body.Bytes())
	}
	var export struct {
		UpdatedAt int64 `json:"updatedAt"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &export); err != nil {
		t.Fatal(err)
	}
	if export.UpdatedAt != 0 {
		t.Fatalf("empty history updatedAt = %d, want 0 (no changes)", export.UpdatedAt)
	}
}

func TestKeyTransparencyExportSortsUsers(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	for _, username := range []string{"sort-user-c", "sort-user-a", "sort-user-b"} {
		user, err := st.CreateUser(username, "hash", username, "#0090ff")
		if err != nil {
			t.Fatal(err)
		}
		if err := st.RecordKeyHistory(user.ID, "public-key", func(hash string) string { return "signature:" + hash }); err != nil {
			t.Fatal(err)
		}
	}
	app := &server{store: st, limits: newLimiter(), secret: []byte("transparency-test-secret")}
	response := httptest.NewRecorder()
	app.keyTransparencyExport(response, httptest.NewRequest("GET", "/api/key-transparency/export", nil))
	if response.Code != 200 {
		t.Fatalf("export = %d, want 200: %s", response.Code, response.Body.String())
	}
	var export struct {
		Users []struct {
			UserHash string `json:"userHash"`
		} `json:"users"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &export); err != nil {
		t.Fatal(err)
	}
	userHashes := make([]string, 0, len(export.Users))
	for _, user := range export.Users {
		userHashes = append(userHashes, user.UserHash)
	}
	if !sort.StringsAreSorted(userHashes) {
		t.Fatalf("user hashes are not sorted: %v", userHashes)
	}
}

func TestKeyTransparencyExportUsesNumericTimestamps(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("timestamp-user", "hash", "Timestamp User", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.RecordKeyHistory(user.ID, "public-key", func(hash string) string { return "signature:" + hash }); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), secret: []byte("transparency-test-secret")}
	response := httptest.NewRecorder()
	app.keyTransparencyExport(response, httptest.NewRequest("GET", "/api/key-transparency/export", nil))
	if response.Code != 200 {
		t.Fatalf("export = %d, want 200: %s", response.Code, response.Body.String())
	}
	var export struct {
		Users []struct {
			Entries []map[string]json.RawMessage `json:"entries"`
		} `json:"users"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &export); err != nil {
		t.Fatal(err)
	}
	if len(export.Users) != 1 || len(export.Users[0].Entries) != 1 {
		t.Fatalf("export entries = %+v, want one history entry", export.Users)
	}
	var changedAt json.Number
	if err := json.Unmarshal(export.Users[0].Entries[0]["changedAt"], &changedAt); err != nil {
		t.Fatalf("changedAt must be a JSON number for the witness workflow: %v", err)
	}
	if _, err := changedAt.Int64(); err != nil {
		t.Fatalf("changedAt must be an integer Unix timestamp, got %q: %v", changedAt, err)
	}
}
