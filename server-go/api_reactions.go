package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

// Реакции, пины, правка и удаление сообщений в комнате.

func (a *server) enrichRoomMessages(roomID int64, bodies []map[string]any, messages []*store.Message, viewer int64) error {
	ids := make([]int64, 0, len(messages))
	for _, message := range messages {
		ids = append(ids, message.ID)
	}
	reactions, err := a.store.ReactionsFor("room", ids, viewer)
	if err != nil {
		return err
	}
	pinned, err := a.store.PinnedSet("room", roomID)
	if err != nil {
		return err
	}
	for index, body := range bodies {
		if index >= len(messages) {
			break
		}
		id := messages[index].ID
		list := reactions[id]
		if list == nil {
			list = []map[string]any{}
		}
		body["reactions"] = list
		body["pinned"] = pinned[id]
	}
	return nil
}

func (a *server) roomMessageReactions(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, roomErr := parseInt64(chi.URLParam(r, "id"))
	messageID, messageErr := parseInt64(chi.URLParam(r, "messageId"))
	if roomErr != nil || messageErr != nil || roomID <= 0 || messageID <= 0 {
		fail(http.StatusBadRequest, "Неверные параметры").write(w)
		return
	}
	member, err := a.store.IsRoomMember(roomID, user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить доступ к комнате").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	roomMessageRoom, _, err := a.store.MessageRoom(messageID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && roomMessageRoom != roomID) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить сообщение").write(w)
		return
	}
	if r.Method == http.MethodGet {
		// Канал может скрывать, кто поставил реакцию
		room, err := a.store.RoomByID(roomID)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить настройки комнаты").write(w)
			return
		}
		if room.HubID != nil {
			hub, err := a.store.HubByID(*room.HubID)
			if err != nil {
				fail(http.StatusInternalServerError, "Не удалось проверить настройки канала").write(w)
				return
			}
			if !hub.ReactionsVisible {
				fail(http.StatusForbidden, "В этом канале скрыто, кто поставил реакцию").write(w)
				return
			}
		}
		list, err := a.store.ReactionUsers("room", messageID)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		// Клиент ждёт имена: [{emoji, users:[…]}], а не только id
		named := make([]map[string]any, 0, len(list))
		for _, group := range list {
			users := make([]map[string]any, 0)
			if ids, ok := group["userIds"].([]int64); ok {
				for _, id := range ids {
					member, err := a.store.UserByID(id)
					if errors.Is(err, store.ErrNotFound) {
						continue
					}
					if err != nil {
						fail(http.StatusInternalServerError, "Не удалось загрузить участников реакции").write(w)
						return
					}
					users = append(users, a.publicUser(member))
				}
			}
			named = append(named, map[string]any{"emoji": group["emoji"], "users": users})
		}
		writeJSON(w, http.StatusOK, named)
		return
	}
	var request struct {
		Emoji string `json:"emoji"`
	}
	if err := decode(r, &request); err != nil || request.Emoji == "" || len(request.Emoji) > 64 {
		fail(http.StatusBadRequest, "Неверная реакция").write(w)
		return
	}
	custom := strings.HasPrefix(request.Emoji, "e:") || strings.HasPrefix(request.Emoji, "p:")
	if (custom && !a.store.ValidHubReaction(roomID, user.ID, request.Emoji)) || (!custom && len([]rune(request.Emoji)) > 8) {
		fail(http.StatusBadRequest, "Неверный смайлик").write(w)
		return
	}
	if !a.userLimit(user.ID, "reaction", 60, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много реакций, попробуйте позже").write(w)
		return
	}
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось получить участников комнаты").write(w)
		return
	}
	view, err := a.store.ToggleReactionViews("room", messageID, user.ID, request.Emoji)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	for _, id := range ids {
		a.hub.Send(id, map[string]any{"type": "room:message:reactions", "id": messageID, "roomId": roomID, "reactions": view(id)})
	}
	writeJSON(w, http.StatusOK, view(user.ID))
}

func (a *server) roomPins(w http.ResponseWriter, _ *http.Request) {
	// GET /rooms/{id}/pins обрабатывается ниже с проверкой участника
}

func (a *server) roomPinsList(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || roomID <= 0 {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	member, err := a.store.IsRoomMember(roomID, user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить доступ к комнате").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	ids, err := a.store.PinnedIDs("room", roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	messages := make([]*store.Message, 0, len(ids))
	for _, id := range ids {
		message, err := a.store.RoomMessageByID(id)
		if errors.Is(err, store.ErrNotFound) || errors.Is(err, sql.ErrNoRows) {
			continue // The message was removed after the pinned IDs were read.
		}
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось загрузить закреплённые сообщения").write(w)
			return
		}
		if message.RoomID != roomID {
			continue // Ignore stale/corrupt pin rows that point at another room.
		}
		messages = append(messages, message)
	}
	bodies := make([]map[string]any, 0, len(messages))
	for _, message := range messages {
		body := a.messageJSON(message)
		body["replies"] = message.Replies
		bodies = append(bodies, body)
	}
	if err := a.enrichRoomMessages(roomID, bodies, messages, user.ID); err != nil {
		fail(http.StatusInternalServerError, "Не удалось загрузить реакции и закрепления").write(w)
		return
	}
	writeJSON(w, http.StatusOK, bodies)
}

func (a *server) roomPin(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, roomErr := parseInt64(chi.URLParam(r, "id"))
	messageID, messageErr := parseInt64(chi.URLParam(r, "messageId"))
	if roomErr != nil || messageErr != nil || roomID <= 0 || messageID <= 0 {
		fail(http.StatusBadRequest, "Неверные параметры").write(w)
		return
	}
	member, err := a.store.IsRoomMember(roomID, user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить доступ к комнате").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	roomIDOfMessage, _, err := a.store.MessageRoom(messageID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && roomIDOfMessage != roomID) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить сообщение").write(w)
		return
	}
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось получить участников комнаты").write(w)
		return
	}
	pinned := r.Method == http.MethodPut
	if pinned {
		err = a.store.AddPin("room", roomID, messageID, user.ID)
	} else {
		err = a.store.RemovePin("room", messageID)
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	event := map[string]any{"type": "room:message:pinned", "id": messageID, "pinned": pinned, "roomId": roomID}
	for _, id := range ids {
		a.hub.Send(id, event)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *server) roomEditMessage(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, roomErr := parseInt64(chi.URLParam(r, "id"))
	messageID, messageErr := parseInt64(chi.URLParam(r, "messageId"))
	if roomErr != nil || messageErr != nil || roomID <= 0 || messageID <= 0 {
		fail(http.StatusBadRequest, "Неверные параметры").write(w)
		return
	}
	member, err := a.store.IsRoomMember(roomID, user.ID)
	if err != nil || !member {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	messageRoomID, fromID, err := a.store.MessageRoom(messageID)
	if err != nil || messageRoomID != roomID {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if fromID != user.ID {
		fail(http.StatusForbidden, "Изменить можно только своё сообщение").write(w)
		return
	}
	var request struct {
		Enc json.RawMessage `json:"enc"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if len(request.Enc) == 0 || string(request.Enc) == "null" {
		fail(http.StatusBadRequest, "Неверный зашифрованный конверт").write(w)
		return
	}
	message, err := a.store.RoomMessageByID(messageID)
	if errors.Is(err, store.ErrNotFound) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось загрузить сообщение").write(w)
		return
	}
	before := withMeta(a.messageJSON(message), message)
	if err := a.enrichRoomMessages(roomID, []map[string]any{before}, []*store.Message{message}, user.ID); err != nil {
		fail(http.StatusInternalServerError, "Не удалось загрузить реакции и закрепления").write(w)
		return
	}
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось получить участников комнаты").write(w)
		return
	}
	message, err = a.store.SetMessageEnc(messageID, string(request.Enc))
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := withMeta(a.messageJSON(message), message)
	body["reactions"] = before["reactions"]
	body["pinned"] = before["pinned"]
	for _, id := range ids {
		a.hub.Send(id, map[string]any{"type": "room:message:edited", "message": body})
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) roomDeleteMessage(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, roomErr := parseInt64(chi.URLParam(r, "id"))
	messageID, messageErr := parseInt64(chi.URLParam(r, "messageId"))
	if roomErr != nil || messageErr != nil || roomID <= 0 || messageID <= 0 {
		fail(http.StatusBadRequest, "Неверные параметры").write(w)
		return
	}
	messageRoomID, fromID, err := a.store.MessageRoom(messageID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && messageRoomID != roomID) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить сообщение").write(w)
		return
	}
	member, err := a.store.IsRoomMember(roomID, user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить доступ к комнате").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	if fromID != user.ID {
		room, err := a.store.RoomByID(roomID)
		if errors.Is(err, store.ErrNotFound) {
			fail(http.StatusNotFound, "Комната не найдена").write(w)
			return
		}
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить права в комнате").write(w)
			return
		}
		if !a.roomManager(room, user.ID) {
			fail(http.StatusForbidden, "Удалять чужие сообщения может только тот, кто настраивает комнату").write(w)
			return
		}
	}
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось получить участников комнаты").write(w)
		return
	}
	if err := a.store.DeleteMessage(messageID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		} else {
			fail(http.StatusInternalServerError, "Не удалось удалить сообщение").write(w)
		}
		return
	}
	for _, id := range ids {
		a.hub.Send(id, map[string]any{"type": "room:message:deleted", "roomId": roomID, "id": messageID})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
