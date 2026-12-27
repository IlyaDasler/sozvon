package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"sozvon/server/internal/store"
)

var sovonEntryID = regexp.MustCompile("^[0-9a-f]{32,64}$")

func validSovonEnvelope(raw string) bool {
	var k struct{ Epk, IV, CT string }
	if len(raw) > 512 || json.Unmarshal([]byte(raw), &k) != nil {
		return false
	}
	valid := func(encoded string, n int) bool {
		b, err := base64.StdEncoding.DecodeString(encoded)
		return err == nil && len(b) == n
	}
	return valid(k.Epk, 65) && valid(k.IV, 12) && valid(k.CT, 48)
}

func (a *server) sovonHistory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	u := r.Context().Value(userKey).(*store.User)
	if !a.userLimit(u.ID, "sovon-history", 180, time.Minute) {
		fail(429, "Подожди минуту перед синхронизацией.").write(w)
		return
	}
	bad := func() { fail(400, "Неверный формат истории.").write(w) }
	failed := func(err error) {
		if errors.Is(err, store.ErrHistoryChanged) {
			fail(409, "История изменилась на другом устройстве.").write(w)
			return
		}
		fail(500, "Не удалось синхронизировать историю.").write(w)
	}
	if r.Method == http.MethodGet {
		parse := func(name string) int64 {
			raw := r.URL.Query().Get(name)
			if raw == "" {
				return 0
			}
			v, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || v < 1 || v > 1<<53-1 {
				return -1
			}
			return v
		}
		before, after := parse("before"), parse("after")
		if before < 0 || after < 0 || before > 0 && after > 0 {
			bad()
			return
		}
		page, err := a.store.SovonPage(u.ID, before, after)
		if err != nil {
			failed(err)
			return
		}
		writeJSON(w, 200, page)
		return
	}
	var q struct {
		Generation int64            `json:"generation"`
		Last       int64            `json:"last"`
		Sealed     string           `json:"sealed"`
		Entry      store.SovonEntry `json:"entry"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 72<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF || q.Generation < 1 {
		bad()
		return
	}
	var seq int64
	var err error
	if r.Method == http.MethodDelete {
		if q.Last < 1 || q.Entry != (store.SovonEntry{}) || q.Sealed != "" {
			bad()
			return
		}
		err = a.store.ClearSovon(u.ID, q.Generation, q.Last)
	} else {
		iv, ivErr := base64.StdEncoding.DecodeString(q.Entry.IV)
		ct, ctErr := base64.StdEncoding.DecodeString(q.Entry.CT)
		if q.Last != 0 || q.Entry.Seq != 0 || !sovonEntryID.MatchString(q.Entry.ID) || !validSovonEnvelope(q.Sealed) || ivErr != nil || len(iv) != 12 || ctErr != nil || len(ct) < 17 || len(ct) > 49152 {
			bad()
			return
		}
		seq, err = a.store.AppendSovon(u.ID, u.PublicKey, q.Generation, q.Sealed, q.Entry)
	}
	if err != nil {
		failed(err)
		return
	}
	a.hub.Send(u.ID, map[string]any{"type": "sovon:history"})
	writeJSON(w, 200, map[string]int64{"seq": seq})
}
