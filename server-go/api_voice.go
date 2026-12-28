package main

import (
	"crypto/hmac"
	"crypto/sha1" // #nosec G505 -- TURN REST credentials require HMAC-SHA1 and expire after 24 hours.
	"encoding/base64"
	"net/http"
	"sort"
	"sync"
	"time"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

// Голосовые комнаты: кто в голосе, микрофон/камера/экран, пересылка WebRTC-сигналов.
// Как идёт звук — p2p (каждый с каждым) или через LiveKit — решается при входе.

type voiceParticipant struct {
	conn        *realtime.Conn
	sid         string
	generation  uint64
	muted       bool
	music       bool
	musicPaused bool
	deafened    bool
	roomVideo   bool
	video       bool
	screen      bool
	preview     string
	joinedAt    int64
	timer       *time.Timer
	perms       int64
}

type voiceRoom struct {
	online    *onlinePlayback
	media     string
	startedAt int64
	parts     map[int64]*voiceParticipant
}

type voiceManager struct {
	// LiveKit адресует участника по userID. Новый вход должен дождаться
	// удаления старого подключения, без удержания общей блокировки комнат.
	transitions [256]sync.Mutex
	mu          sync.Mutex
	rooms       map[int64]*voiceRoom
}

func newVoiceManager() *voiceManager {
	return &voiceManager{rooms: map[int64]*voiceRoom{}}
}

func (v *voiceManager) transition(userID int64) *sync.Mutex {
	return &v.transitions[uint64(userID)%uint64(len(v.transitions))]
}

func (v *voiceManager) closeRoom(roomID int64, reason string) string {
	v.mu.Lock()
	room := v.rooms[roomID]
	if room == nil {
		v.mu.Unlock()
		return ""
	}
	var connections []*realtime.Conn
	for _, participant := range room.parts {
		if participant.timer != nil {
			participant.timer.Stop()
		}
		if participant.conn != nil {
			connections = append(connections, participant.conn)
		}
	}
	delete(v.rooms, roomID)
	v.mu.Unlock()
	for _, conn := range connections {
		conn.Send(map[string]any{"type": "room:left", "roomId": roomID, "reason": reason})
	}
	return room.media
}

func (v *voiceManager) room(roomID int64) *voiceRoom {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.rooms[roomID]
}

func (v *voiceManager) participant(roomID, userID int64) *voiceParticipant {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[roomID]
	if room == nil {
		return nil
	}
	part := room.parts[userID]
	if part == nil {
		return nil
	}
	// Do not leak a mutable participant past the lock. Request handlers only
	// need a point-in-time view of its connection and media state.
	snapshot := *part
	return &snapshot
}

func (v *voiceManager) setPreview(roomID, userID int64, conn *realtime.Conn, image string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[roomID]
	if room == nil {
		return false
	}
	part := room.parts[userID]
	if part == nil || part.conn != conn || !part.screen {
		return false
	}
	part.preview = image
	return true
}

func (v *voiceManager) preview(roomID, userID int64) (string, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[roomID]
	if room == nil {
		return "", false
	}
	part := room.parts[userID]
	if part == nil || !part.screen || part.preview == "" {
		return "", false
	}
	return part.preview, true
}

func (v *voiceManager) roomOf(userID int64) int64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	for roomID, room := range v.rooms {
		if _, exists := room.parts[userID]; exists {
			return roomID
		}
	}
	return 0
}

func (v *voiceManager) mediaOf(roomID int64) string {
	v.mu.Lock()
	defer v.mu.Unlock()
	if room := v.rooms[roomID]; room != nil {
		return room.media
	}
	return ""
}

func (v *voiceManager) since(roomID int64) any {
	v.mu.Lock()
	defer v.mu.Unlock()
	if room := v.rooms[roomID]; room != nil {
		return room.startedAt
	}
	return nil
}

// join возвращает список тех, кто уже был в комнате (без новичка)
func (v *voiceManager) join(roomID, userID int64, conn *realtime.Conn, media string, muted, deafened bool, perms int64) []int64 {
	return v.joinWithVideo(roomID, userID, conn, media, muted, deafened, perms, false)
}

func (v *voiceManager) joinWithVideo(roomID, userID int64, conn *realtime.Conn, media string, muted, deafened bool, perms int64, roomVideo bool) []int64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	room, exists := v.rooms[roomID]
	if !exists {
		room = &voiceRoom{media: media, startedAt: time.Now().UnixMilli(), parts: map[int64]*voiceParticipant{}}
		v.rooms[roomID] = room
	}
	peers := make([]int64, 0, len(room.parts))
	for id := range room.parts {
		if id != userID {
			peers = append(peers, id)
		}
	}
	if room.online != nil && room.online.Host == userID {
		room.online = nil
	}
	room.parts[userID] = &voiceParticipant{conn: conn, sid: conn.SID, generation: conn.Generation(), perms: perms,
		muted: muted, deafened: deafened, roomVideo: roomVideo, joinedAt: time.Now().UnixMilli()}
	return peers
}

func (v *voiceManager) leave(roomID, userID int64) (conn *realtime.Conn, media string, removed bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.leaveLocked(roomID, userID)
}

func (v *voiceManager) leaveLocked(roomID, userID int64) (conn *realtime.Conn, media string, removed bool) {
	room := v.rooms[roomID]
	if room == nil {
		return nil, "", false
	}
	part, exists := room.parts[userID]
	if !exists {
		return nil, "", false
	}
	if part.timer != nil {
		part.timer.Stop()
	}
	if room.online != nil && room.online.Host == userID {
		room.online = nil
	}
	delete(room.parts, userID)
	media = room.media
	conn = part.conn
	if len(room.parts) == 0 {
		delete(v.rooms, roomID)
	}
	return conn, media, true
}

func (v *voiceManager) pause(userID int64, conn *realtime.Conn, wait time.Duration, onGone func(roomID int64, media string)) {
	v.mu.Lock()
	for roomID, room := range v.rooms {
		part, exists := room.parts[userID]
		if !exists || part.conn == nil || part.conn != conn || part.timer != nil {
			continue
		}
		if room.online != nil && room.online.Host == userID {
			room.online = nil
		}
		part.conn = nil
		part.music = false
		var timer *time.Timer
		timer = time.AfterFunc(wait, func() {
			// Stop не отменяет уже начатый callback. Проверяем, что ждём именно этот сеанс.
			lock := v.transition(userID)
			lock.Lock()
			defer lock.Unlock()
			v.mu.Lock()
			current := v.rooms[roomID] == room && room.parts[userID] == part && part.timer == timer
			if current {
				v.leaveLocked(roomID, userID)
			}
			v.mu.Unlock()
			if current {
				onGone(roomID, room.media)
			}
		})
		part.timer = timer
	}
	v.mu.Unlock()
}

func (v *voiceManager) resume(roomID, userID int64, conn *realtime.Conn) string {
	v.mu.Lock()
	defer v.mu.Unlock()
	var part *voiceParticipant
	if room := v.rooms[roomID]; room != nil {
		part = room.parts[userID]
	}
	if part == nil {
		// A failed resume triggers an automatic join on older clients. Never
		// let a stale request move the user out of a different room.
		for _, room := range v.rooms {
			if room.parts[userID] != nil {
				return "elsewhere"
			}
		}
		return "missing"
	}
	if part.sid != conn.SID || conn.Generation() < part.generation {
		return "elsewhere"
	}
	if part.timer != nil {
		part.timer.Stop()
		part.timer = nil
	}
	part.conn = conn
	part.generation = conn.Generation()
	return "ok"
}

func (v *voiceManager) updateState(roomID, userID int64, conn *realtime.Conn, message map[string]any) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[roomID]
	if room == nil {
		return false
	}
	part := room.parts[userID]
	if part == nil || part.conn != conn {
		return false
	}
	for _, key := range []string{"muted", "deafened", "video", "screen"} {
		if value, exists := message[key]; exists {
			flag, _ := value.(bool)
			switch key {
			case "muted":
				part.muted = flag
			case "deafened":
				part.deafened = flag
			case "video":
				part.video = flag
			case "screen":
				part.screen = flag
			}
		}
	}
	if part.perms&2 == 0 {
		part.muted = true
	}
	playing, _ := message["music"].(bool)
	part.music = playing && !part.muted
	paused, _ := message["musicPaused"].(bool)
	part.musicPaused = part.music && paused
	if part.perms&4 == 0 {
		part.video = false
		part.screen = false
	}
	if !part.screen {
		part.preview = ""
	}
	return true
}

// Не держим блокировку голосовых комнат во время обращений к БД и LiveKit.
func (v *voiceManager) activeIDs(roomID int64) []int64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	var ids []int64
	if room := v.rooms[roomID]; room != nil {
		for id := range room.parts {
			ids = append(ids, id)
		}
	}
	return ids
}

func (v *voiceManager) changePermissions(roomID, userID, perms int64) (string, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[roomID]
	if room == nil {
		return "", false
	}
	part := room.parts[userID]
	if part == nil || part.perms&6 == perms&6 {
		return "", false
	}
	part.perms = perms
	if perms&2 == 0 {
		if room.online != nil && room.online.Host == userID {
			room.online = nil
		}
		part.muted = true
		part.music = false
	}
	if perms&4 == 0 {
		if room.online != nil && room.online.Host == userID && room.online.RoomVideo {
			room.online = nil
		}
		part.video = false
		part.screen = false
		part.preview = ""
	}
	return room.media, true
}

func (a *server) refreshVoicePermissions(roomID int64) {
	if a.voice == nil {
		return
	}
	changed := false
	for _, userID := range a.voice.activeIDs(roomID) {
		perms, reason := a.voicePermissions(roomID, userID)
		if reason != "" {
			a.disconnectVoice(roomID, userID, reason)
			continue
		}
		media, updated := a.voice.changePermissions(roomID, userID, perms)
		if !updated {
			continue
		}
		changed = true
		if media == "sfu" {
			if err := a.livekit.UpdateSources(roomID, userID, perms&2 != 0, perms&4 != 0); err != nil {
				slogWarn("update LiveKit voice permissions", err)
				a.disconnectVoice(roomID, userID, "disconnected")
			}
		}
	}
	if changed {
		a.broadcastVoice(roomID)
	}
}

func (v *voiceManager) participants(roomID int64) []map[string]any {
	v.mu.Lock()
	defer v.mu.Unlock()
	room := v.rooms[roomID]
	if room == nil {
		return []map[string]any{}
	}
	list := make([]map[string]any, 0, len(room.parts))
	for userID, part := range room.parts {
		list = append(list, map[string]any{
			"userId":   userID,
			"muted":    part.muted,
			"deafened": part.deafened,
			"video":    part.video,
			"screen":   part.screen,
			"joinedAt": part.joinedAt,
		})
	}
	// map обходится в случайном порядке: без сортировки список участников
	// переставляется при каждом room:voice. Кто раньше вошёл — тот выше.
	sort.SliceStable(list, func(i, j int) bool {
		left, right := list[i], list[j]
		li, _ := left["joinedAt"].(int64)
		ri, _ := right["joinedAt"].(int64)
		if li != ri {
			return li < ri
		}
		lid, _ := left["userId"].(int64)
		rid, _ := right["userId"].(int64)
		return lid < rid
	})
	return list
}

// ---------- обработчики ----------

// Music status is scoped to the actual voice connections, not the channel,
// other devices of a participant, or observers of the public roster.
func (v *voiceManager) musicAudience(roomID int64) ([]*realtime.Conn, []int64, []int64) {
	v.mu.Lock()
	defer v.mu.Unlock()
	var audience []*realtime.Conn
	hosts := []int64{}
	paused := []int64{}
	if room := v.rooms[roomID]; room != nil {
		for id, part := range room.parts {
			if part.conn == nil {
				continue
			}
			audience = append(audience, part.conn)
			if part.music && !part.muted {
				hosts = append(hosts, id)
				if part.musicPaused {
					paused = append(paused, id)
				}
			}
		}
	}
	sort.Slice(hosts, func(i, j int) bool { return hosts[i] < hosts[j] })
	return audience, hosts, paused
}

func (a *server) broadcastVoice(roomID int64) {
	media := a.voice.mediaOf(roomID)
	event := map[string]any{
		"type":         "room:voice",
		"roomId":       roomID,
		"since":        a.voice.since(roomID),
		"participants": a.voice.participants(roomID),
		"media":        media,
		"now":          time.Now().UnixMilli(),
	}
	ids, err := a.store.RoomMemberIDs(roomID)
	if err != nil {
		return
	}
	a.hub.SendMany(ids, event)
	a.voice.sendOnline(roomID)
	audience, hosts, paused := a.voice.musicAudience(roomID)
	for _, c := range audience {
		c.Send(map[string]any{"type": "room:music", "roomId": roomID, "hosts": hosts, "paused": paused})
	}
}

// Удаление должно остановить медиа даже при обрыве WebSocket у участника.
func (a *server) disconnectVoice(roomID, userID int64, reason string) {
	lock := a.voice.transition(userID)
	lock.Lock()
	defer lock.Unlock()
	conn, media, removed := a.voice.leave(roomID, userID)
	if !removed {
		return
	}
	if media == "sfu" {
		slogWarn("remove LiveKit participant", a.livekit.RemoveParticipant(roomID, userID))
	}
	if conn != nil {
		conn.Send(map[string]any{"type": "room:left", "roomId": roomID, "reason": reason})
	}
	a.broadcastVoice(roomID)
}

func (a *server) disconnectHubVoice(hubID, userID int64, reason string) {
	roomID := a.voice.roomOf(userID)
	if roomID == 0 {
		return
	}
	room, err := a.store.RoomByID(roomID)
	if err == nil && room.HubID != nil && *room.HubID == hubID {
		a.disconnectVoice(roomID, userID, reason)
	}
}

func (a *server) voicePermissions(roomID, userID int64) (int64, string) {
	member, err := a.store.IsRoomMember(roomID, userID)
	if err != nil || !member {
		return 0, "not-member"
	}
	until, err := a.store.RoomTimeout(roomID, userID)
	if err != nil || until > time.Now().UnixMilli() {
		return 0, "no-access"
	}
	perms, err := a.store.RoomPerms(roomID, userID)
	if err != nil || perms&1 == 0 {
		return 0, "no-access"
	}
	return perms, ""
}

func (a *server) roomJoin(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok || roomID == 0 {
		return
	}
	lock := a.voice.transition(user.ID)
	lock.Lock()
	defer lock.Unlock()
	room, err := a.store.RoomByID(roomID)
	fail := func(reason string) {
		conn.Send(map[string]any{"type": "room:error", "roomId": roomID, "reason": reason})
	}
	if err != nil || room.Kind != "voice" {
		fail("not-member")
		return
	}
	perms, reason := a.voicePermissions(roomID, user.ID)
	if reason != "" {
		fail(reason)
		return
	}
	if a.calls.busy(user.ID) {
		fail("in-call")
		return
	}
	if current := a.voice.roomOf(user.ID); current != 0 {
		// Это же место со старого устройства: запоминаем его, чтобы честно сказать
		// «вы подключились с другого устройства», а не оставлять призрак в комнате.
		old, previousMedia, _ := a.voice.leave(current, user.ID)
		if previousMedia == "sfu" {
			slogWarn("remove previous LiveKit connection", a.livekit.RemoveParticipant(current, user.ID))
		}
		if old != nil && old != conn {
			old.Send(map[string]any{"type": "room:left", "roomId": current, "reason": "moved"})
		}
		a.broadcastVoice(current)
	}
	memberCount := len(a.voice.participants(roomID)) + 1
	// Как в Node: медиасервер выбирается по числу участников комнаты, а не сидящих в голосе
	roomCount := memberCount
	if ids, err := a.store.RoomMemberIDs(roomID); err == nil {
		roomCount = len(ids)
	}
	media := a.voice.mediaOf(roomID)
	if media == "" {
		media = a.livekit.MediaFor(roomCount)
	}
	sfuRequested, _ := message["sfu"].(bool)
	if media == "sfu" && !sfuRequested {
		fail("old-version")
		return
	}
	if media == "p2p" && memberCount > 10 {
		fail("full")
		return
	}
	muted, _ := message["muted"].(bool)
	if perms&2 == 0 {
		muted = true
	}
	deafened, _ := message["deafened"].(bool)
	roomVideo, _ := message["roomVideo"].(bool)
	peers := a.voice.joinWithVideo(roomID, user.ID, conn, media, muted, deafened, perms, roomVideo)
	if available, err := a.store.ChannelAvailable("room", roomID); err != nil || !available {
		a.voice.leave(roomID, user.ID)
		fail("not-member")
		return
	}

	var grant map[string]any
	if media == "sfu" {
		grant = a.livekit.JoinGrant(roomID, user.ID, user.DisplayName, perms&2 != 0, perms&4 != 0)
	}
	joined := map[string]any{"type": "room:joined", "roomId": roomID, "peers": peers, "media": media, "roomVideo": roomVideo}
	if grant != nil {
		joined["livekit"] = grant
	}
	conn.Send(joined)
	a.broadcastVoice(roomID)
	a.voice.sendQueue(roomID, user.ID, conn)
}

func (a *server) roomLeave(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok {
		return
	}
	lock := a.voice.transition(user.ID)
	lock.Lock()
	defer lock.Unlock()
	part := a.voice.participant(roomID, user.ID)
	if part == nil || part.conn != conn {
		return
	}
	if _, media, removed := a.voice.leave(roomID, user.ID); removed {
		if media == "sfu" {
			// Другой пользователь мог уже войти в пустую комнату.
			_ = a.livekit.RemoveParticipant(roomID, user.ID)
		}
		a.broadcastVoice(roomID)
	}
}

func (a *server) roomResume(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok {
		return
	}
	if _, reason := a.voicePermissions(roomID, user.ID); reason != "" {
		a.disconnectVoice(roomID, user.ID, reason)
		conn.Send(map[string]any{"type": "room:left", "roomId": roomID, "reason": reason})
		return
	}
	switch a.voice.resume(roomID, user.ID, conn) {
	case "ok":
		conn.Send(map[string]any{"type": "room:resumed", "roomId": roomID})
		a.broadcastVoice(roomID)
		a.voice.sendQueue(roomID, user.ID, conn)
	case "elsewhere":
		conn.Send(map[string]any{"type": "room:left", "roomId": roomID, "reason": "moved"})
	default:
		conn.Send(map[string]any{"type": "room:resume:failed", "roomId": roomID})
	}
}

func (a *server) roomState(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok {
		return
	}
	if playing, _ := message["music"].(bool); playing {
		p := a.voice.participant(roomID, user.ID)
		if p == nil || p.conn != conn {
			return
		}
		room, err := a.store.RoomByID(roomID)
		message["music"] = err == nil && room != nil && room.HubID != nil && a.canPlayMusic(user.ID, conn.SID, *room.HubID, roomID, false)
	}
	if a.voice.updateState(roomID, user.ID, conn, message) {
		a.broadcastVoice(roomID)
	}
}

func (a *server) roomSignal(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok {
		return
	}
	to, ok := number(message["to"])
	if !ok {
		return
	}
	self := a.voice.participant(roomID, user.ID)
	if self == nil || self.conn != conn {
		return
	}
	target := a.voice.participant(roomID, to)
	if target == nil || target.conn == nil {
		return
	}
	target.conn.Send(map[string]any{"type": "room:signal", "roomId": roomID, "from": user.ID, "data": message["data"]})
}

func (a *server) roomPreview(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok {
		return
	}
	image, _ := message["image"].(string)
	if image == "" || len(image) > 40_000 || !hasPrefix(image, "data:image/jpeg;base64,") {
		return
	}
	if !a.voice.setPreview(roomID, user.ID, conn, image) {
		return
	}
	a.broadcastVoice(roomID)
}

func (a *server) roomPreviewGet(conn *realtime.Conn, user *store.User, message map[string]any) {
	roomID, ok := number(message["roomId"])
	if !ok {
		return
	}
	userID, ok := number(message["userId"])
	if !ok {
		return
	}
	member, _ := a.store.IsRoomMember(roomID, user.ID)
	if !member {
		return
	}
	var image any
	if preview, ok := a.voice.preview(roomID, userID); ok {
		image = preview
	}
	conn.Send(map[string]any{"type": "room:preview", "roomId": roomID, "userId": userID, "image": image})
}

// voicePause — обрыв связи: держим место в комнате, пока идёт окно ожидания
func (a *server) voicePause(conn *realtime.Conn, user *store.User) {
	room := a.voice.roomOf(user.ID)
	a.voice.pause(user.ID, conn, a.cfg.ReconnectWait, func(roomID int64, media string) {
		if media == "sfu" {
			slogWarn("remove expired LiveKit connection", a.livekit.RemoveParticipant(roomID, user.ID))
		}
		a.broadcastVoice(roomID)
	})
	if room > 0 {
		a.voice.sendOnline(room)
	}
}

// ---------- ICE ----------

func (a *server) ice(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	servers := make([]map[string]any, 0, 2)
	if len(a.cfg.StunURLs) > 0 {
		servers = append(servers, map[string]any{"urls": a.cfg.StunURLs})
	}
	if len(a.cfg.TurnURLs) > 0 && a.cfg.TurnSecret != "" {
		expires := time.Now().Unix() + 24*3600
		username := itoa(expires) + ":" + itoa(user.ID)
		mac := hmac.New(sha1.New, []byte(a.cfg.TurnSecret))
		mac.Write([]byte(username))
		credential := base64.StdEncoding.EncodeToString(mac.Sum(nil))
		servers = append(servers, map[string]any{
			"urls":       a.cfg.TurnURLs,
			"username":   username,
			"credential": credential,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"iceServers": servers})
}

func hasPrefix(value, prefix string) bool {
	return len(value) >= len(prefix) && value[:len(prefix)] == prefix
}
