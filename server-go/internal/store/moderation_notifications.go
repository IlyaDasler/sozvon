package store

import (
	"database/sql"
	"errors"
	"fmt"
	"time"
)

type ModerationNotification struct {
	ID        int64  `json:"id"`
	UserID    int64  `json:"userId"`
	ReportID  int64  `json:"reportId"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	CreatedAt int64  `json:"createdAt"`
	ReadAt    int64  `json:"readAt"`
}

func (s *Store) ModerationReportByID(id int64) (*ModerationReport, error) {
	var item ModerationReport
	err := s.db.QueryRow(`SELECT id, COALESCE(reporter_id, 0), target_type, target_id, category, reason, status, created_at,
		COALESCE(resolved_by, 0), COALESCE(resolved_at, 0), resolution FROM moderation_reports WHERE id = ?`, id).
		Scan(&item.ID, &item.ReporterID, &item.TargetType, &item.TargetID, &item.Category, &item.Reason, &item.Status, &item.CreatedAt, &item.ResolvedBy, &item.ResolvedAt, &item.Resolution)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Store) CreateReportNotifications(report ModerationReport) ([]ModerationNotification, error) {
	now := time.Now().UnixMilli()
	title := "Новая жалоба"
	body := "Поступила жалоба: " + report.Category
	rows, err := s.db.Query(`SELECT user_id FROM admin_role_grants
		WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
		AND (role = 'super_admin' OR (permissions & ?) != 0)
		GROUP BY user_id`, now, AdminPermReports)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var recipients []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		recipients = append(recipients, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	created := make([]ModerationNotification, 0, len(recipients))
	for _, userID := range recipients {
		res, err := tx.Exec(`INSERT OR IGNORE INTO moderation_notifications (user_id, report_id, kind, title, body, created_at)
			VALUES (?, ?, 'report_new', ?, ?, ?)`, userID, report.ID, title, body, now)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue
		}
		id, err := res.LastInsertId()
		if err != nil {
			return nil, err
		}
		created = append(created, ModerationNotification{ID: id, UserID: userID, ReportID: report.ID, Kind: "report_new", Title: title, Body: body, CreatedAt: now})
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return created, nil
}

// CreateReportWithNotifications commits the report and its durable moderator
// notices together. The caller only sends realtime/push after this succeeds.
func (s *Store) CreateReportWithNotifications(reporterID int64, targetType string, targetID int64, category, reason string) (int64, []ModerationNotification, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, nil, err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	res, err := tx.Exec(`INSERT INTO moderation_reports (reporter_id, target_type, target_id, category, reason, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, reporterID, targetType, targetID, category, reason, now)
	if err != nil {
		return 0, nil, err
	}
	reportID, err := res.LastInsertId()
	if err != nil {
		return 0, nil, err
	}
	rows, err := tx.Query(`SELECT user_id FROM admin_role_grants
		WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
		AND (role = 'super_admin' OR (permissions & ?) != 0)
		GROUP BY user_id`, now, AdminPermReports)
	if err != nil {
		return 0, nil, err
	}
	var recipients []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return 0, nil, errors.Join(err, rows.Close())
		}
		recipients = append(recipients, id)
	}
	if err := rows.Err(); err != nil {
		return 0, nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return 0, nil, err
	}
	title := "Новая жалоба"
	body := "Поступила жалоба: " + category
	notices := make([]ModerationNotification, 0, len(recipients))
	for _, userID := range recipients {
		inserted, err := tx.Exec(`INSERT INTO moderation_notifications (user_id, report_id, kind, title, body, created_at)
			VALUES (?, ?, 'report_new', ?, ?, ?)`, userID, reportID, title, body, now)
		if err != nil {
			return 0, nil, err
		}
		noticeID, err := inserted.LastInsertId()
		if err != nil {
			return 0, nil, err
		}
		notices = append(notices, ModerationNotification{ID: noticeID, UserID: userID, ReportID: reportID, Kind: "report_new", Title: title, Body: body, CreatedAt: now})
	}
	if err := tx.Commit(); err != nil {
		return 0, nil, err
	}
	return reportID, notices, nil
}

// ResolveReportWithNotification persists the decision and reporter feedback
// atomically so a saved decision cannot silently lose its notification.
func (s *Store) ResolveReportWithNotification(id, by int64, status, resolution string) (*ModerationNotification, error) {
	if status != "resolved" && status != "rejected" {
		return nil, fmt.Errorf("invalid report status")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	res, err := tx.Exec(`UPDATE moderation_reports SET status = ?, resolved_by = ?, resolved_at = ?, resolution = ?
		WHERE id = ? AND status = 'open'`, status, by, now, resolution, id)
	if err != nil {
		return nil, err
	}
	changed, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if changed == 0 {
		return nil, ErrNotFound
	}
	var reporterID int64
	if err := tx.QueryRow(`SELECT COALESCE(reporter_id, 0) FROM moderation_reports WHERE id = ?`, id).Scan(&reporterID); err != nil {
		return nil, err
	}
	var notice *ModerationNotification
	if reporterID > 0 {
		title := "Жалоба рассмотрена"
		body := "Решение: " + resolution
		inserted, err := tx.Exec(`INSERT INTO moderation_notifications (user_id, report_id, kind, title, body, created_at)
			VALUES (?, ?, 'report_decision', ?, ?, ?)`, reporterID, id, title, body, now)
		if err != nil {
			return nil, err
		}
		noticeID, err := inserted.LastInsertId()
		if err != nil {
			return nil, err
		}
		notice = &ModerationNotification{ID: noticeID, UserID: reporterID, ReportID: id, Kind: "report_decision", Title: title, Body: body, CreatedAt: now}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return notice, nil
}

func (s *Store) CreateReportDecisionNotification(report ModerationReport) (*ModerationNotification, error) {
	if report.ReporterID <= 0 {
		return nil, nil
	}
	resolution := report.Resolution
	if resolution == "" {
		if report.Status == "resolved" {
			resolution = "Приняты меры по результатам рассмотрения."
		} else {
			resolution = "Нарушение не подтвердилось."
		}
	}
	title := "Жалоба рассмотрена"
	body := "Решение: " + resolution
	now := time.Now().UnixMilli()
	res, err := s.db.Exec(`INSERT OR IGNORE INTO moderation_notifications (user_id, report_id, kind, title, body, created_at)
		VALUES (?, ?, 'report_decision', ?, ?, ?)`, report.ReporterID, report.ID, title, body, now)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &ModerationNotification{ID: id, UserID: report.ReporterID, ReportID: report.ID, Kind: "report_decision", Title: title, Body: body, CreatedAt: now}, nil
}

func (s *Store) ModerationNotifications(userID int64, limit int) ([]ModerationNotification, error) {
	if limit < 1 || limit > 100 {
		limit = 50
	}
	rows, err := s.db.Query(`SELECT id, report_id, kind, title, body, created_at, read_at FROM moderation_notifications
		WHERE user_id = ? ORDER BY id DESC LIMIT ?`, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []ModerationNotification
	for rows.Next() {
		var item ModerationNotification
		if err := rows.Scan(&item.ID, &item.ReportID, &item.Kind, &item.Title, &item.Body, &item.CreatedAt, &item.ReadAt); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

func (s *Store) MarkModerationNotificationsRead(userID int64, ids []int64) error {
	if len(ids) == 0 {
		_, err := s.db.Exec(`UPDATE moderation_notifications SET read_at = ? WHERE user_id = ? AND read_at = 0`, time.Now().UnixMilli(), userID)
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, id := range ids {
		if _, err := tx.Exec(`UPDATE moderation_notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at = 0`, time.Now().UnixMilli(), id, userID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
