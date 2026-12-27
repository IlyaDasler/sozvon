package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

var errRoomEnvelopeEpoch = errors.New("room envelope uses an unknown key epoch")
var sendIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// validateRoomEnvelope accepts the legacy v1 room envelope (which is tied to a
// conversation-key epoch) and the v4 per-message-key envelope (which is tied to
// the room and authenticated sender instead). V4 deliberately has no epoch.
func validateRoomEnvelope(raw json.RawMessage, roomID, senderID, currentEpoch int64) error {
	var envelope struct {
		Version int    `json:"v"`
		Conv    string `json:"conv"`
		From    int64  `json:"from"`
		Epoch   int64  `json:"epoch"`
		Self    struct {
			Epoch int64 `json:"epoch"`
		} `json:"self"`
		Payload struct {
			IV string `json:"iv"`
			CT string `json:"ct"`
		} `json:"payload"`
		Copies []json.RawMessage `json:"copies"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Version <= 0 {
		return errors.New("invalid room encryption envelope")
	}
	if envelope.Version == 4 {
		if envelope.Conv != "room:"+itoa(roomID) || envelope.From != senderID ||
			envelope.Payload.IV == "" || envelope.Payload.CT == "" || len(envelope.Copies) == 0 {
			return errors.New("invalid v4 room encryption envelope")
		}
		return nil
	}
	epoch := envelope.Epoch
	if epoch == 0 {
		epoch = envelope.Self.Epoch
	}
	if epoch < 1 {
		return errors.New("room encryption envelope has no key epoch")
	}
	if epoch > currentEpoch {
		return errRoomEnvelopeEpoch
	}
	return nil
}

func (a *server) messageJSON(message *store.Message) map[string]any {
	// Вложения и шифрование появятся отдельной фазой; форма как в Node — пустые значения
	body := map[string]any{
		"id":          message.ID,
		"roomId":      message.RoomID,
		"fromId":      message.FromID,
		"text":        message.Text,
		"attachments": a.attachmentsFromJSON(message.Attachments),
		"preview":     previewValue(message.Preview),
		"enc":         encValue(message.Enc),
		"replyTo":     message.ReplyTo,
		"mentionAll":  message.MentionAll,
		"threadRoot":  message.ThreadRoot,
		"editedAt":    message.EditedAt,
		"createdAt":   message.CreatedAt,
		"reactions":   []any{},
		"pinned":      false,
	}
	return body
}

// withMeta добавляет счётчик ответов и автора корня — их Node отдаёт в ответе на отправку и в ленте
func withMeta(body map[string]any, message *store.Message) map[string]any {
	if message.Replies > 0 {
		body["replies"] = message.Replies
	}
	if message.RootFrom != nil {
		body["rootFrom"] = *message.RootFrom
	}
	return body
}

func (a *server) roomMessages(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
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
	var before *int64
	if value := r.URL.Query().Get("before"); value != "" {
		parsed, err := parseInt64(value)
		if err != nil || parsed <= 0 {
			fail(http.StatusBadRequest, "Неверный курсор истории").write(w)
			return
		}
		before = &parsed
	}
	limit := 50
	if value := r.URL.Query().Get("limit"); value != "" {
		if parsed, err := parseInt64(value); err == nil && parsed > 0 && parsed <= 200 {
			limit = int(parsed)
		}
	}
	var list []*store.Message
	if value := r.URL.Query().Get("after"); value != "" {
		after, parseErr := parseInt64(value)
		if parseErr != nil || after < 0 || before != nil || r.URL.Query().Get("includeThreads") == "1" {
			fail(http.StatusBadRequest, "Неверный курсор истории").write(w)
			return
		}
		list, err = a.store.RoomMessagesAfter(roomID, after, limit)
	} else if r.URL.Query().Get("includeThreads") == "1" {
		list, err = a.store.RoomMessagesForHistory(roomID, limit, before)
	} else {
		list, err = a.store.RoomMessages(roomID, limit, before)
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := make([]map[string]any, 0, len(list))
	for _, message := range list {
		item := a.messageJSON(message)
		// в ленте Node показывает счётчик ответов всегда, даже ноль
		item["replies"] = message.Replies
		if message.RootFrom != nil {
			item["rootFrom"] = *message.RootFrom
		}
		body = append(body, item)
	}
	if err := a.enrichRoomMessages(roomID, body, list, user.ID); err != nil {
		fail(http.StatusInternalServerError, "Не удалось загрузить реакции и закрепления").write(w)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) sendRoomMessage(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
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
	until, err := a.store.RoomTimeout(roomID, user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить ограничения комнаты").write(w)
		return
	}
	if until > time.Now().UnixMilli() {
		fail(http.StatusForbidden, "Вас кикнули — пока можно только читать").write(w)
		return
	}
	perms, err := a.store.RoomPerms(roomID, user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить права в комнате").write(w)
		return
	}
	if perms&8 == 0 {
		fail(http.StatusForbidden, "В этой комнате у вас нет права писать").write(w)
		return
	}
	if !a.userLimit(user.ID, "message", a.cfg.MessageRateLimit, 10*time.Second) {
		fail(http.StatusTooManyRequests, "Вы пишете слишком быстро, подождите несколько секунд").write(w)
		return
	}
	var request struct {
		SendID        string          `json:"sendId"`
		Text          string          `json:"text"`
		MentionAll    bool            `json:"mentionAll"`
		MentionIDs    []int64         `json:"mentionIds"`
		ThreadRootID  *int64          `json:"threadRootId"`
		ReplyTo       *int64          `json:"replyTo"`
		ReplyToID     *int64          `json:"replyToId"`
		Enc           json.RawMessage `json:"enc"`
		PreviewURL    string          `json:"previewUrl"`
		AttachmentIDs []string        `json:"attachmentIds"`
		Attachments   []struct {
			ID string `json:"id"`
		} `json:"attachments"`
	}
	// Зашифрованный конверт комнаты несёт копии ключа для всех участников и устройств.
	// Обычный лимит JSON в 16 KiB обрезал такие сообщения при росте состава комнаты.
	if err := decodeLimit(r, &request, 1<<20); err != nil || (request.SendID != "" && !sendIDPattern.MatchString(request.SendID)) {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if request.ReplyTo == nil && request.ReplyToID != nil {
		request.ReplyTo = request.ReplyToID
	}
	for _, id := range request.AttachmentIDs {
		request.Attachments = append(request.Attachments, struct {
			ID string `json:"id"`
		}{ID: id})
	}
	hasEnc := len(request.Enc) > 0 && string(request.Enc) != "null"
	if hasEnc {
		current, err := a.store.ConvEpoch("room:" + itoa(roomID))
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить версию ключа комнаты").write(w)
			return
		}
		if err := validateRoomEnvelope(request.Enc, roomID, user.ID, current); err != nil {
			if errors.Is(err, errRoomEnvelopeEpoch) {
				fail(http.StatusBadRequest, "Такой версии ключа у комнаты нет").write(w)
			} else {
				fail(http.StatusBadRequest, "Неверный зашифрованный конверт").write(w)
			}
			return
		}
	}
	text := strings.TrimSpace(request.Text)
	if len([]rune(text)) > 4000 {
		fail(http.StatusBadRequest, "Сообщение: от 1 до 4000 символов").write(w)
		return
	}

	// Ответ в треде привязываем к корню: если отвечают на ответ — берём его корень
	var threadRoot *int64
	if request.ThreadRootID != nil {
		root, err := a.store.RoomMessageByID(*request.ThreadRootID)
		if err != nil || root.RoomID != roomID {
			fail(http.StatusNotFound, "Сообщение не найдено").write(w)
			return
		}
		target := root.ID
		if root.ThreadRoot != nil {
			target = *root.ThreadRoot
		}
		threadRoot = &target
	}
	if request.ReplyTo != nil {
		repliedTo, err := a.store.RoomMessageByID(*request.ReplyTo)
		if err != nil || repliedTo.RoomID != roomID {
			fail(http.StatusBadRequest, "Сообщение для ответа не найдено в этой комнате").write(w)
			return
		}
	}

	// Вложения: только текстом можно без файлов, пустое сообщение не отправляем
	if text == "" && len(request.Attachments) == 0 && !hasEnc {
		fail(http.StatusBadRequest, "Сообщение: от 1 до 4000 символов").write(w)
		return
	}
	if len(request.Attachments) > maxAttachments {
		fail(http.StatusBadRequest, "Можно прикрепить не больше 10 файлов").write(w)
		return
	}
	var attachments []map[string]any
	attachmentsJSON := ""
	if len(request.Attachments) > 0 {
		resolved, err := a.resolveAttachments(user, request.Attachments)
		if err != nil {
			err.(*apiError).write(w)
			return
		}
		attachments = resolved
		raw, err := json.Marshal(attachments)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось сохранить вложения").write(w)
			return
		}
		attachmentsJSON = string(raw)
	}
	previewJSON := ""
	// Превью ссылки: только если эта ссылка действительно есть в тексте
	if request.PreviewURL != "" && linkInText(text, request.PreviewURL) {
		if preview := a.preview.Fetch(request.PreviewURL); preview != nil {
			if raw, err := json.Marshal(preview); err == nil {
				previewJSON = string(raw)
			}
		}
	}
	envelope := ""
	if hasEnc {
		envelope = string(request.Enc)
	}
	attachmentIDs := make([]string, 0, len(request.Attachments))
	for _, attachment := range request.Attachments {
		attachmentIDs = append(attachmentIDs, attachment.ID)
	}
	if err := a.store.MarkUploadsUsed(attachmentIDs); err != nil {
		fail(http.StatusBadRequest, "Неверное вложение").write(w)
		return
	}
	message, created, err := a.store.CreateRoomMessageOnce(roomID, user.ID, text, request.MentionAll, threadRoot, request.ReplyTo, attachmentsJSON, previewJSON, envelope, request.SendID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось сохранить сообщение целиком").write(w)
		return
	}
	// @username в треде: оставляем только участников комнаты, чтобы нельзя было
	// разослать уведомление постороннему по подделанному id
	mentions := []int64{}
	if len(request.MentionIDs) > 0 && threadRoot != nil {
		if memberIDs, err := a.store.RoomMemberIDs(roomID); err == nil {
			allowed := map[int64]bool{}
			for _, id := range memberIDs {
				allowed[id] = true
			}
			seen := map[int64]bool{}
			for _, id := range request.MentionIDs {
				if allowed[id] && !seen[id] {
					seen[id] = true
					mentions = append(mentions, id)
				}
			}
		}
	}
	if created {
		a.broadcastRoomMessage(roomID, message, request.MentionAll, threadRoot, mentions)
		a.pushRoomMessage(roomID, user.ID, message.ID, threadRoot, text, hasEnc)
	}
	body := withMeta(a.messageJSON(message), message)
	if len(mentions) > 0 {
		body["mentions"] = mentions
	}
	writeJSON(w, http.StatusOK, body)
}

// A device that can still open a legacy v4 message can re-wrap its message key
// for the account identity, allowing future devices to recover that history.
func (a *server) roomMessageAccountCopy(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	messageID, err := parseInt64(chi.URLParam(r, "messageId"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверное сообщение").write(w)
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
	if !a.userLimit(user.ID, "room-key-copy", 120, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много операций восстановления ключей").write(w)
		return
	}
	var request struct {
		SealedKey string `json:"sealedKey"`
	}
	if err := decode(r, &request); err != nil || len(request.SealedKey) == 0 || len(request.SealedKey) > 4096 {
		fail(http.StatusBadRequest, "Неверная копия ключа сообщения").write(w)
		return
	}
	if err := a.store.AddRoomMessageAccountCopy(roomID, messageID, user.ID, request.SealedKey); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		} else if errors.Is(err, store.ErrRoomMessageKeyCopyUnavailable) {
			fail(http.StatusForbidden, "На этом устройстве нет ключа сообщения для восстановления").write(w)
		} else {
			fail(http.StatusInternalServerError, "Не удалось сохранить копию ключа").write(w)
		}
		return
	}
	// A history migration can be initiated by one device while another device
	// of the same account is showing this message as locked. Send the updated
	// encrypted envelope only to this user's sessions; room members must not
	// receive another user's account-wrapped key copy.
	if a.hub != nil {
		if message, err := a.store.RoomMessageByID(messageID); err == nil && message.RoomID == roomID {
			body := withMeta(a.messageJSON(message), message)
			// This is a partial envelope refresh. Omit reaction and pin fields so a
			// transient enrichment failure cannot clear already-rendered chat state.
			delete(body, "reactions")
			delete(body, "pinned")
			a.hub.Send(user.ID, map[string]any{"type": "room:message:edited", "message": body})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *server) threadMessages(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	rootID, err := parseInt64(chi.URLParam(r, "messageId"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверное сообщение").write(w)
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
	root, err := a.store.RoomMessageByID(rootID)
	if err != nil || root.RoomID != roomID {
		fail(http.StatusNotFound, "Сообщение не найдено").write(w)
		return
	}
	list, err := a.store.ThreadMessages(roomID, rootID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := make([]map[string]any, 0, len(list))
	for _, message := range list {
		// В треде Node отдаёт «плоскую» форму без replies/rootFrom
		body = append(body, a.messageJSON(message))
	}
	if err := a.enrichRoomMessages(roomID, body, list, user.ID); err != nil {
		fail(http.StatusInternalServerError, "Не удалось загрузить реакции и закрепления").write(w)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) unread(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	rooms, err := a.store.UnreadRooms(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	dm, err := a.store.UnreadDM(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if dm == nil {
		dm = []map[string]any{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"dm": dm, "rooms": rooms})
}

func (a *server) markRoomRead(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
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
	var request struct {
		LastID int64 `json:"lastId"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if request.LastID < 0 {
		fail(http.StatusBadRequest, "Неверная отметка прочтения").write(w)
		return
	}
	if request.LastID > 0 {
		messageRoomID, _, err := a.store.MessageRoom(request.LastID)
		if err != nil || messageRoomID != roomID {
			fail(http.StatusBadRequest, "Отметка прочтения должна указывать на сообщение этой комнаты").write(w)
			return
		}
	}
	if err := a.store.MarkRoomRead(user.ID, roomID, request.LastID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// encValue — сохранённый зашифрованный конверт как объект (или null)
func encValue(raw string) any {
	if raw == "" {
		return nil
	}
	var value any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return nil
	}
	return value
}

// previewValue — сохранённый предпросмотр ссылки как объект (или null)
func previewValue(raw string) any {
	if raw == "" {
		return nil
	}
	var value any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return nil
	}
	return value
}

// linkInText — ссылка из превью должна быть в самом сообщении
func linkInText(text, rawURL string) bool {
	if text == "" || rawURL == "" {
		return false
	}
	if strings.Contains(text, rawURL) {
		return true
	}
	bare := strings.TrimPrefix(strings.TrimPrefix(rawURL, "https://"), "http://")
	return bare != "" && strings.Contains(text, bare)
}

// readConv — «прочитал переписку до конца»: dm или room, плюс событие себе.
func (a *server) readConv(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	var request struct {
		Conv   string `json:"conv"`
		LastID int64  `json:"lastId"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	parts := strings.SplitN(request.Conv, ":", 2)
	if len(parts) != 2 {
		fail(http.StatusBadRequest, "Неверная переписка").write(w)
		return
	}
	id, err := parseInt64(parts[1])
	if err != nil {
		fail(http.StatusBadRequest, "Неверная переписка").write(w)
		return
	}
	last := request.LastID
	if last < 0 {
		fail(http.StatusBadRequest, "Неверная отметка прочтения").write(w)
		return
	}
	switch parts[0] {
	case "dm":
		if !a.requireDMPeer(w, id, user.ID, "Собеседник не найден") {
			return
		}
		last, err = a.store.MarkDMReadThrough(user.ID, id, last)
		if errors.Is(err, store.ErrNotFound) {
			fail(http.StatusBadRequest, "Неверная отметка прочтения").write(w)
			return
		}
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
	case "room":
		member, err := a.store.IsRoomMember(id, user.ID)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить доступ к комнате").write(w)
			return
		}
		if !member {
			fail(http.StatusNotFound, "Комната не найдена").write(w)
			return
		}
		if last == 0 {
			// Older clients include all current thread replies when opening a room.
			last, err = a.store.RoomNewestMessageID(id)
			if err != nil {
				fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
				return
			}
		} else if messageRoom, _, err := a.store.MessageRoom(last); err != nil || messageRoom != id {
			fail(http.StatusBadRequest, "Неверная отметка прочтения").write(w)
			return
		}
		if err := a.store.MarkRoomRead(user.ID, id, last); err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
	default:
		fail(http.StatusBadRequest, "Неверная переписка").write(w)
		return
	}
	a.hub.Send(user.ID, map[string]any{"type": "read", "conv": request.Conv, "lastId": last})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
