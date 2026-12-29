package main

import (
	"sync"
	"time"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

// Время ожидания ответа на приглашение в личный или групповой звонок.
const ringTimeout = 45 * time.Second

type callMember struct {
	conn       *realtime.Conn
	sid        string
	generation uint64
	group      bool
	timer      *time.Timer
}

type call struct {
	id      string
	state   string // ringing | active
	members map[int64]*callMember
	ringing map[int64]*time.Timer
}

type callManager struct {
	mu    sync.Mutex
	calls map[string]*call
}

func newCallManager() *callManager {
	return &callManager{calls: map[string]*call{}}
}

func (m *callManager) get(id string) *call {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.calls[id]
}

func (m *callManager) busy(userID int64) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, c := range m.calls {
		if _, exists := c.members[userID]; exists {
			return true
		}
		if _, exists := c.ringing[userID]; exists {
			return true
		}
	}
	return false
}

func (m *callManager) setGroup(id string, userID int64, group bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if call, exists := m.calls[id]; exists {
		if member, ok := call.members[userID]; ok {
			member.group = group
		}
	}
}

func (m *callManager) create(id string, caller int64, callerConn *realtime.Conn) *call {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := &call{id: id, state: "ringing", members: map[int64]*callMember{}, ringing: map[int64]*time.Timer{}}
	c.members[caller] = &callMember{conn: callerConn, sid: callerConn.SID, generation: callerConn.Generation()}
	m.calls[id] = c
	return c
}

func (m *callManager) delete(id string) *call {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := m.calls[id]
	delete(m.calls, id)
	return c
}

func (m *callManager) removeUser(userID int64) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, c := range m.calls {
		if _, exists := c.members[userID]; exists {
			delete(c.members, userID)
			for _, timer := range c.ringing {
				timer.Stop()
			}
			if len(c.members) < 2 {
				delete(m.calls, id)
			}
			return id
		}
	}
	return ""
}

// pause — связь оборвалась: держим место в звонке, пока идёт окно ожидания.
// Возвращает id звонка, если человек в нём был и ещё не «на паузе».
func (m *callManager) pause(conn *realtime.Conn, wait time.Duration, onTimeout func(callID string, userID int64, remaining int)) (string, bool) {
	userID := conn.UserID
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, c := range m.calls {
		member, exists := c.members[userID]
		if !exists || member.conn != conn || member.timer != nil {
			continue
		}
		member.conn = nil
		// Stop cannot cancel an already running callback. Only expire the exact
		// pause that scheduled it, even after a second disconnect.
		var timer *time.Timer
		timer = time.AfterFunc(wait, func() {
			m.mu.Lock()
			if m.calls[id] != c || c.members[userID] != member || member.timer != timer {
				m.mu.Unlock()
				return
			}
			delete(c.members, userID)
			remaining := len(c.members)
			m.mu.Unlock()
			onTimeout(id, userID, remaining)
		})
		member.timer = timer
		return id, true
	}
	return "", false
}

// resume — новое соединение занимает то же место в звонке (как call:resume в Node).
func (m *callManager) resume(callID string, userID int64, conn *realtime.Conn) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := m.calls[callID]
	if c == nil {
		return "missing"
	}
	member, exists := c.members[userID]
	if !exists {
		return "missing"
	}
	if member.conn == conn {
		return "ok"
	}
	if member.sid != conn.SID || conn.Generation() < member.generation {
		return "elsewhere"
	}
	if member.timer != nil {
		member.timer.Stop()
		member.timer = nil
	}
	member.conn = conn
	member.generation = conn.Generation()
	return "ok"
}

// stopMemberTimers — звонок закончился, окна ожидания больше не нужны.
func (m *callManager) stopMemberTimers(call *call) {
	for _, member := range call.members {
		if member.timer != nil {
			member.timer.Stop()
			member.timer = nil
		}
	}
}

// ---------- обработчики ----------

func (a *server) callInvite(conn *realtime.Conn, user *store.User, message map[string]any) {
	to, ok := number(message["to"])
	if !ok || to == 0 || to == user.ID {
		return
	}
	friends, _ := a.store.AreFriends(user.ID, to)
	if !friends {
		conn.Send(map[string]any{"type": "call:unavailable", "reason": "not-contact"})
		return
	}
	if !a.hub.IsOnline(to) {
		conn.Send(map[string]any{"type": "call:unavailable", "reason": "offline"})
		return
	}
	if a.calls.busy(to) || a.calls.busy(user.ID) {
		conn.Send(map[string]any{"type": "call:unavailable", "reason": "busy"})
		return
	}
	id := authRandomID()
	group, _ := messageBool(message, "group")
	a.calls.create(id, user.ID, conn)
	a.calls.setGroup(id, user.ID, group)
	if _, err := a.store.UserByID(to); err != nil {
		a.calls.delete(id)
		return
	}
	a.startRinging(id, to, conn, map[string]any{"type": "call:incoming", "callId": id, "from": a.publicUser(user)})
}

func (a *server) callAccept(conn *realtime.Conn, user *store.User, message map[string]any) {
	id, _ := message["callId"].(string)
	a.calls.mu.Lock()
	call := a.calls.calls[id]
	if call == nil {
		a.calls.mu.Unlock()
		return
	}
	timer, ringing := call.ringing[user.ID]
	if !ringing {
		// Пока это устройство думало, звонок уже приняли на другом.
		// Поздний accept не должен оставлять второе устройство звонить.
		member, alreadyMember := call.members[user.ID]
		answeredElsewhere := alreadyMember && member.conn != conn
		a.calls.mu.Unlock()
		if answeredElsewhere {
			conn.Send(map[string]any{"type": "call:ended", "callId": id, "reason": "answered-elsewhere"})
		}
		return
	}
	timer.Stop()
	delete(call.ringing, user.ID)
	peers := make([]int64, 0, len(call.members))
	for memberID := range call.members {
		peers = append(peers, memberID)
	}
	group, _ := messageBool(message, "group")
	call.members[user.ID] = &callMember{conn: conn, sid: conn.SID, generation: conn.Generation(), group: group}
	wasRinging := call.state == "ringing"
	if wasRinging {
		call.state = "active"
	}
	members := make([]int64, 0, len(call.members))
	for memberID := range call.members {
		members = append(members, memberID)
	}
	a.calls.mu.Unlock()

	// Гасим и личное, и групповое приглашение на остальных устройствах.
	a.hub.SendExcept(user.ID, conn, map[string]any{"type": "call:ended", "callId": id, "reason": "answered-elsewhere"})
	if wasRinging {
		for _, memberID := range members {
			if memberID == user.ID {
				continue
			}
			a.hub.Send(memberID, map[string]any{"type": "call:accepted", "callId": id})
		}
		return
	}
	conn.Send(map[string]any{"type": "call:joined", "callId": id, "peers": peers})
	for _, memberID := range members {
		if memberID == user.ID {
			continue
		}
		a.hub.Send(memberID, map[string]any{"type": "call:member", "callId": id, "userId": user.ID, "state": "joined"})
	}
}

func (a *server) callDecline(_ *realtime.Conn, user *store.User, message map[string]any) {
	id, _ := message["callId"].(string)
	a.stopRinging(id, user.ID, nil)
}

func (a *server) callHangup(conn *realtime.Conn, user *store.User, message map[string]any) {
	id, _ := message["callId"].(string)
	a.leaveCall(id, user.ID, conn, "hangup")
}

func (a *server) callSignal(conn *realtime.Conn, user *store.User, message map[string]any) {
	id, _ := message["callId"].(string)
	call := a.calls.get(id)
	if call == nil {
		return
	}
	a.calls.mu.Lock()
	member, ok := call.members[user.ID]
	if !ok || member.conn != conn || call.state != "active" {
		a.calls.mu.Unlock()
		return
	}
	var target *realtime.Conn
	if to, ok := number(message["to"]); ok && to != 0 {
		if other, exists := call.members[to]; exists && other.conn != nil {
			target = other.conn
		}
	} else if len(call.members) == 2 {
		for memberID := range call.members {
			if memberID != user.ID {
				target = call.members[memberID].conn
			}
		}
	}
	a.calls.mu.Unlock()
	if target != nil {
		target.Send(map[string]any{"type": "signal", "callId": id, "from": user.ID, "data": message["data"]})
	}
}

// ---------- внутреннее ----------

func (a *server) callMembers(id string, except int64, memberState string) {
	call := a.calls.get(id)
	if call == nil {
		return
	}
	a.calls.mu.Lock()
	members := make([]int64, 0, len(call.members))
	for memberID := range call.members {
		if memberID != except {
			members = append(members, memberID)
		}
	}
	a.calls.mu.Unlock()
	for _, memberID := range members {
		a.hub.Send(memberID, map[string]any{"type": "call:member", "callId": id, "userId": except, "state": memberState})
	}
}

func (a *server) endCall(id string, reason string) {
	a.calls.mu.Lock()
	recipients := a.calls.finishLocked(id)
	a.calls.mu.Unlock()
	a.hub.SendMany(recipients, map[string]any{"type": "call:ended", "callId": id, "reason": reason})
}

// Под той же блокировкой, что и решение об окончании вызова, сохраняем
// всех адресатов, включая ещё не ответивших. Отправляем уже без блокировки.
func (m *callManager) finishLocked(id string) []int64 {
	call := m.calls[id]
	if call == nil {
		return nil
	}
	delete(m.calls, id)
	m.stopMemberTimers(call)
	members := make([]int64, 0, len(call.members)+len(call.ringing))
	for memberID := range call.members {
		members = append(members, memberID)
	}
	for memberID, timer := range call.ringing {
		timer.Stop()
		members = append(members, memberID)
	}
	return members
}

func (a *server) leaveCall(id string, userID int64, conn *realtime.Conn, reason string) {
	call := a.calls.get(id)
	if call == nil {
		return
	}
	a.calls.mu.Lock()
	member, isMember := call.members[userID]
	if !isMember || member.conn != conn {
		a.calls.mu.Unlock()
		return
	}
	delete(call.members, userID)
	remaining := len(call.members)
	a.calls.mu.Unlock()
	if remaining < 2 {
		a.endCall(id, reason)
		return
	}
	a.callMembers(id, userID, "left")
}

// callPause — обрыв связи: место в звонке держится, пока идёт окно ожидания (как pauseMember в Node).
func (a *server) callPause(conn *realtime.Conn) {
	callID, ok := a.calls.pause(conn, a.cfg.ReconnectWait, a.callTimeout)
	if !ok {
		return
	}
	a.callMembers(callID, conn.UserID, "reconnecting")
}

// callTimeout — окно ожидания истекло: участник выходит, звонок на двоих заканчивается.
func (a *server) callTimeout(callID string, userID int64, remaining int) {
	if remaining < 2 {
		a.endCall(callID, "disconnected")
		return
	}
	a.callMembers(callID, userID, "left")
}

// callResume — вернувшийся после обрыва занимает своё место в звонке (call:resume → call:resumed).
func (a *server) callResume(conn *realtime.Conn, user *store.User, message map[string]any) {
	callID, _ := message["callId"].(string)
	if callID == "" {
		return
	}
	switch a.calls.resume(callID, user.ID, conn) {
	case "ok":
		conn.Send(map[string]any{"type": "call:resumed", "callId": callID})
		a.callMembers(callID, user.ID, "joined")
	case "elsewhere":
		conn.Send(map[string]any{"type": "call:ended", "callId": callID, "reason": "answered-elsewhere"})
	default:
		conn.Send(map[string]any{"type": "call:ended", "callId": callID, "reason": "disconnected"})
	}
}

func messageBool(message map[string]any, key string) (bool, bool) {
	value, exists := message[key]
	flag, ok := value.(bool)
	return flag, exists && ok
}

// callAdd — позвать друга в идущий звонок
func (a *server) callAdd(conn *realtime.Conn, user *store.User, message map[string]any) {
	id, _ := message["callId"].(string)
	to, ok := number(message["to"])
	if !ok || to == 0 {
		return
	}
	call := a.calls.get(id)
	if call == nil {
		return
	}
	fail := func(reason string) {
		conn.Send(map[string]any{"type": "call:add:failed", "callId": id, "to": to, "reason": reason})
	}
	a.calls.mu.Lock()
	member, exists := call.members[user.ID]
	active := exists && member.conn == conn && call.state == "active"
	size := len(call.members) + len(call.ringing)
	allGroup := true
	for _, m := range call.members {
		if !m.group {
			allGroup = false
			break
		}
	}
	a.calls.mu.Unlock()
	if !active {
		return
	}
	if friends, _ := a.store.AreFriends(user.ID, to); !friends {
		fail("not-contact")
		return
	}
	if !a.hub.IsOnline(to) {
		fail("offline")
		return
	}
	if a.calls.busy(to) {
		fail("busy")
		return
	}
	if size >= 10 {
		fail("full")
		return
	}
	if !allGroup {
		fail("old-version")
		return
	}
	target, err := a.store.UserByID(to)
	if err != nil {
		fail("offline")
		return
	}
	a.calls.mu.Lock()
	others := make([]map[string]any, 0, len(call.members))
	for memberID := range call.members {
		if memberUser, err := a.store.UserByID(memberID); err == nil {
			others = append(others, a.publicUser(memberUser))
		}
	}
	a.calls.mu.Unlock()
	if a.startRinging(id, to, nil, map[string]any{"type": "call:incoming", "callId": id, "from": a.publicUser(user), "group": true, "others": others}) {
		a.callMembers(id, to, "ringing")
	}
	_ = target
}

// Ставим приглашение в очередь всех устройств до обработки первого ответа.
func (a *server) startRinging(id string, to int64, caller *realtime.Conn, incoming map[string]any) bool {
	a.calls.mu.Lock()
	defer a.calls.mu.Unlock()
	call := a.calls.calls[id]
	if call == nil || call.members[to] != nil || call.ringing[to] != nil {
		return false
	}
	var timer *time.Timer
	timer = time.AfterFunc(ringTimeout, func() { a.stopRinging(id, to, timer) })
	call.ringing[to] = timer
	if caller != nil {
		caller.Send(map[string]any{"type": "call:ringing", "callId": id, "to": to})
	}
	a.hub.Send(to, incoming)
	return true
}

// nil — отказ с одного из устройств. Таймер относится только к своему приглашению.
func (a *server) stopRinging(id string, userID int64, expired *time.Timer) {
	a.calls.mu.Lock()
	call := a.calls.calls[id]
	if call == nil || call.ringing[userID] == nil || expired != nil && call.ringing[userID] != expired {
		a.calls.mu.Unlock()
		return
	}
	reason, state := "declined", "declined"
	if expired != nil {
		reason, state = "timeout", "missed"
	}
	// В 4.0.0–4.0.1 только answered-elsewhere гасит входящий без ложного
	// пропущенного. Результат решения передаём отдельно. Звонящему — declined.
	recipientEvent := map[string]any{"type": "call:ended", "callId": id, "reason": reason}
	if expired == nil {
		recipientEvent["reason"] = "answered-elsewhere"
		recipientEvent["decision"] = "declined"
	}
	if call.state == "ringing" {
		recipients := a.calls.finishLocked(id)
		a.calls.mu.Unlock()
		for _, recipient := range recipients {
			if recipient == userID {
				a.hub.Send(recipient, recipientEvent)
			} else {
				a.hub.Send(recipient, map[string]any{"type": "call:ended", "callId": id, "reason": reason})
			}
		}
		return
	}
	call.ringing[userID].Stop()
	delete(call.ringing, userID)
	a.calls.mu.Unlock()
	a.hub.Send(userID, recipientEvent)
	a.callMembers(id, userID, state)
}
