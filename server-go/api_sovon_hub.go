package main

import (
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

func (a *server) setAssistant(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	id, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || !a.store.OwnsHub(id, user.ID) {
		fail(403, "Только создатель канала может изменить роль Совона.").write(w)
		return
	}
	var input struct {
		Enabled *bool `json:"enabled"`
		store.AssistantRole
	}
	if decodeLimit(r, &input, 4096) != nil || input.Enabled == nil || !input.Valid() || !*input.Enabled && input.AssistantRole != (store.AssistantRole{}) {
		fail(400, "Проверь настройки роли.").write(w)
		return
	}
	if !a.userLimit(user.ID, "sovon-role", 20, time.Minute) {
		fail(429, "Попробуй через минуту.").write(w)
		return
	}
	if err = a.store.SetAssistant(id, user.ID, *input.Enabled, input.AssistantRole); err != nil {
		fail(409, "Невозможно изменить роль. Обнови канал.").write(w)
		return
	}
	hub := a.hubOr404(w, id)
	if hub == nil {
		return
	}
	a.broadcastHub(id)
	writeJSON(w, 200, a.hubJSON(hub))
}

func (a *server) authorizeMusic(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	session := r.Context().Value(sessionKey).(*store.Session)
	hub, err := parseInt64(chi.URLParam(r, "id"))
	var in struct {
		Room   int64 `json:"room"`
		Online bool  `json:"online"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512))
	dec.DisallowUnknownFields()
	if err != nil || dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF || in.Room <= 0 {
		fail(400, "Выбери голосовую комнату.").write(w)
		return
	}
	if !a.userLimit(user.ID, "sovon-music", 30, time.Minute) {
		fail(429, "Подожди минуту.").write(w)
		return
	}
	if !a.canPlayMusic(user.ID, session.ID, hub, in.Room, in.Online) {
		fail(403, "Музыка недоступна. Проверь роль и подключение к голосовой.").write(w)
		return
	}
	writeJSON(w, 200, map[string]bool{"allowed": true})
}

func (a *server) canPlayMusic(user int64, sid string, hub, roomID int64, online bool) bool {
	part := a.voice.participant(roomID, user)
	if part == nil || part.conn == nil || sid == "" || part.sid != sid || part.perms&2 == 0 {
		return false
	}
	role, err := a.store.Assistant(hub)
	if err != nil || role == nil || online && !role.Playlists || !online && !role.Music {
		return false
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil || room.Kind != "voice" || room.HubID == nil || *room.HubID != hub {
		return false
	}
	perms, reason := a.voicePermissions(roomID, user)
	return reason == "" && perms&2 != 0 && a.store.CanHostMusic(hub, user, role.AssistantRules)
}

func (a *server) canAskAssistant(user, roomID int64, cloud bool) bool {
	return a.assistantForQuestion(user, roomID, cloud) != nil
}

func (a *server) assistantForQuestion(user, roomID int64, cloud bool) *store.AssistantRole {
	perms, err := a.store.RoomPerms(roomID, user)
	if err != nil || perms&8 == 0 {
		return nil
	}
	until, err := a.store.RoomTimeout(roomID, user)
	if err != nil || until > time.Now().UnixMilli() {
		return nil
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil || room == nil || room.HubID == nil {
		return nil
	}
	hub := *room.HubID
	role, err := a.store.Assistant(hub)
	if err != nil || role == nil || !role.Replies || cloud && !role.Cloud || role.AdminOnly && !a.store.CanLeadAssistant(hub, user, role.GuestRole) {
		return nil
	}
	return role
}
