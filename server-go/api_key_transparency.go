package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"sort"
	"strconv"
	"time"
)

// Публичный экспорт только хешей и подписей: внешний GitHub-журнал не должен
// получать открытые ключи и идентификаторы пользователей.
func (a *server) keyTransparencyExport(w http.ResponseWriter, r *http.Request) {
	if !a.limits.allow("key-transparency:"+clientIP(r), 4, time.Minute) {
		fail(http.StatusTooManyRequests, "Слишком много запросов журнала ключей, подождите минуту").write(w)
		return
	}
	rows, err := a.store.AllKeyHistory()
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	byUser := map[string][]map[string]any{}
	updatedAt := int64(0)
	for _, row := range rows {
		if row.ChangedAt > updatedAt {
			updatedAt = row.ChangedAt
		}
		mac := hmac.New(sha256.New, a.secret)
		mac.Write([]byte(strconv.FormatInt(row.UserID, 10)))
		userHash := hex.EncodeToString(mac.Sum(nil))
		byUser[userHash] = append(byUser[userHash], map[string]any{
			"prevHash":  row.PrevHash,
			"entryHash": row.EntryHash,
			"signature": row.Signature,
			"changedAt": row.ChangedAt,
		})
	}
	userHashes := make([]string, 0, len(byUser))
	for userHash := range byUser {
		userHashes = append(userHashes, userHash)
	}
	sort.Strings(userHashes)
	users := make([]map[string]any, 0, len(userHashes))
	for _, userHash := range userHashes {
		users = append(users, map[string]any{"userHash": userHash, "entries": byUser[userHash]})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"updatedAt": updatedAt,
		"users":     users,
	})
}
