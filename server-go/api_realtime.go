package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	CheckOrigin:     checkWebSocketOrigin,
}

// ---------- статусы ----------

func (a *server) visiblePresence(user *store.User) (bool, string) {
	if !a.hub.IsOnline(user.ID) {
		return false, "offline"
	}
	status := user.Status
	if status == "" {
		status = "online"
	}
	if status == "invisible" {
		return false, "offline"
	}
	return true, status
}

// broadcastPresence — друзьям и соседям по каналам, как в Node
func (a *server) broadcastPresence(userID int64) {
	user, err := a.store.UserByID(userID)
	if err != nil {
		return
	}
	online, status := a.visiblePresence(user)
	message := map[string]any{"type": "presence", "userId": userID, "online": online, "status": status}
	ids, err := a.store.RelatedUserIDs(userID)
	if err != nil {
		return
	}
	for _, id := range ids {
		a.hub.Send(id, message)
	}
	// Себе тоже: приложение показывает свой статус из этого события
	a.hub.Send(userID, message)
}

// broadcastMyStatus keeps the account's own clients in sync with stored status,
// including automatic online/idle transitions caused by another device.
func (a *server) broadcastMyStatus(userID int64, status string) {
	a.hub.Send(userID, map[string]any{"type": "me:status", "status": status})
}

// handleAutoStatus — клиент сообщает, что человек давно не активен (или вернулся)
func (a *server) handleAutoStatus(conn *realtime.Conn, user *store.User, message map[string]any) {
	idle, ok := message["idle"].(bool)
	if !ok || conn == nil {
		return
	}
	a.hub.SetIdle(conn, idle)
	a.reconcileAutoStatus(user.ID)
	a.broadcastPresence(user.ID)
}

// reconcileAutoStatus stores the aggregate activity of all live devices.
// Explicit DND and Invisible states are deliberately not auto-overwritten.
func (a *server) reconcileAutoStatus(userID int64) bool {
	a.statusMu.Lock()
	defer a.statusMu.Unlock()
	current, err := a.store.UserByID(userID)
	if err != nil {
		return false
	}
	connected, active := a.hub.Activity(userID)
	allIdle := connected && !active
	nextStatus := ""
	if allIdle && current.Status == "online" {
		nextStatus = "idle"
	} else if active && current.Status == "idle" {
		nextStatus = "online"
	}
	if nextStatus == "" || a.store.UpdateUserStatus(userID, nextStatus) != nil {
		return false
	}
	a.broadcastMyStatus(userID, nextStatus)
	return true
}

// ---------- WebSocket ----------

func (a *server) redeemTicket(value string) (int64, string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	item, exists := a.tickets[value]
	if !exists {
		return 0, "", false
	}
	delete(a.tickets, value)
	if item.expires.Before(time.Now()) {
		return 0, "", false
	}
	return item.userID, item.sid, true
}

func (a *server) websocket(w http.ResponseWriter, r *http.Request) {
	ticket := r.URL.Query().Get("ticket")
	if ticket == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	userID, sid, ok := a.redeemTicket(ticket)
	if !ok {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	session, err := a.store.SessionByID(sid)
	if err != nil || session.UserID != userID {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	user, err := a.store.UserByID(userID)
	if err != nil || user.BannedAt != 0 || user.SuspendedAt != 0 || user.DeletedAt != 0 {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	ws.SetReadLimit(64 * 1024)
	conn := realtime.NewConn(user.ID, sid, ws)
	first := a.hub.Add(conn)
	statusChanged := a.reconcileAutoStatus(user.ID)
	if first || statusChanged {
		a.broadcastPresence(user.ID)
	}

	// Пинг, чтобы замечать оборванные соединения
	done := make(chan struct{})
	socketKey := "socket:" + itoa(user.ID)
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				_ = ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second))
			}
		}
	}()

	for {
		_, raw, err := ws.ReadMessage()
		if err != nil {
			break
		}
		var message map[string]any
		if err := json.Unmarshal(raw, &message); err != nil {
			continue
		}
		// Защита от флуда событиями: как socketRateLimit в Node
		if !a.limits.allow(socketKey, a.cfg.SocketRateLimit, 10*time.Second) {
			break
		}
		kind, _ := message["type"].(string)
		switch kind {
		case "typing":
			a.handleTyping(user, message)
		case "read":
			a.handleRead(user, message)
		case "me:status":
			a.handleStatus(user, message)
		case "status:auto":
			a.handleAutoStatus(conn, user, message)
		case "room:join":
			a.roomJoin(conn, user, message)
		case "room:leave":
			a.roomLeave(conn, user, message)
		case "room:resume":
			a.roomResume(conn, user, message)
		case "room:state":
			a.roomState(conn, user, message)
		case "room:signal":
			a.roomSignal(conn, user, message)
		case "room:preview":
			a.roomPreview(conn, user, message)
		case "room:preview:get":
			a.roomPreviewGet(conn, user, message)
		case "call:invite":
			a.callInvite(conn, user, message)
		case "call:resume":
			a.callResume(conn, user, message)
		case "call:add":
			a.callAdd(conn, user, message)
		case "call:accept":
			a.callAccept(conn, user, message)
		case "call:decline":
			a.callDecline(conn, user, message)
		case "call:hangup":
			a.callHangup(conn, user, message)
		case "signal":
			a.callSignal(conn, user, message)
		}
	}

	close(done)
	conn.CloseRaw()
	// Место в голосовой комнате и в звонке держим, пока идёт окно ожидания:
	// короткий обрыв сети не должен рвать разговор (как pauseMember в Node)
	a.voicePause(conn, user)
	last := a.hub.Remove(conn)
	if last {
		a.userDisconnected(user.ID)
	}
	statusChanged = a.reconcileAutoStatus(user.ID)
	if last || statusChanged {
		a.broadcastPresence(user.ID)
	}
}

func number(value any) (int64, bool) {
	switch typed := value.(type) {
	case float64:
		return int64(typed), true
	case json.Number:
		parsed, err := typed.Int64()
		return parsed, err == nil
	}
	return 0, false
}

func (a *server) handleTyping(user *store.User, message map[string]any) {
	// Настройка приватности сильнее клиента: старый клиент тоже не выдаст набор
	if !user.PrivacyTyping {
		return
	}
	if to, ok := number(message["to"]); ok && to != 0 {
		friends, _ := a.store.AreFriends(user.ID, to)
		if !friends {
			return
		}
		a.hub.Send(to, map[string]any{"type": "typing", "userId": user.ID, "conv": "dm:" + itoa(user.ID)})
		return
	}
	roomID, ok := number(message["roomId"])
	if !ok || roomID == 0 {
		return
	}
	member, err := a.store.IsRoomMember(roomID, user.ID)
	if err != nil || !member {
		return
	}
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		return
	}
	event := map[string]any{"type": "typing", "userId": user.ID, "conv": "room:" + itoa(roomID)}
	for _, id := range ids {
		if id == user.ID {
			continue
		}
		a.hub.Send(id, event)
	}
}

func (a *server) handleRead(user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok || roomID == 0 {
		return
	}
	lastID, ok := number(message["lastId"])
	if !ok || lastID <= 0 {
		return
	}
	if member, err := a.store.IsRoomMember(roomID, user.ID); err != nil || !member {
		return
	}
	if messageRoom, _, err := a.store.MessageRoom(lastID); err != nil || messageRoom != roomID {
		return
	}
	if err := a.store.MarkRoomRead(user.ID, roomID, lastID); err != nil {
		return
	}
	// Другие устройства того же человека должны снять непрочитанное
	a.hub.Send(user.ID, map[string]any{"type": "read", "conv": "room:" + itoa(roomID), "lastId": lastID})
}

var statuses = map[string]bool{"online": true, "idle": true, "dnd": true, "invisible": true}

func (a *server) handleStatus(user *store.User, message map[string]any) {
	status, _ := message["status"].(string)
	if !statuses[status] {
		return
	}
	a.statusMu.Lock()
	if err := a.store.UpdateUserStatus(user.ID, status); err != nil {
		a.statusMu.Unlock()
		return
	}
	a.statusMu.Unlock()
	a.broadcastMyStatus(user.ID, status)
	a.broadcastPresence(user.ID)
}

// broadcastRoomMessage — рассылка сообщения участникам комнаты (как room:message в Node)
func (a *server) broadcastRoomMessage(roomID int64, message *store.Message, mentionAll bool, threadRoot *int64, mentions []int64) {
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		return
	}
	body := withMeta(a.messageJSON(message), message)
	if threadRoot != nil {
		// Счётчик и участники треда считаем после вставки: клиент обновляет
		// «Обсуждение · N» по этим полям, а не догадывается +1.
		replies := message.Replies
		participants := []int64{}
		seen := map[int64]bool{}
		if rows, err := a.store.ThreadMessages(roomID, *threadRoot); err == nil {
			replies = int64(len(rows))
			if replies > 0 {
				replies--
			}
			for _, row := range rows {
				if !seen[row.FromID] {
					seen[row.FromID] = true
					participants = append(participants, row.FromID)
				}
			}
		}
		event := map[string]any{
			"type":         "room:thread:new",
			"roomId":       roomID,
			"rootId":       *threadRoot,
			"message":      body,
			"participants": participants,
			"replies":      replies,
			"mentions":     mentions,
		}
		// Уведомление о треде — только его участникам и явно упомянутым.
		// Остальные участники канала не должны получать событие и счётчик.
		allowed := make(map[int64]bool, len(ids))
		for _, id := range ids {
			allowed[id] = true
		}
		recipients := make(map[int64]bool, len(participants)+len(mentions)+1)
		for _, id := range participants {
			if allowed[id] {
				recipients[id] = true
			}
		}
		for _, id := range mentions {
			if allowed[id] {
				recipients[id] = true
			}
		}
		if allowed[message.FromID] {
			recipients[message.FromID] = true
		}
		for id := range recipients {
			a.hub.Send(id, event)
		}
		return
	}
	event := map[string]any{"type": "room:message", "message": body, "mentionAll": mentionAll}
	for _, id := range ids {
		a.hub.Send(id, event)
	}
}

var _ = strings.TrimSpace
