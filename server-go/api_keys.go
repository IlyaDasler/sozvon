package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

// Ключи сквозного шифрования: сервер хранит только запечатанные конверты.

var (
	errInvalidConversation  = errors.New("invalid conversation")
	errConversationNotFound = errors.New("conversation not found")
)

func convKeyRecipientHash(publicKey string) string {
	if publicKey == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(publicKey))
	return hex.EncodeToString(sum[:])
}

func (a *server) convMembers(conv string, userID int64) ([]int64, error) {
	if strings.HasPrefix(conv, "room:") {
		roomID, err := strconv.ParseInt(strings.TrimPrefix(conv, "room:"), 10, 64)
		if err != nil {
			return nil, errInvalidConversation
		}
		member, err := a.store.IsRoomMember(roomID, userID)
		if err != nil {
			return nil, err
		}
		if !member {
			return nil, errConversationNotFound
		}
		ids, err := a.store.RoomMemberIDs(roomID)
		if err != nil {
			return nil, err
		}
		return ids, nil
	}
	if strings.HasPrefix(conv, "dm:") {
		// Формат клиента: dm:<id>-<id>; на всякий случай принимаем и dm:<id>:<id>
		raw := strings.TrimPrefix(conv, "dm:")
		raw = strings.ReplaceAll(raw, ":", "-")
		parts := strings.Split(raw, "-")
		if len(parts) != 2 {
			return nil, errInvalidConversation
		}
		first, err1 := strconv.ParseInt(parts[0], 10, 64)
		second, err2 := strconv.ParseInt(parts[1], 10, 64)
		if err1 != nil || err2 != nil || (userID != first && userID != second) {
			return nil, errConversationNotFound
		}
		friends, err := a.store.AreFriends(first, second)
		if err != nil {
			return nil, err
		}
		if !friends {
			return nil, errConversationNotFound
		}
		return []int64{first, second}, nil
	}
	return nil, errInvalidConversation
}

func (a *server) convKeys(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	conv := chi.URLParam(r, "conv")
	members, err := a.convMembers(conv, user.ID)
	if err != nil {
		if errors.Is(err, errConversationNotFound) || errors.Is(err, errInvalidConversation) {
			fail(http.StatusNotFound, "Переписка не найдена").write(w)
		} else {
			fail(http.StatusInternalServerError, "Не удалось проверить доступ к переписке").write(w)
		}
		return
	}
	epoch, err := a.store.ConvEpoch(conv)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось загрузить ключи переписки").write(w)
		return
	}
	if r.Method == http.MethodGet {
		mine, err := a.store.ConvKeysMine(conv, user.ID)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось загрузить ключи переписки").write(w)
			return
		}
		holders, err := a.store.ConvKeyHolders(conv, epoch)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось загрузить участников ключа переписки").write(w)
			return
		}
		missing := make([]int64, 0)
		for _, id := range members {
			holder := false
			for _, h := range holders {
				if h == id {
					holder = true
					break
				}
			}
			member, err := a.store.UserByID(id)
			if err != nil {
				fail(http.StatusInternalServerError, "Не удалось загрузить участников переписки").write(w)
				return
			}
			if member.PublicKey == "" {
				continue
			}
			storedHash, err := a.store.ConvKeyRecipientHash(conv, id, epoch)
			if err != nil {
				fail(http.StatusInternalServerError, "Не удалось проверить ключи переписки").write(w)
				return
			}
			if !holder || storedHash != convKeyRecipientHash(member.PublicKey) {
				missing = append(missing, id)
			}
		}
		rotate := false
		for _, h := range holders {
			found := false
			for _, id := range members {
				if id == h {
					found = true
					break
				}
			}
			if !found {
				rotate = true
			}
		}
		body := map[string]any{"epoch": epoch, "mine": mine, "missing": missing, "rotate": rotate}
		writeJSON(w, http.StatusOK, body)
		return
	}
	var request struct {
		Epoch     int64                      `json:"epoch"`
		Sealed    map[string]json.RawMessage `json:"sealed"`
		KeyHashes map[string]string          `json:"keyHashes"`
	}
	if err := decode(r, &request); err != nil || request.Epoch < 1 || len(request.Sealed) == 0 {
		fail(http.StatusBadRequest, "Неверные ключи").write(w)
		return
	}
	current, err := a.store.ConvEpoch(conv)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить версию ключа переписки").write(w)
		return
	}
	if request.Epoch > current+1 {
		fail(http.StatusConflict, "Версия ключа устарела — обновите ключи").write(w)
		return
	}
	sealed := map[int64]string{}
	recipientHashes := map[int64]string{}
	for key, value := range request.Sealed {
		id, err := strconv.ParseInt(key, 10, 64)
		if err != nil {
			fail(http.StatusBadRequest, "Неверные ключи").write(w)
			return
		}
		allowed := false
		for _, member := range members {
			if member == id {
				allowed = true
				break
			}
		}
		if !allowed {
			fail(http.StatusBadRequest, "Запечатать ключ можно только участникам переписки").write(w)
			return
		}
		member, err := a.store.UserByID(id)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить ключ участника").write(w)
			return
		}
		keyHash := convKeyRecipientHash(member.PublicKey)
		if request.KeyHashes != nil {
			providedHash, ok := request.KeyHashes[key]
			if !ok || providedHash != keyHash {
				fail(http.StatusConflict, "Ключ участника изменился — обновите список участников и повторите отправку").write(w)
				return
			}
		}
		envelope := string(value)
		var plain string
		if json.Unmarshal(value, &plain) == nil {
			envelope = plain
		}
		sealed[id] = envelope
		recipientHashes[id] = keyHash
	}
	if request.Epoch == current+1 {
		if _, ok := sealed[user.ID]; !ok {
			fail(http.StatusBadRequest, "Новую версию ключа запечатайте и для себя").write(w)
			return
		}
	} else {
		mine, err := a.store.ConvKeyMine(conv, user.ID, request.Epoch)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить ключ переписки").write(w)
			return
		}
		if mine == "" {
			fail(http.StatusForbidden, "Поделиться можно только ключом, который есть у вас").write(w)
			return
		}
	}
	if err := a.store.AddConvKeys(conv, request.Epoch, user.ID, sealed, recipientHashes); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Return the accepted envelope from storage. Concurrent devices may submit
	// different keys for one epoch; the sender must use the canonical stored copy.
	acceptedSealed, err := a.store.ConvKeyMine(conv, user.ID, request.Epoch)
	if err != nil || acceptedSealed == "" {
		fail(http.StatusInternalServerError, "Не удалось подтвердить сохранение ключа переписки").write(w)
		return
	}
	// Как в Node: участники переписки узнают, что появилась новая версия ключа
	for _, member := range members {
		a.hub.Send(member, map[string]any{"type": "keys:updated", "conv": conv})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "acceptedEpoch": request.Epoch, "acceptedSealed": acceptedSealed,
	})
}
