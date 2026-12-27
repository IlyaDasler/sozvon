package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// UserIdentifiers — только то, что нужно для blacklist. Наружу не отдаётся.
type UserIdentifiers struct {
	Username  string
	Email     string
	PhoneHMAC string
	OAuthIDs  []string
	Devices   []string
	IPHashes  []string
}

func (s *Store) UserIdentifiers(userID int64) (*UserIdentifiers, error) {
	var out UserIdentifiers
	err := s.db.QueryRow(`SELECT username, COALESCE(email, ''), COALESCE(phone_hmac, '') FROM users WHERE id = ?`, userID).
		Scan(&out.Username, &out.Email, &out.PhoneHMAC)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`SELECT provider_user_id FROM identities WHERE user_id = ?`, userID)
	if err != nil {
		return nil, err
	}
	out.OAuthIDs, err = collectStringRows(rows)
	if err != nil {
		return nil, fmt.Errorf("read oauth identifiers: %w", err)
	}
	rows, err = s.db.Query(`SELECT COALESCE(device_key_hash, '') FROM sessions WHERE user_id = ? AND COALESCE(device_key_hash, '') <> ''`, userID)
	if err != nil {
		return nil, err
	}
	out.Devices, err = collectStringRows(rows)
	if err != nil {
		return nil, fmt.Errorf("read device identifiers: %w", err)
	}
	// IP-хеши уже хранятся в сессиях только как хеши; сырых IP в базе нет.
	rows, err = s.db.Query(`SELECT DISTINCT COALESCE(ip_hash, '') FROM sessions WHERE user_id = ? AND COALESCE(ip_hash, '') <> ''`, userID)
	if err != nil {
		return nil, err
	}
	out.IPHashes, err = collectStringRows(rows)
	if err != nil {
		return nil, fmt.Errorf("read IP identifiers: %w", err)
	}
	return &out, nil
}

// collectStringRows treats iteration and Close failures as incomplete reads.
// This is important when the result is used to populate a security blacklist.
func collectStringRows(rows *sql.Rows) ([]string, error) {
	values := make([]string, 0)
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		values = append(values, value)
	}
	err := rows.Err()
	return values, errors.Join(err, rows.Close())
}

// PurgeUser удаляет серверную историю и ключи, оставляя tombstone для аудита.
// Сообщения пользователя в чужих каналах сохраняются: удаляются только его
// личные переписки, принадлежащие ему каналы и служебные записи.
func (s *Store) PurgeUser(userID, by int64, reason string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := purgeUserTx(tx, userID, by, reason); err != nil {
		return err
	}
	return tx.Commit()
}

// BanAndPurgeUser atomically writes all blacklist identifiers and purges the account.
// If any blacklist write or purge step fails, neither the blacklist nor account changes persist.
func (s *Store) BanAndPurgeUser(userID, by int64, reason string, entries []BlacklistEntry) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := banAndPurgeUserTx(tx, userID, by, reason, entries); err != nil {
		return err
	}
	return tx.Commit()
}

// ApproveBanAndPurgeUser claims a pending approval and applies its ban in one transaction.
func (s *Store) ApproveBanAndPurgeUser(userID, by int64, reason string, entries []BlacklistEntry, approvalID, approvedBy int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := claimApprovalTx(tx, approvalID, approvedBy); err != nil {
		return err
	}
	if err := banAndPurgeUserTx(tx, userID, by, reason, entries); err != nil {
		return err
	}
	return tx.Commit()
}

func banAndPurgeUserTx(tx *sql.Tx, userID, by int64, reason string, entries []BlacklistEntry) error {
	now := time.Now().UnixMilli()
	for _, entry := range entries {
		if strings.TrimSpace(entry.Kind) == "" || strings.TrimSpace(entry.ValueHMAC) == "" {
			return fmt.Errorf("invalid blacklist entry")
		}
		if _, err := tx.Exec(`INSERT INTO admin_blacklist (kind, value_hmac, user_id, reason, created_by, created_at)
			SELECT ?, ?, ?, ?, ?, ?
			WHERE NOT EXISTS (SELECT 1 FROM admin_blacklist WHERE kind = ? AND value_hmac = ? AND restored_at IS NULL)`,
			entry.Kind, entry.ValueHMAC, userID, reason, by, now, entry.Kind, entry.ValueHMAC); err != nil {
			return fmt.Errorf("blacklist %s: %w", entry.Kind, err)
		}
	}
	if err := purgeUserTx(tx, userID, by, reason); err != nil {
		return err
	}
	return nil
}

func purgeUserTx(tx *sql.Tx, userID, by int64, reason string) error {
	now := time.Now().UnixMilli()
	// Личные переписки пользователя на сервере.
	if err := deleteUserDMMessagesTx(tx, userID); err != nil {
		return err
	}
	// Принадлежащие пользователю каналы и их комнаты.
	roomIDs, err := userRoomIDs(tx, userID)
	if err != nil {
		return err
	}
	for _, roomID := range roomIDs {
		if err := deleteRoomMessagesAndReferencesTx(tx, roomID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM rooms WHERE id = ?`, roomID); err != nil {
			return err
		}
	}
	var hubIDs []int64
	hubRows, err := tx.Query(`SELECT id FROM hubs WHERE owner_id = ?`, userID)
	if err != nil {
		return err
	}
	for hubRows.Next() {
		var hubID int64
		if err := hubRows.Scan(&hubID); err != nil {
			return errors.Join(err, hubRows.Close())
		}
		hubIDs = append(hubIDs, hubID)
	}
	if err := hubRows.Err(); err != nil {
		return errors.Join(err, hubRows.Close())
	}
	if err := hubRows.Close(); err != nil {
		return err
	}
	for _, hubID := range hubIDs {
		ownedRooms, err := hubRoomIDs(tx, hubID)
		if err != nil {
			return err
		}
		for _, roomID := range ownedRooms {
			if err := deleteRoomMessagesAndReferencesTx(tx, roomID); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(`DELETE FROM hubs WHERE owner_id = ?`, userID); err != nil {
		return err
	}
	// Сообщения в чужих каналах остаются. Убираем только реакции/пины самого пользователя.
	for _, query := range []string{
		`DELETE FROM message_reactions WHERE user_id = ?`,
		`DELETE FROM message_pins WHERE by_id = ?`,
		`DELETE FROM contacts WHERE user_id = ? OR contact_id = ?`,
		`DELETE FROM friend_requests WHERE from_id = ? OR to_id = ?`,
		`DELETE FROM blocks WHERE user_id = ? OR blocked_id = ?`,
		`DELETE FROM read_state WHERE user_id = ?`,
		`DELETE FROM key_backups WHERE user_id = ?`,
		`DELETE FROM prekey_bundles WHERE user_id = ?`,
		`DELETE FROM device_prekeys WHERE user_id = ?`,
		`DELETE FROM user_key_history WHERE user_id = ?`,
		`DELETE FROM identities WHERE user_id = ?`,
		`DELETE FROM sessions WHERE user_id = ?`,
		`DELETE FROM uploads WHERE owner_id = ?`,
		`DELETE FROM admin_sessions WHERE user_id = ?`,
	} {
		if _, err := tx.Exec(query, userID, userID); err != nil {
			// У части таблиц только один плейсхолдер — повторяем с одним аргументом.
			if _, retryErr := tx.Exec(query, userID); retryErr != nil {
				return fmt.Errorf("purge: %w", retryErr)
			}
		}
	}
	_, err = tx.Exec(`UPDATE users SET
		password_hash = '!', email = NULL, phone_hmac = NULL, telegram_recovery_chat_id = NULL, public_key = NULL,
		totp_secret = NULL, totp_pending = NULL, totp_recovery = NULL, totp_last_step = 0,
		bio = '', avatar = NULL, banner = NULL, game = '', status = 'offline',
		banned_at = ?, banned_by = ?, ban_reason = ?, suspended_at = NULL, suspended_by = NULL,
		suspended_reason = '', deleted_at = NULL
		WHERE id = ?`, now, by, reason, userID)
	if err != nil {
		return err
	}
	return nil
}

func deleteUserDMMessagesTx(tx *sql.Tx, userID int64) error {
	for _, query := range []string{
		`DELETE FROM message_reactions WHERE kind = 'dm' AND message_id IN (SELECT id FROM messages WHERE from_id = ? OR to_id = ?)`,
		`DELETE FROM message_pins WHERE kind = 'dm' AND message_id IN (SELECT id FROM messages WHERE from_id = ? OR to_id = ?)`,
		`DELETE FROM messages WHERE from_id = ? OR to_id = ?`,
	} {
		if _, err := tx.Exec(query, userID, userID); err != nil {
			return err
		}
	}
	return nil
}

func userRoomIDs(tx *sql.Tx, userID int64) ([]int64, error) {
	rows, err := tx.Query(`SELECT id FROM rooms WHERE owner_id = ?`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// RestoreBannedUser снимает бан и возвращает пустой аккаунт. История и ключи не восстанавливаются.
func (s *Store) RestoreBannedUser(userID int64, passwordHash string) error {
	res, err := s.db.Exec(`UPDATE users SET banned_at = NULL, banned_by = NULL, ban_reason = '',
		restored_at = unixepoch() * 1000, password_hash = ?, deleted_at = NULL,
		public_key = NULL, email = NULL, phone_hmac = NULL, telegram_recovery_chat_id = NULL,
		totp_secret = NULL, totp_pending = NULL, totp_recovery = NULL, totp_last_step = 0,
		avatar = NULL, banner = NULL, bio = '', game = '', status = 'offline'
		WHERE id = ? AND banned_at IS NOT NULL`, passwordHash, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// RestoreBannedUserAndClearBlacklist atomically restores the account and its identifiers.
func (s *Store) RestoreBannedUserAndClearBlacklist(userID, restoredBy int64, passwordHash string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE users SET banned_at = NULL, banned_by = NULL, ban_reason = '',
		restored_at = unixepoch() * 1000, password_hash = ?, deleted_at = NULL,
		public_key = NULL, email = NULL, phone_hmac = NULL, telegram_recovery_chat_id = NULL,
		totp_secret = NULL, totp_pending = NULL, totp_recovery = NULL, totp_last_step = 0,
		avatar = NULL, banner = NULL, bio = '', game = '', status = 'offline'
		WHERE id = ? AND banned_at IS NOT NULL`, passwordHash, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec(`UPDATE admin_blacklist SET restored_at = ?, restored_by = ? WHERE user_id = ? AND restored_at IS NULL`, time.Now().UnixMilli(), restoredBy, userID); err != nil {
		return fmt.Errorf("clear user blacklist: %w", err)
	}
	return tx.Commit()
}

func (s *Store) DeleteChannel(kind string, id int64) error {
	switch kind {
	case "hub":
		return s.DeleteHub(id)
	case "room":
		return s.DeleteRoom(id)
	default:
		return fmt.Errorf("invalid channel kind")
	}
}

// ApproveAndDeleteChannel claims a pending approval and deletes its target atomically.
func (s *Store) ApproveAndDeleteChannel(kind string, id, approvalID, approvedBy int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := claimApprovalTx(tx, approvalID, approvedBy); err != nil {
		return err
	}
	var res sql.Result
	switch kind {
	case "hub":
		roomIDs, err := hubRoomIDs(tx, id)
		if err != nil {
			return err
		}
		for _, roomID := range roomIDs {
			if err := deleteRoomMessagesAndReferencesTx(tx, roomID); err != nil {
				return err
			}
		}
		res, err = tx.Exec(`DELETE FROM hubs WHERE id = ?`, id)
	case "room":
		if err := deleteRoomMessagesAndReferencesTx(tx, id); err != nil {
			return err
		}
		res, err = tx.Exec(`DELETE FROM rooms WHERE id = ?`, id)
	default:
		return fmt.Errorf("invalid channel kind")
	}
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

func claimApprovalTx(tx *sql.Tx, id, by int64) error {
	res, err := tx.Exec(`UPDATE admin_approvals SET status = 'approved', approved_by = ?, approved_at = ?, resolution = 'approved'
		WHERE id = ? AND status = 'pending'`, by, time.Now().UnixMilli(), id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) CreateApproval(action, targetType string, targetID int64, payload, reason string, requestedBy int64) (int64, error) {
	now := time.Now().UnixMilli()
	res, err := s.db.Exec(`INSERT INTO admin_approvals (action, target_type, target_id, payload, reason, requested_by, requested_at, status)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`, action, targetType, targetID, payload, reason, requestedBy, now)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) AdminApprovals(status string, limit int) ([]AdminApproval, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	query := `SELECT id, action, target_type, target_id, payload, reason, requested_by, requested_at, status,
		COALESCE(approved_by, 0), COALESCE(approved_at, 0), resolution FROM admin_approvals`
	args := []any{}
	if status != "" {
		query += ` WHERE status = ?`
		args = append(args, status)
	}
	query += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []AdminApproval
	for rows.Next() {
		var item AdminApproval
		if err := rows.Scan(&item.ID, &item.Action, &item.TargetType, &item.TargetID, &item.Payload, &item.Reason, &item.RequestedBy, &item.RequestedAt, &item.Status, &item.ApprovedBy, &item.ApprovedAt, &item.Resolution); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

func (s *Store) AdminApprovalByID(id int64) (*AdminApproval, error) {
	var item AdminApproval
	err := s.db.QueryRow(`SELECT id, action, target_type, target_id, payload, reason, requested_by, requested_at, status,
		COALESCE(approved_by, 0), COALESCE(approved_at, 0), resolution FROM admin_approvals WHERE id = ?`, id).
		Scan(&item.ID, &item.Action, &item.TargetType, &item.TargetID, &item.Payload, &item.Reason, &item.RequestedBy, &item.RequestedAt, &item.Status, &item.ApprovedBy, &item.ApprovedAt, &item.Resolution)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Store) ResolveApproval(id int64, approved bool, by int64, resolution string) error {
	status := "rejected"
	if approved {
		status = "approved"
	}
	res, err := s.db.Exec(`UPDATE admin_approvals SET status = ?, approved_by = ?, approved_at = ?, resolution = ?
		WHERE id = ? AND status = 'pending'`, status, by, time.Now().UnixMilli(), resolution, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) CancelApproval(id, by int64) error {
	res, err := s.db.Exec(`UPDATE admin_approvals SET status = 'cancelled', approved_by = ?, approved_at = ?, resolution = 'cancelled'
		WHERE id = ? AND status = 'pending' AND requested_by = ?`, by, time.Now().UnixMilli(), id, by)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) CreateReport(reporterID int64, targetType string, targetID int64, category, reason string) (int64, error) {
	now := time.Now().UnixMilli()
	res, err := s.db.Exec(`INSERT INTO moderation_reports (reporter_id, target_type, target_id, category, reason, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, reporterID, targetType, targetID, category, reason, now)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) ModerationReports(status string, limit, offset int) ([]ModerationReport, int, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	base := ` FROM moderation_reports`
	args := []any{}
	if status != "" {
		base += ` WHERE status = ?`
		args = append(args, status)
	}
	var total int
	if err := s.db.QueryRow("SELECT COUNT(*)"+base, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	query := `SELECT id, COALESCE(reporter_id, 0), target_type, target_id, category, reason, status, created_at,
		COALESCE(resolved_by, 0), COALESCE(resolved_at, 0), resolution` + base + ` ORDER BY id DESC LIMIT ? OFFSET ?`
	rows, err := s.db.Query(query, append(args, limit, offset)...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var list []ModerationReport
	for rows.Next() {
		var item ModerationReport
		if err := rows.Scan(&item.ID, &item.ReporterID, &item.TargetType, &item.TargetID, &item.Category, &item.Reason, &item.Status, &item.CreatedAt, &item.ResolvedBy, &item.ResolvedAt, &item.Resolution); err != nil {
			return nil, 0, err
		}
		list = append(list, item)
	}
	return list, total, rows.Err()
}

func (s *Store) ResolveReport(id int64, by int64, status, resolution string) error {
	if status != "resolved" && status != "rejected" {
		return fmt.Errorf("invalid report status")
	}
	res, err := s.db.Exec(`UPDATE moderation_reports SET status = ?, resolved_by = ?, resolved_at = ?, resolution = ?
		WHERE id = ? AND status = 'open'`, status, by, time.Now().UnixMilli(), resolution, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) CreateAppeal(username, contact, reason string) (int64, error) {
	res, err := s.db.Exec(`INSERT INTO moderation_appeals (username, contact, reason, created_at) VALUES (?, ?, ?, ?)`, username, contact, reason, time.Now().UnixMilli())
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) Appeals(status string, limit int) ([]map[string]any, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	query := `SELECT id, username, contact, reason, status, created_at, COALESCE(resolved_by,0), COALESCE(resolved_at,0), resolution FROM moderation_appeals`
	args := []any{}
	if status != "" {
		query += ` WHERE status = ?`
		args = append(args, status)
	}
	query += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []map[string]any
	for rows.Next() {
		var id, created, resolvedBy, resolvedAt int64
		var username, contact, reason, statusValue, resolution string
		if err := rows.Scan(&id, &username, &contact, &reason, &statusValue, &created, &resolvedBy, &resolvedAt, &resolution); err != nil {
			return nil, err
		}
		list = append(list, map[string]any{"id": id, "username": username, "contact": contact, "reason": reason, "status": statusValue, "createdAt": created, "resolvedBy": resolvedBy, "resolvedAt": resolvedAt, "resolution": resolution})
	}
	return list, rows.Err()
}

func (s *Store) ResolveAppeal(id, by int64, status, resolution string) error {
	if status != "accepted" && status != "rejected" {
		return fmt.Errorf("invalid appeal status")
	}
	res, err := s.db.Exec(`UPDATE moderation_appeals SET status = ?, resolved_by = ?, resolved_at = ?, resolution = ? WHERE id = ? AND status = 'open'`, status, by, time.Now().UnixMilli(), resolution, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func jsonPayload(value any) string {
	raw, _ := json.Marshal(value)
	return string(raw)
}
