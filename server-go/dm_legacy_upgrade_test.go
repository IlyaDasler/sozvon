package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestDMLegacyUpgradeHistoryAndSendRetry(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("dm-upgrade-test"), limits: newLimiter(), hub: realtime.NewHub()}
	app.cfg.MessageRateLimit = 10
	account := func(name string) (int64, string) {
		t.Helper()
		u, err := st.CreateUser(name, "hash", name, "#0090ff")
		if err != nil {
			t.Fatal(err)
		}
		if err := st.CreateSession(name, u.ID, "test"); err != nil {
			t.Fatal(err)
		}
		return u.ID, auth.SignToken(app.secret, u.ID, name)
	}
	alice, aliceToken := account("dm-upgrade-alice")
	bob, bobToken := account("dm-upgrade-bob")
	if err := st.SendFriendRequest(alice, bob); err != nil {
		t.Fatal(err)
	}
	if err := st.AcceptFriendRequest(alice, bob); err != nil {
		t.Fatal(err)
	}
	previous, err := st.InsertDM(bob, alice, "before", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}

	// Older installations already recorded 006_dm.sql but their pre-existing
	// messages table lacked mention_all. Keep the migration ledger intact.
	db, err := sql.Open("sqlite", filepath.Join(dir, "sozvon.db"))
	if err != nil {
		t.Fatal(err)
	}
	_, dropErr := db.Exec("ALTER TABLE messages DROP COLUMN mention_all")
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if dropErr != nil {
		t.Fatal(dropErr)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}

	router := app.routes()
	request := func(method, url, token, body string, target any) {
		t.Helper()
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != http.StatusOK {
			t.Fatalf("%s %s returned HTTP %d", method, url, res.Code)
		}
		if err := json.Unmarshal(res.Body.Bytes(), target); err != nil {
			t.Fatal(err)
		}
	}
	type message struct {
		ID         int64  `json:"id"`
		Text       string `json:"text"`
		MentionAll *bool  `json:"mentionAll"`
	}
	toBob, toAlice := "/api/messages/"+itoa(bob), "/api/messages/"+itoa(alice)
	var history []message
	request(http.MethodGet, toBob, aliceToken, "", &history)
	if len(history) != 1 || history[0].ID != previous.ID || history[0].Text != "before" ||
		history[0].MentionAll == nil || *history[0].MentionAll {
		t.Fatal("legacy history or default mentionAll was lost")
	}
	const body = `{"sendId":"01234567-89ab-4cde-8fed-0123456789ab","text":"after"}`
	var sent, retry message
	request(http.MethodPost, toBob, aliceToken, body, &sent)
	request(http.MethodPost, toBob, aliceToken, body, &retry)
	if sent.ID <= previous.ID || retry.ID != sent.ID || sent.Text != "after" || retry.Text != sent.Text {
		t.Fatal("retry did not return the same message")
	}
	request(http.MethodGet, toAlice+"?after=0", bobToken, "", &history)
	if len(history) != 2 || history[0].ID != previous.ID || history[1].ID != sent.ID ||
		history[1].MentionAll == nil || *history[1].MentionAll {
		t.Fatal("recipient history missing, duplicated or out of order")
	}
}
