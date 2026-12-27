package main

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"sozvon/server/internal/store"
)

func (a *server) adminBlockChannel(w http.ResponseWriter, r *http.Request) {
	if !a.requireAdminPermission(r, store.AdminPermChannelsEdit) {
		fail(http.StatusForbidden, "Нет права блокировать каналы").write(w)
		return
	}
	kind := chiURLParam(r, "kind")
	id, err := strconv.ParseInt(chiURLParam(r, "id"), 10, 64)
	if err != nil || id <= 0 || (kind != "hub" && kind != "room") {
		fail(http.StatusBadRequest, "Неверный канал или комната").write(w)
		return
	}
	var body struct {
		Blocked *bool  `json:"blocked"`
		Reason  string `json:"reason"`
	}
	if err := decode(r, &body); err != nil || body.Blocked == nil {
		fail(http.StatusBadRequest, "Укажите, нужно ли заблокировать канал").write(w)
		return
	}
	reason := strings.TrimSpace(body.Reason)
	if n := utf8.RuneCountInString(reason); n < 3 || n > 2000 {
		fail(http.StatusBadRequest, "Укажите причину от 3 до 2000 символов").write(w)
		return
	}
	if err := a.store.SetChannelBlocked(kind, id, *body.Blocked); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(http.StatusNotFound, "Канал или комната не найдены").write(w)
		} else {
			fail(http.StatusInternalServerError, "Не удалось изменить блокировку").write(w)
		}
		return
	}
	action := "channel.unblock"
	if *body.Blocked {
		action = "channel.block"
	}
	a.audit(r, action, kind, id, reason, nil)
	a.notifyChannelModeration(kind, id, *body.Blocked)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "blocked": *body.Blocked})
}

func (a *server) notifyChannelModeration(kind string, id int64, blocked bool) {
	if !blocked {
		if a.hub == nil {
			return
		}
		if kind == "hub" {
			a.broadcastHub(id)
			a.broadcastHubRooms(id)
		} else {
			a.notifyRoom(id)
		}
		return
	}
	rooms, members, err := a.store.RoomsAndMembersForModeration(kind, id)
	if err != nil {
		slogWarn("channel moderation notifications", err)
		return
	}
	for _, roomID := range rooms {
		if a.voice != nil && a.voice.closeRoom(roomID, "moderated") == "sfu" {
			slogWarn("close blocked LiveKit room", a.livekit.DeleteRoom(roomID))
		}
	}
	if a.hub == nil {
		return
	}
	event := map[string]any{"type": "room:removed", "roomId": id, "reason": "moderated"}
	if kind == "hub" {
		event = map[string]any{"type": "hub:removed", "hubId": id, "reason": "moderated"}
	}
	for _, userID := range members {
		a.hub.Send(userID, event)
	}
}
