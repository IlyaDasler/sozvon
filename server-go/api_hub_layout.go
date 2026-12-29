package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"unicode/utf8"

	"sozvon/server/internal/store"
)

type hubLayoutData struct {
	Items []json.RawMessage `json:"items"`
	Pins  []int64           `json:"pins"`
}

var hubFolderID = regexp.MustCompile(`^[a-zA-Z0-9_+-]{1,40}$`)
var hubFolderColor = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)

// Match rail-layout.js. Missing hubs are appended by the client when it
// reconciles membership. Never store another account's hubs or nested folders.
func (data hubLayoutData) valid(ids []int64) bool {
	if data.Items == nil || data.Pins == nil {
		return false
	}
	remaining := make(map[int64]bool, len(ids))
	for _, id := range ids {
		remaining[id] = true
	}
	take := func(id int64) bool {
		if !remaining[id] {
			return false
		}
		remaining[id] = false
		return true
	}
	folders := make(map[string]bool)
	for _, item := range data.Items {
		var id int64
		if json.Unmarshal(item, &id) == nil {
			if !take(id) {
				return false
			}
			continue
		}
		var folder struct {
			Folder    string  `json:"folder"`
			Name      string  `json:"name"`
			Color     *string `json:"color"`
			Collapsed bool    `json:"collapsed"`
			Hubs      []int64 `json:"hubs"`
		}
		dec := json.NewDecoder(bytes.NewReader(item))
		dec.DisallowUnknownFields()
		if dec.Decode(&folder) != nil || len(folder.Hubs) < 2 || !hubFolderID.MatchString(folder.Folder) ||
			folders[folder.Folder] || utf8.RuneCountInString(folder.Name) > 32 ||
			folder.Color != nil && !hubFolderColor.MatchString(*folder.Color) {
			return false
		}
		folders[folder.Folder] = true
		for _, id := range folder.Hubs {
			if !take(id) {
				return false
			}
		}
	}
	for _, id := range data.Pins {
		if unused, member := remaining[id]; !member || unused {
			return false
		}
		delete(remaining, id)
	}
	return true
}

func (a *server) hubLayout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user := r.Context().Value(userKey).(*store.User)
	if r.Method == http.MethodPut {
		var data hubLayoutData
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&data) != nil || dec.Decode(new(any)) != io.EOF {
			fail(400, "Неверный формат раскладки каналов").write(w)
			return
		}
		ids, err := a.store.HubIDsOf(user.ID)
		if err != nil {
			fail(500, "Не удалось проверить список каналов").write(w)
			return
		}
		if !data.valid(ids) {
			fail(400, "Проверь порядок каналов и папки").write(w)
			return
		}
		body, err := json.Marshal(data)
		if err != nil {
			fail(400, "Неверный формат раскладки каналов").write(w)
			return
		}
		revision, err := a.store.SaveHubLayout(user.ID, string(body), r.URL.Query().Get("initial") == "1")
		if err != nil {
			fail(500, "Не удалось сохранить порядок каналов").write(w)
			return
		}
		if revision > 0 {
			result := map[string]any{"layout": data, "revision": revision}
			a.hub.Send(user.ID, map[string]any{"type": "hub:layout", "data": result})
			writeJSON(w, 200, result)
			return
		}
	}
	// GET or a concurrent import that lost the race.
	body, revision, err := a.store.HubLayout(user.ID)
	if err != nil {
		fail(500, "Не удалось загрузить порядок каналов").write(w)
		return
	}
	if revision == 0 {
		body = "null"
	}
	writeJSON(w, 200, map[string]any{"layout": json.RawMessage(body), "revision": revision})
}
