package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/store"
)

// Управление каналом и комнатой: приглашения, участники, роли, баны.
// Проверка прав простая: владелец или менеджер канала.

func (a *server) hubManager(hubID, userID int64) bool {
	ok, err := a.store.HubIsManager(hubID, userID)
	return err == nil && ok
}

func (a *server) roomManager(room *store.RoomRow, userID int64) bool {
	if room.OwnerID == userID {
		return true
	}
	if room.HubID != nil {
		return a.hubManager(*room.HubID, userID)
	}
	return false
}

func (a *server) hubOr404(w http.ResponseWriter, hubID int64) *store.HubRow {
	hub, err := a.store.HubByID(hubID)
	if err != nil {
		fail(http.StatusNotFound, "Канал не найден").write(w)
		return nil
	}
	return hub
}

func (a *server) roomOr404(w http.ResponseWriter, roomID int64) *store.RoomRow {
	room, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return nil
	}
	return room
}

func visibleForOrder(room *store.RoomRow, userID int64) bool {
	if !room.Private {
		return true
	}
	for _, member := range room.Members {
		if member.User.ID == userID {
			return true
		}
	}
	return false
}

// Приватные комнаты вне списка управляющего остаются на своих местах.
// Все видимые комнаты одного типа должны быть переданы ровно один раз.
func roomOrderWithHidden(own []*store.RoomRow, userID int64, kind string, visible []int64) []int64 {
	order := make([]int64, 0, len(own))
	for _, room := range own {
		if room.Kind != kind {
			continue
		}
		if !visibleForOrder(room, userID) {
			order = append(order, room.ID)
			continue
		}
		if len(visible) == 0 {
			return nil
		}
		order = append(order, visible[0])
		visible = visible[1:]
	}
	if len(visible) > 0 {
		return nil
	}
	return order
}

// hubRoomsOrder — порядок видимых комнат в канале: список приходит целиком, только для одного вида
// (голосовые и текстовые сортируются отдельно), как в серверной логике.
func (a *server) hubRoomsOrder(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || hubID == 0 {
		fail(http.StatusBadRequest, "Неверный канал").write(w)
		return
	}
	if hub := a.hubOr404(w, hubID); hub == nil {
		return
	}
	if !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Недостаточно прав").write(w)
		return
	}
	var request struct {
		IDs []int64 `json:"ids"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if len(request.IDs) == 0 {
		fail(http.StatusBadRequest, "Неверный порядок комнат").write(w)
		return
	}
	own, err := a.store.RoomsOfHub(hubID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	byID := make(map[int64]*store.RoomRow, len(own))
	for _, room := range own {
		if visibleForOrder(room, user.ID) {
			byID[room.ID] = room
		}
	}
	seen := make(map[int64]bool, len(request.IDs))
	unique := make([]int64, 0, len(request.IDs))
	for _, id := range request.IDs {
		if _, ok := byID[id]; !ok {
			fail(http.StatusNotFound, "Комната не найдена").write(w)
			return
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	kind := byID[unique[0]].Kind
	for _, id := range unique {
		if byID[id].Kind != kind {
			fail(http.StatusBadRequest, "Комнаты разных типов сортируются по отдельности").write(w)
			return
		}
	}
	order := roomOrderWithHidden(own, user.ID, kind, unique)
	if order == nil {
		fail(http.StatusBadRequest, "Пришёл неполный список комнат").write(w)
		return
	}
	if err := a.store.ReorderRooms(order); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.broadcastHubRooms(hubID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ---------- приглашения в канал ----------

func (a *server) changeRoomRoles(hubID, userID, roleID int64, change func() error) error {
	before, err := a.store.RoleGrants(hubID, userID, roleID)
	if err != nil {
		return err
	}
	if err = change(); err != nil {
		return err
	}
	for _, pair := range before {
		if ok, err := a.store.IsRoomMember(pair[0], pair[1]); err == nil && !ok {
			a.disconnectVoice(pair[0], pair[1], "kicked")
			a.hub.Send(pair[1], map[string]any{"type": "room:removed", "roomId": pair[0]})
		}
	}
	return nil
}

// broadcastHubRooms — свежие комнаты канала всем участникам (как notifyRoom в Node)
func (a *server) broadcastHubRooms(hubID int64) {
	rooms, err := a.store.RoomsOfHub(hubID)
	if err != nil {
		return
	}
	policies := make(map[int64]roomPolicy)
	for _, room := range rooms {
		if room.Kind == "voice" {
			a.refreshVoicePermissions(room.ID)
		}
		policy, err := a.roomPolicy(room, policies)
		if err != nil {
			continue
		}
		body := a.roomWithPolicy(room, policy)
		// Приватную комнату видят только её участники, а не весь канал.
		ids, err := a.store.RoomMemberIDs(room.ID)
		if err != nil {
			continue
		}
		a.hub.SendMany(ids, map[string]any{"type": "room:updated", "room": body})
	}
}
func (a *server) broadcastHub(hubID int64) {
	a.recheckOnline(hubID)
	hub, err := a.store.HubByID(hubID)
	if err != nil {
		return
	}
	ids := make([]int64, 0, len(hub.Members))
	for _, member := range hub.Members {
		ids = append(ids, member.User.ID)
	}
	a.hub.SendMany(ids, map[string]any{"type": "hub:updated", "hub": a.hubJSON(hub)})
}
func (a *server) hubInvite(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный канал").write(w)
		return
	}
	if !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	var request struct {
		UserIDs []int64 `json:"userIds"`
	}
	if err := decode(r, &request); err != nil || len(request.UserIDs) == 0 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	for _, invited := range request.UserIDs {
		banned, err := a.store.IsHubBanned(hubID, invited)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить ограничения канала").write(w)
			return
		}
		if banned {
			fail(http.StatusBadRequest, "Забаненного нельзя позвать в этот канал").write(w)
			return
		}
		// Личная настройка: приглашения только от друзей
		target, err := a.store.UserByID(invited)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				fail(http.StatusBadRequest, "Пользователь не найден").write(w)
			} else {
				fail(http.StatusInternalServerError, "Не удалось проверить настройки приглашений").write(w)
			}
			return
		}
		if target.InvitePolicy == "friends" {
			friends, err := a.store.AreFriends(user.ID, invited)
			if err != nil {
				fail(http.StatusInternalServerError, "Не удалось проверить список друзей").write(w)
				return
			}
			if !friends {
				fail(http.StatusForbidden, target.DisplayName+" принимает приглашения только от друзей").write(w)
				return
			}
		}
	}
	if err := a.store.InviteToHub(hubID, user.ID, request.UserIDs); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Приглашённым — событие, чтобы приложение обновило список
	for _, invited := range request.UserIDs {
		if list, err := a.store.HubInvitesOf(invited); err == nil {
			for _, inv := range list {
				if inv.HubID == hubID {
					a.hub.Send(invited, map[string]any{"type": "hub:invite", "invite": a.hubInviteBody(inv)})
					break
				}
			}
		}
	}
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

func (a *server) acceptHubInvite(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверное приглашение").write(w)
		return
	}
	if err := a.store.AcceptHubInvite(hubID, user.ID); err != nil {
		if errors.Is(err, store.ErrHubBanned) {
			fail(http.StatusForbidden, "Вы заблокированы в этом канале").write(w)
		} else if errors.Is(err, store.ErrNotFound) {
			fail(http.StatusNotFound, "Приглашение не найдено").write(w)
		} else {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		}
		return
	}
	hub := a.hubOr404(w, hubID)
	if hub == nil {
		return
	}
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	_ = hub
	writeJSON(w, http.StatusOK, a.hubJSON(hub))
}

func (a *server) declineHubInvite(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверное приглашение").write(w)
		return
	}
	if err := a.store.DeclineHubInvite(hubID, user.ID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ---------- участники канала ----------

func (a *server) hubMember(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный канал").write(w)
		return
	}
	memberID, err := parseInt64(chi.URLParam(r, "userId"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный участник").write(w)
		return
	}
	if memberID <= 0 {
		fail(http.StatusBadRequest, "Неверный участник").write(w)
		return
	}
	hub := a.hubOr404(w, hubID)
	if hub == nil {
		return
	}
	if memberID != user.ID && !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	if memberID == hub.OwnerID {
		fail(http.StatusBadRequest, "Владелец канала не может выйти или быть удалён из него").write(w)
		return
	}
	member, err := a.store.IsHubMember(hubID, memberID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить участника канала").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Участник канала не найден").write(w)
		return
	}
	if err := a.store.RemoveHubMember(hubID, memberID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	reason := "kicked"
	if memberID == user.ID {
		reason = "left"
	}
	a.disconnectHubVoice(hubID, memberID, reason)
	a.hub.Send(memberID, map[string]any{"type": "hub:removed", "hubId": hubID, "reason": reason})
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

func (a *server) hubMemberManager(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || !a.store.OwnsHub(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	memberID, err := parseInt64(chi.URLParam(r, "userId"))
	if err != nil || memberID <= 0 {
		fail(http.StatusBadRequest, "Неверный участник").write(w)
		return
	}
	hub, err := a.store.HubByID(hubID)
	if err != nil {
		fail(http.StatusNotFound, "Канал не найден").write(w)
		return
	}
	if memberID == hub.OwnerID {
		fail(http.StatusBadRequest, "Нельзя изменить права владельца канала").write(w)
		return
	}
	member, err := a.store.IsHubMember(hubID, memberID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить участника канала").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Участник канала не найден").write(w)
		return
	}
	var request struct {
		Manager bool `json:"manager"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if err := a.store.SetHubManager(hubID, memberID, request.Manager); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Новые права управляющего видят все участники канала, включая его самого
	a.broadcastHub(hubID)
	a.broadcastHubRooms(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

func (a *server) hubMemberNickname(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный канал").write(w)
		return
	}
	memberID, err := parseInt64(chi.URLParam(r, "userId"))
	if err != nil || memberID <= 0 {
		fail(http.StatusBadRequest, "Неверный участник").write(w)
		return
	}
	if memberID != user.ID && !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	member, err := a.store.IsHubMember(hubID, memberID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить участника канала").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Участник канала не найден").write(w)
		return
	}
	name := ""
	if r.Method == http.MethodPut {
		var request struct {
			Name string `json:"name"`
		}
		if err := decode(r, &request); err != nil {
			fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
			return
		}
		name = strings.TrimSpace(request.Name)
		if name == "" || utf8.RuneCountInString(name) > 32 {
			fail(http.StatusBadRequest, "Имя в канале должно содержать от 1 до 32 символов").write(w)
			return
		}
	}
	if err := a.store.SetHubNickname(hubID, memberID, name); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Имя в канале — общее для всех: обновляем канал и комнаты у каждого участника.
	a.broadcastHub(hubID)
	a.broadcastHubRooms(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

func (a *server) hubMemberRole(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	memberID, err := parseInt64(chi.URLParam(r, "userId"))
	if err != nil || memberID <= 0 {
		fail(http.StatusBadRequest, "Неверный участник").write(w)
		return
	}
	member, err := a.store.IsHubMember(hubID, memberID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить участника канала").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Участник канала не найден").write(w)
		return
	}
	hub, err := a.store.HubByID(hubID)
	if err != nil {
		fail(http.StatusNotFound, "Канал не найден").write(w)
		return
	}
	if memberID == hub.OwnerID {
		fail(http.StatusBadRequest, "Роль владельца канала нельзя изменить").write(w)
		return
	}
	var request struct {
		RoleID int64 `json:"roleId"`
	}
	if err := decode(r, &request); err != nil || request.RoleID < 0 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if request.RoleID != 0 {
		if _, err := a.store.HubRoleByID(hubID, request.RoleID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				fail(http.StatusNotFound, "Роль канала не найдена").write(w)
			} else {
				fail(http.StatusInternalServerError, "Не удалось проверить роль").write(w)
			}
			return
		}
	}
	if !a.store.OwnsHub(hubID, user.ID) && (memberID == user.ID || !a.mayEditHubRole(hubID, user.ID, request.RoleID, nil) || a.store.IsHubAdminRole(hubID, memberID)) {
		fail(403, "Назначать администраторов может только создатель").write(w)
		return
	}
	if err := a.changeRoomRoles(hubID, memberID, 0, func() error { return a.store.AssignHubRole(hubID, memberID, request.RoleID) }); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

func (a *server) hubBan(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверный канал").write(w)
		return
	}
	if !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	if r.Method == http.MethodDelete {
		memberID, err := parseInt64(chi.URLParam(r, "userId"))
		if err != nil || memberID <= 0 {
			fail(http.StatusBadRequest, "Неверный пользователь").write(w)
			return
		}
		if err := a.store.UnbanFromHub(hubID, memberID); err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		a.broadcastHub(hubID)
		if hub := a.hubOr404(w, hubID); hub != nil {
			writeJSON(w, http.StatusOK, a.hubJSON(hub))
		}
		return
	}
	var request struct {
		UserID int64 `json:"userId"`
	}
	if err := decode(r, &request); err != nil || request.UserID <= 0 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	hub, err := a.store.HubByID(hubID)
	if err != nil {
		fail(http.StatusNotFound, "Канал не найден").write(w)
		return
	}
	if request.UserID == hub.OwnerID {
		fail(http.StatusBadRequest, "Владельца канала нельзя заблокировать").write(w)
		return
	}
	if _, err := a.store.UserByID(request.UserID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(http.StatusBadRequest, "Пользователь не найден").write(w)
		} else {
			fail(http.StatusInternalServerError, "Не удалось проверить пользователя").write(w)
		}
		return
	}
	if err := a.store.BanFromHub(hubID, request.UserID, user.ID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.disconnectHubVoice(hubID, request.UserID, "banned")
	a.hub.Send(request.UserID, map[string]any{"type": "hub:removed", "hubId": hubID, "reason": "banned"})
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

func (a *server) hubRole(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	if r.Method == http.MethodPost {
		var request struct {
			Name  string `json:"name"`
			Color string `json:"color"`
			Perms int64  `json:"perms"`
		}
		if err := decode(r, &request); err != nil {
			fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
			return
		}
		if request.Color != "" && !isHexColor(request.Color) {
			fail(http.StatusBadRequest, "Неверный цвет роли").write(w)
			return
		}
		if !a.mayEditHubRole(hubID, user.ID, 0, &request.Perms) {
			fail(403, "Управлять правами администратора может только создатель").write(w)
			return
		}
		if _, err := a.store.CreateHubRole(hubID, request.Name, request.Color, request.Perms); err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
	} else {
		roleID, err := parseInt64(chi.URLParam(r, "roleId"))
		if err != nil {
			fail(http.StatusBadRequest, "Неверная роль").write(w)
			return
		}
		if r.Method == http.MethodDelete {
			if !a.mayEditHubRole(hubID, user.ID, roleID, nil) {
				fail(403, "Управлять правами администратора может только создатель").write(w)
				return
			}
			if err := a.changeRoomRoles(hubID, 0, roleID, func() error { return a.store.DeleteHubRole(hubID, roleID) }); err != nil {
				if errors.Is(err, store.ErrNotFound) {
					fail(http.StatusNotFound, "Роль канала не найдена").write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось удалить роль").write(w)
				}
				return
			}
		} else {
			var request struct {
				Name  *string `json:"name"`
				Color *string `json:"color"`
				Perms *int64  `json:"perms"`
			}
			if err := decode(r, &request); err != nil {
				fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
				return
			}
			if request.Color != nil && *request.Color != "" && !isHexColor(*request.Color) {
				fail(http.StatusBadRequest, "Неверный цвет роли").write(w)
				return
			}
			if !a.mayEditHubRole(hubID, user.ID, roleID, request.Perms) {
				fail(403, "Управлять правами администратора может только создатель").write(w)
				return
			}
			if err := a.store.UpdateHubRole(hubID, roleID, request.Name, request.Color, request.Perms); err != nil {
				if errors.Is(err, store.ErrNotFound) {
					fail(http.StatusNotFound, "Роль канала не найдена").write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось изменить роль").write(w)
				}
				return
			}
		}
	}
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

// ---------- комнаты ----------

func (a *server) roomDelete(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room := a.roomOr404(w, roomID)
	if room == nil {
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	var roomMemberIDs []int64
	if room.HubID != nil {
		roomMemberIDs, _ = a.store.RoomMemberIDs(roomID)
	}
	if err := a.store.DeleteRoom(roomID); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	if room.Kind == "voice" {
		a.voice.closeRoom(roomID, "deleted")
		slogWarn("delete LiveKit room", a.livekit.DeleteRoom(roomID))
	}
	if room.HubID != nil {
		// Если это была последняя комната группы — группа больше не нужна.
		if room.GroupID != nil {
			_ = a.store.DeleteRoomGroupIfEmpty(*room.HubID, *room.GroupID)
		}
		// Комнату убираем только у её участников, а не у всего канала.
		for _, userID := range roomMemberIDs {
			a.hub.Send(userID, map[string]any{"type": "room:removed", "roomId": roomID})
		}
		a.broadcastHub(*room.HubID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *server) roomAdminAction(w http.ResponseWriter, r *http.Request, action string) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room := a.roomOr404(w, roomID)
	if room == nil {
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	// A channel room owner may manage that room, but channel-wide bans and
	// channel roles affect the entire hub and require hub-manager authority.
	if room.HubID != nil && (action == "bans" || action == "role" || action == "roles") && !a.hubManager(*room.HubID, user.ID) {
		fail(http.StatusForbidden, "Для управления каналом нужны права управляющего").write(w)
		return
	}
	switch action {
	case "bans":
		if r.Method == http.MethodDelete {
			userID, err := parseInt64(chi.URLParam(r, "userId"))
			if err != nil || userID <= 0 {
				fail(http.StatusBadRequest, "Неверный пользователь").write(w)
				return
			}
			if room.HubID != nil {
				err = a.store.UnbanFromHub(*room.HubID, userID)
			} else {
				err = a.store.UnbanFromRoom(roomID, userID)
			}
			if err != nil {
				fail(http.StatusInternalServerError, "Не удалось снять блокировку").write(w)
				return
			}
			if room.HubID != nil {
				a.broadcastHub(*room.HubID)
			}
		} else {
			var request struct {
				UserID int64 `json:"userId"`
			}
			if err := decode(r, &request); err != nil || request.UserID <= 0 {
				fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
				return
			}
			if _, err := a.store.UserByID(request.UserID); err != nil {
				if errors.Is(err, store.ErrNotFound) {
					fail(http.StatusBadRequest, "Пользователь не найден").write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось проверить пользователя").write(w)
				}
				return
			}
			if room.HubID != nil {
				hub, err := a.store.HubByID(*room.HubID)
				if err != nil {
					fail(http.StatusNotFound, "Канал не найден").write(w)
					return
				}
				if request.UserID == hub.OwnerID {
					fail(http.StatusBadRequest, "Владельца канала нельзя заблокировать").write(w)
					return
				}
				// В канале бан общий: убираем из канала и всех его комнат
				err = a.store.BanFromHub(*room.HubID, request.UserID, user.ID)
				if err != nil {
					fail(http.StatusInternalServerError, "Не удалось заблокировать пользователя").write(w)
					return
				}
				a.disconnectHubVoice(*room.HubID, request.UserID, "banned")
				a.hub.Send(request.UserID, map[string]any{"type": "hub:removed", "hubId": *room.HubID, "reason": "banned"})
				a.broadcastHubRooms(*room.HubID)
				a.broadcastHub(*room.HubID)
			} else {
				err = a.store.BanFromRoom(roomID, request.UserID, user.ID)
				if err != nil {
					fail(http.StatusInternalServerError, "Не удалось заблокировать пользователя").write(w)
					return
				}
				a.disconnectVoice(roomID, request.UserID, "banned")
				a.hub.Send(request.UserID, map[string]any{"type": "room:removed", "roomId": roomID, "reason": "banned"})
				a.notifyRoom(roomID)
			}
		}
	case "members":
		userID, err := parseInt64(chi.URLParam(r, "userId"))
		if err != nil || userID <= 0 {
			fail(http.StatusBadRequest, "Неверный пользователь").write(w)
			return
		}
		if userID == room.OwnerID {
			fail(http.StatusBadRequest, "Создатель не может выйти из своей комнаты — её можно только удалить").write(w)
			return
		}
		member, err := a.store.IsRoomMember(roomID, userID)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить участника комнаты").write(w)
			return
		}
		if !member {
			fail(http.StatusNotFound, "Участник комнаты не найден").write(w)
			return
		}
		if err := a.store.RemoveRoomMember(roomID, userID); err != nil {
			fail(http.StatusInternalServerError, "Не удалось удалить участника комнаты").write(w)
			return
		}
		a.disconnectVoice(roomID, userID, "kicked")
		a.hub.Send(userID, map[string]any{"type": "room:removed", "roomId": roomID, "reason": "kicked"})
		a.notifyRoom(roomID)
	case "role":
		userID, err := parseInt64(chi.URLParam(r, "userId"))
		if err != nil || userID <= 0 {
			fail(http.StatusBadRequest, "Неверный пользователь").write(w)
			return
		}
		member := false
		if room.HubID != nil {
			member, err = a.store.IsHubMember(*room.HubID, userID)
		} else {
			member, err = a.store.IsRoomMember(roomID, userID)
		}
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить участника").write(w)
			return
		}
		if !member {
			fail(http.StatusNotFound, "Участник не найден").write(w)
			return
		}
		var request struct {
			RoleID int64 `json:"roleId"`
		}
		if err := decode(r, &request); err != nil || request.RoleID < 0 {
			fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
			return
		}
		if room.HubID != nil {
			if request.RoleID != 0 {
				_, err = a.store.HubRoleByID(*room.HubID, request.RoleID)
				if err != nil {
					if errors.Is(err, sql.ErrNoRows) {
						fail(http.StatusNotFound, "Роль канала не найдена").write(w)
					} else {
						fail(http.StatusInternalServerError, "Не удалось проверить роль").write(w)
					}
					return
				}
			}
			if !a.store.OwnsHub(*room.HubID, user.ID) && (userID == user.ID || !a.mayEditHubRole(*room.HubID, user.ID, request.RoleID, nil) || a.store.IsHubAdminRole(*room.HubID, userID)) {
				fail(403, "Назначать администраторов может только создатель").write(w)
				return
			}
			if err := a.changeRoomRoles(*room.HubID, userID, 0, func() error { return a.store.AssignHubRole(*room.HubID, userID, request.RoleID) }); err != nil {
				fail(http.StatusInternalServerError, "Не удалось назначить роль").write(w)
				return
			}
		} else {
			if request.RoleID != 0 {
				_, err = a.store.RoomRoleByID(roomID, request.RoleID)
				if err != nil {
					if errors.Is(err, sql.ErrNoRows) {
						fail(http.StatusNotFound, "Роль комнаты не найдена").write(w)
					} else {
						fail(http.StatusInternalServerError, "Не удалось проверить роль").write(w)
					}
					return
				}
			}
			if err := a.store.AssignRoomRole(roomID, userID, request.RoleID); err != nil {
				fail(http.StatusInternalServerError, "Не удалось назначить роль").write(w)
				return
			}
		}
		if room.HubID != nil {
			a.broadcastHubRooms(*room.HubID)
			a.broadcastHub(*room.HubID)
		}
	case "roles":
		if room.HubID != nil {
			if err := a.hubRoomRoles(r, roomID, *room.HubID, user); err != nil {
				if apiErr, ok := err.(*apiError); ok {
					apiErr.write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось изменить роли").write(w)
				}
				return
			}
			break
		}
		if r.Method == http.MethodPost {
			var request struct {
				Name  string `json:"name"`
				Color string `json:"color"`
				Perms int64  `json:"perms"`
			}
			if err := decode(r, &request); err != nil {
				fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
				return
			}
			if request.Color != "" && !isHexColor(request.Color) {
				fail(http.StatusBadRequest, "Неверный цвет роли").write(w)
				return
			}
			if _, err := a.store.CreateRoomRole(roomID, request.Name, request.Color, request.Perms); err != nil {
				fail(http.StatusInternalServerError, "Не удалось создать роль").write(w)
				return
			}
		} else if r.Method == http.MethodDelete {
			roleID, err := parseInt64(chi.URLParam(r, "roleId"))
			if err != nil || roleID <= 0 {
				fail(http.StatusBadRequest, "Неверная роль").write(w)
				return
			}
			if err := a.store.DeleteRoomRole(roomID, roleID); err != nil {
				if errors.Is(err, store.ErrNotFound) {
					fail(http.StatusNotFound, "Роль комнаты не найдена").write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось удалить роль").write(w)
				}
				return
			}
		} else {
			roleID, err := parseInt64(chi.URLParam(r, "roleId"))
			if err != nil || roleID <= 0 {
				fail(http.StatusBadRequest, "Неверная роль").write(w)
				return
			}
			var request struct {
				Name  *string `json:"name"`
				Color *string `json:"color"`
				Perms *int64  `json:"perms"`
			}
			if err := decode(r, &request); err != nil {
				fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
				return
			}
			if request.Color != nil && *request.Color != "" && !isHexColor(*request.Color) {
				fail(http.StatusBadRequest, "Неверный цвет роли").write(w)
				return
			}
			if err := a.store.UpdateRoomRole(roomID, roleID, request.Name, request.Color, request.Perms); err != nil {
				if errors.Is(err, store.ErrNotFound) {
					fail(http.StatusNotFound, "Роль комнаты не найдена").write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось изменить роль").write(w)
				}
				return
			}
		}
	default:
		fail(http.StatusNotFound, "Не найдено").write(w)
		return
	}
	a.notifyRoom(roomID)
	updated, err := a.store.RoomByID(roomID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
			return
		}
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, a.roomJSON(updated))
}
func (a *server) roomBans(w http.ResponseWriter, r *http.Request) { a.roomAdminAction(w, r, "bans") }
func (a *server) roomMembers(w http.ResponseWriter, r *http.Request) {
	a.roomAdminAction(w, r, "members")
}
func (a *server) roomRole(w http.ResponseWriter, r *http.Request)  { a.roomAdminAction(w, r, "role") }
func (a *server) roomRoles(w http.ResponseWriter, r *http.Request) { a.roomAdminAction(w, r, "roles") }

func (a *server) hubAddMembers(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hubID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil || !a.hubManager(hubID, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	var request struct {
		UserID  int64   `json:"userId"`
		UserIDs []int64 `json:"userIds"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	ids := request.UserIDs
	if request.UserID != 0 {
		ids = append(ids, request.UserID)
	}
	if len(ids) == 0 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	// Direct member addition must enforce the same ban policy as invitations.
	// Validate the full batch before mutating any memberships.
	for _, id := range ids {
		if id <= 0 {
			fail(http.StatusBadRequest, "Неверный пользователь").write(w)
			return
		}
		if _, err := a.store.UserByID(id); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				fail(http.StatusBadRequest, "Пользователь не найден").write(w)
			} else {
				fail(http.StatusInternalServerError, "Не удалось проверить пользователя").write(w)
			}
			return
		}
		banned, err := a.store.IsHubBanned(hubID, id)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить ограничения канала").write(w)
			return
		}
		if banned {
			fail(http.StatusForbidden, "Заблокированного пользователя нельзя добавить в канал").write(w)
			return
		}
	}
	for _, id := range ids {
		if err := a.store.AddHubMemberWithRooms(hubID, id, 0); err != nil {
			if errors.Is(err, store.ErrHubBanned) {
				fail(http.StatusForbidden, "Заблокированного пользователя нельзя добавить в канал").write(w)
			} else {
				fail(http.StatusInternalServerError, "Не удалось добавить участника в канал").write(w)
			}
			return
		}
		a.hub.Send(id, map[string]any{"type": "hub:added", "hubId": hubID})
	}
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	if hub := a.hubOr404(w, hubID); hub != nil {
		writeJSON(w, http.StatusOK, a.hubJSON(hub))
	}
}

// hubRoomRoles — роли комнаты канала живут в канале (как в Node)
func (a *server) hubRoomRoles(r *http.Request, roomID, hubID int64, user *store.User) error {
	switch r.Method {
	case http.MethodPost:
		var request struct {
			Name  string `json:"name"`
			Color string `json:"color"`
			Perms int64  `json:"perms"`
		}
		if err := decode(r, &request); err != nil {
			return &apiError{status: http.StatusBadRequest, body: map[string]any{"error": "Неверный формат запроса"}}
		}
		if request.Color != "" && !isHexColor(request.Color) {
			return &apiError{status: http.StatusBadRequest, body: map[string]any{"error": "Неверный цвет роли"}}
		}
		if !a.mayEditHubRole(hubID, user.ID, 0, &request.Perms) {
			return fail(403, "Управлять правами администратора может только создатель")
		}
		if _, err := a.store.CreateHubRole(hubID, request.Name, request.Color, request.Perms); err != nil {
			return &apiError{status: http.StatusInternalServerError, body: map[string]any{"error": "Внутренняя ошибка сервера"}}
		}
	case http.MethodDelete:
		roleID, err := parseInt64(chi.URLParam(r, "roleId"))
		if err != nil || roleID <= 0 {
			return &apiError{status: http.StatusBadRequest, body: map[string]any{"error": "Неверная роль"}}
		}
		if !a.mayEditHubRole(hubID, user.ID, roleID, nil) {
			return fail(403, "Управлять правами администратора может только создатель")
		}
		if err := a.changeRoomRoles(hubID, 0, roleID, func() error { return a.store.DeleteHubRole(hubID, roleID) }); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return &apiError{status: http.StatusNotFound, body: map[string]any{"error": "Роль канала не найдена"}}
			}
			return &apiError{status: http.StatusInternalServerError, body: map[string]any{"error": "Внутренняя ошибка сервера"}}
		}
	default:
		roleID, err := parseInt64(chi.URLParam(r, "roleId"))
		if err != nil || roleID <= 0 {
			return &apiError{status: http.StatusBadRequest, body: map[string]any{"error": "Неверная роль"}}
		}
		var request struct {
			Name  *string `json:"name"`
			Color *string `json:"color"`
			Perms *int64  `json:"perms"`
		}
		if err := decode(r, &request); err != nil {
			return &apiError{status: http.StatusBadRequest, body: map[string]any{"error": "Неверный формат запроса"}}
		}
		if request.Color != nil && *request.Color != "" && !isHexColor(*request.Color) {
			return &apiError{status: http.StatusBadRequest, body: map[string]any{"error": "Неверный цвет роли"}}
		}
		if !a.mayEditHubRole(hubID, user.ID, roleID, request.Perms) {
			return fail(403, "Управлять правами администратора может только создатель")
		}
		if err := a.store.UpdateHubRole(hubID, roleID, request.Name, request.Color, request.Perms); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return &apiError{status: http.StatusNotFound, body: map[string]any{"error": "Роль канала не найдена"}}
			}
			return &apiError{status: http.StatusInternalServerError, body: map[string]any{"error": "Внутренняя ошибка сервера"}}
		}
	}
	a.broadcastHubRooms(hubID)
	a.broadcastHub(hubID)
	_ = roomID
	_ = user
	return nil
}

// roomTimeouts — кик на время: только чтение, из голоса выкидываем сразу.
func (a *server) roomTimeouts(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	if r.Method == http.MethodDelete {
		userID, err := parseInt64(chi.URLParam(r, "userId"))
		if err != nil || userID <= 0 {
			fail(http.StatusBadRequest, "Неверный участник").write(w)
			return
		}
		member, err := a.store.IsRoomMember(roomID, userID)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось проверить участника комнаты").write(w)
			return
		}
		if !member {
			fail(http.StatusNotFound, "Участник комнаты не найден").write(w)
			return
		}
		if err := a.store.ClearRoomTimeout(roomID, userID); err != nil {
			fail(http.StatusInternalServerError, "Не удалось снять ограничение").write(w)
			return
		}
		a.notifyRoom(roomID)
		updated, err := a.store.RoomByID(roomID)
		if err != nil {
			fail(http.StatusInternalServerError, "Не удалось обновить комнату").write(w)
			return
		}
		writeJSON(w, http.StatusOK, a.roomJSON(updated))
		return
	}
	var request struct {
		UserID  int64 `json:"userId"`
		Seconds int64 `json:"seconds"`
	}
	if err := decode(r, &request); err != nil || request.UserID <= 0 || request.Seconds < 1 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	member, err := a.store.IsRoomMember(roomID, request.UserID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось проверить участника комнаты").write(w)
		return
	}
	if !member {
		fail(http.StatusNotFound, "Участник комнаты не найден").write(w)
		return
	}
	if err := a.store.SetRoomTimeout(roomID, request.UserID, request.Seconds); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Из голоса — сразу, с причиной
	a.disconnectVoice(roomID, request.UserID, "kicked")
	a.notifyRoom(roomID)
	updated, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось обновить комнату").write(w)
		return
	}
	writeJSON(w, http.StatusOK, a.roomJSON(updated))
}
func (a *server) addRoomMember(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	var request struct {
		UserID  int64   `json:"userId"`
		UserIDs []int64 `json:"userIds"`
	}
	if err := decode(r, &request); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	ids := request.UserIDs
	if request.UserID != 0 {
		ids = append(ids, request.UserID)
	}
	if len(ids) == 0 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	for _, id := range ids {
		if id <= 0 {
			fail(http.StatusBadRequest, "Неверный пользователь").write(w)
			return
		}
		if _, err := a.store.UserByID(id); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				fail(http.StatusBadRequest, "Пользователь не найден").write(w)
			} else {
				fail(http.StatusInternalServerError, "Не удалось проверить пользователя").write(w)
			}
			return
		}
		if room.HubID != nil {
			banned, err := a.store.IsHubBanned(*room.HubID, id)
			if err != nil {
				fail(http.StatusInternalServerError, "Не удалось проверить ограничения канала").write(w)
				return
			}
			if banned {
				fail(http.StatusForbidden, "Заблокированного пользователя нельзя вернуть в комнату канала").write(w)
				return
			}
		}
	}
	for _, id := range ids {
		// Вернувшийся в комнату канала снова становится участником канала:
		// иначе он не увидит канал и не сможет писать
		if room.HubID != nil {
			if err := a.store.AddHubMemberWithRooms(*room.HubID, id, roomID); err != nil {
				if errors.Is(err, store.ErrHubBanned) {
					fail(http.StatusForbidden, "Заблокированного пользователя нельзя вернуть в комнату канала").write(w)
				} else {
					fail(http.StatusInternalServerError, "Не удалось добавить участника в комнату").write(w)
				}
				return
			}
		} else if err := a.store.AddRoomMember(roomID, id); err != nil {
			fail(http.StatusInternalServerError, "Не удалось добавить участника в комнату").write(w)
			return
		}
	}
	body := a.notifyRoom(roomID)
	if body == nil {
		fail(http.StatusInternalServerError, "Не удалось обновить комнату").write(w)
		return
	}
	// Вернувшемуся нужен весь канал: комнаты в его списке могло уже не быть
	if room.HubID != nil {
		a.broadcastHub(*room.HubID)
	}
	writeJSON(w, http.StatusOK, body)
}

// disconnectMember — модератор отключает человека от голоса, не выгоняя из комнаты.
func (a *server) disconnectMember(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	var request struct {
		UserID int64 `json:"userId"`
	}
	if err := decode(r, &request); err != nil || request.UserID <= 0 {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	a.disconnectVoice(roomID, request.UserID, "kicked")
	updated, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось обновить комнату").write(w)
		return
	}
	writeJSON(w, http.StatusOK, a.roomJSON(updated))
}
func (a *server) voiceKick(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	roomID, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(http.StatusBadRequest, "Неверная комната").write(w)
		return
	}
	room, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusNotFound, "Комната не найдена").write(w)
		return
	}
	if !a.roomManager(room, user.ID) {
		fail(http.StatusForbidden, "Нет прав").write(w)
		return
	}
	targetID, err := parseInt64(chi.URLParam(r, "userId"))
	if err != nil || targetID <= 0 {
		fail(http.StatusBadRequest, "Неверный пользователь").write(w)
		return
	}
	a.disconnectVoice(roomID, targetID, "kicked")
	updated, err := a.store.RoomByID(roomID)
	if err != nil {
		fail(http.StatusInternalServerError, "Не удалось обновить комнату").write(w)
		return
	}
	writeJSON(w, http.StatusOK, a.roomJSON(updated))
}
