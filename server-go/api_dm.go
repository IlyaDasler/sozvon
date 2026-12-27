package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

// Личные переписки: история, отправка, правка и удаление (шифрование — конверт внутри).

func (a *server) dmJSON(message *store.DMMessage) map[string]any {
	body := map[string]any{
		"id":          message.ID,
		"fromId":      message.FromID,
		"toId":        message.ToID,
		"text":        message.Text,
		"attachments": a.attachmentsFromJSON(message.Attachments),
		"preview":     nil,
		"enc":         encValue(message.Enc),
		"replyTo":     message.ReplyTo,
		"mentionAll":  message.MentionAll,
		"threadRoot":  message.ThreadRoot,
		"editedAt":    message.EditedAt,
		"createdAt":   message.CreatedAt,
	}
	if message.Preview != "" {
		var preview any
		if json.Unmarshal([]byte(message.Preview), &preview) == nil {
			body["preview"] = preview
		}
	}
	return body
}

func (a *server) addDMMessageAccountCopy(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, err := parseInt64(chi.URLParam(r, "peerId"))
	if err != nil || peerID == user.ID || !a.requireDMPeer(w, peerID, user.ID, "Собеседник не найден") {
		return
	}
	messageID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверное сообщение").write(w)
		return
	}
	message, err := a.store.DMByID(messageID)
	if err != nil || message.FromID != peerID || message.ToID != user.ID {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if !a.userLimit(user.ID, "dm-key-copy", 120, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много запросов синхронизации ключей").write(w)
		return
	}
	var request struct {
		DeviceHash string `json:"deviceHash"`
		SealedKey  string `json:"sealedKey"`
	}
	if err := decode(r, &request); err != nil || len(request.SealedKey) == 0 || len(request.SealedKey) > 4096 || len(request.DeviceHash) != 64 {
		fail(http.StatusBadRequest, "Неверная копия ключа").write(w)
		return
	}
	if _, err := hex.DecodeString(request.DeviceHash); err != nil {
		fail(http.StatusBadRequest, "Неверная копия ключа").write(w)
		return
	}
	if err := a.store.AddDMMessageAccountCopy(messageID, user.ID, request.DeviceHash, request.SealedKey); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		case errors.Is(err, store.ErrDMMessageKeyCopyUnavailable):
			fail(http.StatusForbidden, "Нет доступной копии ключа для этого аккаунта").write(w)
		default:
			fail(http.StatusInternalServerError, "Не удалось сохранить копию ключа").write(w)
		}
		return
	}
	updated, err := a.store.DMByID(messageID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось прочитать сообщение").write(w)
		return
	}
	body := a.dmJSON(updated)
	if a.hub != nil {
		a.hub.Send(user.ID, map[string]any{"type": "message:edited", "message": body})
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) dmPeer(peerID, userID int64) (*store.User, error) {
	if peerID == userID {
		return nil, store.ErrNotFound
	}
	friends, err := a.store.AreFriends(userID, peerID)
	if err != nil {
		return nil, err
	}
	if !friends {
		return nil, store.ErrNotFound
	}
	peer, err := a.store.UserByID(peerID)
	if err != nil {
		return nil, err
	}
	return peer, nil
}

func (a *server) requireDMPeer(w http.ResponseWriter, peerID, userID int64, message string) bool {
	_, err := a.dmPeer(peerID, userID)
	if err == nil {
		return true
	}
	if errors.Is(err, store.ErrNotFound) {
		fail(http.StatusNotFound, message).write(w)
	} else {
		fail(http.StatusInternalServerError, "Не удалось проверить собеседника").write(w)
	}
	return false
}

func dmMessageBelongsToChat(message *store.DMMessage, userID, peerID int64) bool {
	return message != nil && ((message.FromID == userID && message.ToID == peerID) ||
		(message.FromID == peerID && message.ToID == userID))
}

func (a *server) dmMessages(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, err := parseInt64(chi.URLParam(r, "peerId"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный собеседник").write(w)
		return
	}
	if !a.requireDMPeer(w, peerID, user.ID, "Собеседник не найден") {
		return
	}
	before := int64(0)
	after := int64(0)
	if value := r.URL.Query().Get("after"); value != "" {
		after, err = strconv.ParseInt(value, 10, 64)
		if err != nil || after < 0 || r.URL.Query().Get("before") != "" {
			fail(http.StatusBadRequest, "Неверный курсор истории").write(w)
			return
		}
	}
	if value := r.URL.Query().Get("before"); value != "" {
		before, err = strconv.ParseInt(value, 10, 64)
		if err != nil || before <= 0 {
			fail(http.StatusBadRequest, "Неверный курсор истории").write(w)
			return
		}
	}
	limit := 50
	var list []*store.DMMessage
	if r.URL.Query().Get("after") != "" {
		list, err = a.store.DMHistoryAfter(user.ID, peerID, after, limit)
	} else {
		list, err = a.store.DMHistory(user.ID, peerID, before, limit)
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := make([]map[string]any, 0, len(list))
	for _, message := range list {
		body = append(body, a.dmJSON(message))
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) sendDM(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, err := parseInt64(chi.URLParam(r, "peerId"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный собеседник").write(w)
		return
	}
	if !a.requireDMPeer(w, peerID, user.ID, "Собеседник не найден") {
		return
	}
	if !a.userLimit(user.ID, "message", a.cfg.MessageRateLimit, 10*time.Second) {
		fail(http.StatusTooManyRequests, "Вы пишете слишком быстро, подождите несколько секунд").write(w)
		return
	}
	var request struct {
		SendID        string          `json:"sendId"`
		Text          string          `json:"text"`
		Enc           json.RawMessage `json:"enc"`
		PreviewURL    string          `json:"previewUrl"`
		AttachmentIDs []string        `json:"attachmentIds"`
		ReplyToID     *int64          `json:"replyToId"`
	}
	if err := decode(r, &request); err != nil || (request.SendID != "" && !sendIDPattern.MatchString(request.SendID)) {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	text := request.Text
	hasEnc := len(request.Enc) > 0 && string(request.Enc) != "null"
	if len([]rune(text)) > 4000 {
		fail(http.StatusBadRequest, "Сообщение: не больше 4000 символов").write(w)
		return
	}
	if !hasEnc && text == "" && len(request.AttachmentIDs) == 0 {
		fail(http.StatusBadRequest, "Напишите сообщение или прикрепите файл").write(w)
		return
	}
	if len(request.AttachmentIDs) > maxAttachments {
		fail(http.StatusBadRequest, "Можно прикрепить не больше 10 файлов").write(w)
		return
	}
	if request.ReplyToID != nil {
		repliedTo, err := a.store.DMByID(*request.ReplyToID)
		if err != nil || !((repliedTo.FromID == user.ID && repliedTo.ToID == peerID) || (repliedTo.FromID == peerID && repliedTo.ToID == user.ID)) {
			fail(http.StatusBadRequest, "Сообщение для ответа не найдено в этой переписке").write(w)
			return
		}
	}
	envelope := ""
	if hasEnc {
		envelope = string(request.Enc)
	}
	attachments := "[]"
	if len(request.AttachmentIDs) > 0 {
		ids := make([]struct {
			ID string `json:"id"`
		}, 0, len(request.AttachmentIDs))
		for _, id := range request.AttachmentIDs {
			ids = append(ids, struct {
				ID string `json:"id"`
			}{ID: id})
		}
		resolved, err := a.resolveAttachments(user, ids)
		if err != nil {
			fail(http.StatusBadRequest, "Неверное вложение").write(w)
			return
		}
		if raw, err := json.Marshal(resolved); err == nil {
			attachments = string(raw)
		}
	}
	previewJSON := ""
	if request.PreviewURL != "" && linkInText(text, request.PreviewURL) {
		if preview := a.preview.Fetch(request.PreviewURL); preview != nil {
			if raw, err := json.Marshal(preview); err == nil {
				previewJSON = string(raw)
			}
		}
	}
	if err := a.store.MarkUploadsUsed(request.AttachmentIDs); err != nil {
		fail(http.StatusBadRequest, "Неверное вложение").write(w)
		return
	}
	message, created, err := a.store.InsertDMOnce(user.ID, peerID, text, attachments, previewJSON, envelope, request.ReplyToID, request.SendID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := a.dmJSON(message)
	if created {
		event := map[string]any{"type": "message", "message": body}
		a.hub.Send(user.ID, event)
		a.hub.Send(peerID, event)
		a.pushDM(user.ID, peerID, message.ID, text, envelope != "")
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) editDM(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	messageID, _ := parseInt64(chi.URLParam(r, "id"))
	message, err := a.store.DMByID(messageID)
	if err != nil || message.FromID != user.ID {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	var request struct {
		Enc json.RawMessage `json:"enc"`
	}
	if err := decode(r, &request); err != nil || len(request.Enc) == 0 {
		fail(http.StatusBadRequest, "Неверный зашифрованный конверт").write(w)
		return
	}
	updated, err := a.store.SetDMEnc(messageID, string(request.Enc))
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	event := map[string]any{"type": "message:edited", "message": a.dmJSON(updated)}
	a.hub.Send(user.ID, event)
	a.hub.Send(message.ToID, event)
	writeJSON(w, http.StatusOK, a.dmJSON(updated))
}

func (a *server) deleteDM(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	messageID, _ := parseInt64(chi.URLParam(r, "id"))
	message, err := a.store.DMByID(messageID)
	if err != nil || (message.FromID != user.ID && message.ToID != user.ID) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if err := a.store.DeleteDM(messageID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	event := map[string]any{"type": "message:deleted", "id": messageID, "fromId": message.FromID, "toId": message.ToID}
	a.hub.Send(message.FromID, event)
	a.hub.Send(message.ToID, event)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

var _ = time.Now

// dmPins — закреплённые сообщения переписки (пока пусто, как только закрепов нет)
func (a *server) dmPins(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, _ := parseInt64(chi.URLParam(r, "peerId"))
	if !a.requireDMPeer(w, peerID, user.ID, "Собеседник не найден") {
		return
	}
	ids, err := a.store.DMPinnedIDs(user.ID, peerID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		message, err := a.store.DMByID(id)
		if errors.Is(err, store.ErrNotFound) {
			continue // The message was removed after the pin IDs were read.
		}
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		item := a.dmJSON(message)
		item["pinned"] = true
		body = append(body, item)
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) dmPin(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, _ := parseInt64(chi.URLParam(r, "peerId"))
	messageID, _ := parseInt64(chi.URLParam(r, "id"))
	if !a.requireDMPeer(w, peerID, user.ID, "Собеседник не найден") {
		return
	}
	message, err := a.store.DMByID(messageID)
	if err != nil || !dmMessageBelongsToChat(message, user.ID, peerID) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	pinned := r.Method == http.MethodPut
	if pinned {
		err = a.store.AddPin("dm", peerID, messageID, user.ID)
	} else {
		err = a.store.RemovePin("dm", messageID)
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.hub.Send(user.ID, map[string]any{"type": "message:pinned", "id": messageID, "peerId": peerID, "pinned": pinned})
	a.hub.Send(peerID, map[string]any{"type": "message:pinned", "id": messageID, "peerId": user.ID, "pinned": pinned})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
func (a *server) dmReactions(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	peerID, _ := parseInt64(chi.URLParam(r, "peerId"))
	messageID, _ := parseInt64(chi.URLParam(r, "id"))
	if !a.requireDMPeer(w, peerID, user.ID, "Собеседник не найден") {
		return
	}
	message, err := a.store.DMByID(messageID)
	if err != nil || !dmMessageBelongsToChat(message, user.ID, peerID) {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	if r.Method == http.MethodGet {
		list, err := a.store.ReactionUsers("dm", messageID)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		named := make([]map[string]any, 0, len(list))
		for _, group := range list {
			users := make([]map[string]any, 0)
			if ids, ok := group["userIds"].([]int64); ok {
				for _, id := range ids {
					member, err := a.store.UserByID(id)
					if errors.Is(err, store.ErrNotFound) {
						continue // A removed account may outlive its reaction row briefly.
					}
					if err != nil {
						fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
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
	if err := decode(r, &request); err != nil || request.Emoji == "" || len([]rune(request.Emoji)) > 8 {
		fail(http.StatusBadRequest, "Неверный смайлик").write(w)
		return
	}
	if !a.userLimit(user.ID, "reaction", 60, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много реакций, попробуйте позже").write(w)
		return
	}
	view, err := a.store.ToggleReactionViews("dm", messageID, user.ID, request.Emoji)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.hub.Send(user.ID, map[string]any{"type": "message:reactions", "id": messageID, "peerId": peerID, "reactions": view(user.ID)})
	a.hub.Send(peerID, map[string]any{"type": "message:reactions", "id": messageID, "peerId": user.ID, "reactions": view(peerID)})
	writeJSON(w, http.StatusOK, view(user.ID))
}
