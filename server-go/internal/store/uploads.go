package store

import (
	"database/sql"
	"encoding/json"
	"errors"
)

type Upload struct {
	ID      string
	OwnerID int64
	Name    string
	Mime    string
	Size    int64
	Kind    string
	Used    bool
}

func (s *Store) CreateUpload(id string, ownerID int64, name, mime string, size int64, kind string) (*Upload, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`
		INSERT INTO uploads (id, owner_id, name, mime, size, kind, used, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, unixepoch())`,
		id, ownerID, name, mime, size, kind); err != nil {
		return nil, err
	}
	var upload Upload
	var used int
	if err := tx.QueryRow(`SELECT id, owner_id, name, mime, size, kind, used FROM uploads WHERE id = ?`, id).
		Scan(&upload.ID, &upload.OwnerID, &upload.Name, &upload.Mime, &upload.Size, &upload.Kind, &used); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	upload.Used = used != 0
	return &upload, nil
}

func (s *Store) UploadByID(id string) (*Upload, error) {
	var upload Upload
	var used int
	err := s.db.QueryRow(`SELECT id, owner_id, name, mime, size, kind, used FROM uploads WHERE id = ?`, id).
		Scan(&upload.ID, &upload.OwnerID, &upload.Name, &upload.Mime, &upload.Size, &upload.Kind, &used)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	upload.Used = used != 0
	return &upload, nil
}

// MarkUploadsUsed atomically validates and protects a complete attachment set
// from orphan collection before the corresponding message insert is attempted.
func (s *Store) MarkUploadsUsed(ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	for _, id := range ids {
		result, err := tx.Exec(`UPDATE uploads SET used = 1, orphaned_at = NULL WHERE id = ?`, id)
		if err != nil {
			return errors.Join(err, tx.Rollback())
		}
		changed, err := result.RowsAffected()
		if err != nil {
			return errors.Join(err, tx.Rollback())
		}
		if changed == 0 {
			return errors.Join(ErrNotFound, tx.Rollback())
		}
	}
	return tx.Commit()
}

// DeleteOrphanedUploads tracks message references before deleting rows/files.
// The 48-hour grace period outlives signed URLs and cleans up uploads left
// behind by failed message inserts without purging referenced history.
func (s *Store) DeleteOrphanedUploads(now int64) ([]string, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	referenced := map[string]bool{}
	rows, err := tx.Query(`SELECT attachments FROM messages UNION ALL SELECT attachments FROM room_messages`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var raw sql.NullString
		if err := rows.Scan(&raw); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		if !raw.Valid || raw.String == "" {
			continue
		}
		var attachments []struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal([]byte(raw.String), &attachments); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		for _, attachment := range attachments {
			if attachment.ID != "" {
				referenced[attachment.ID] = true
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	rows, err = tx.Query(`SELECT id, orphaned_at FROM uploads`)
	if err != nil {
		return nil, err
	}
	type uploadState struct {
		id         string
		orphanedAt sql.NullInt64
	}
	var uploads []uploadState
	for rows.Next() {
		var upload uploadState
		if err := rows.Scan(&upload.id, &upload.orphanedAt); err != nil {
			return nil, errors.Join(err, rows.Close())
		}
		uploads = append(uploads, upload)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Join(err, rows.Close())
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	deleted := make([]string, 0)
	const graceSeconds = 48 * 60 * 60
	for _, upload := range uploads {
		if referenced[upload.id] {
			if upload.orphanedAt.Valid {
				if _, err := tx.Exec(`UPDATE uploads SET orphaned_at = NULL WHERE id = ?`, upload.id); err != nil {
					return nil, err
				}
			}
			continue
		}
		if !upload.orphanedAt.Valid {
			if _, err := tx.Exec(`UPDATE uploads SET orphaned_at = ? WHERE id = ? AND orphaned_at IS NULL`, now, upload.id); err != nil {
				return nil, err
			}
			continue
		}
		if upload.orphanedAt.Int64 > now-graceSeconds {
			continue
		}
		result, err := tx.Exec(`DELETE FROM uploads WHERE id = ? AND orphaned_at = ?`, upload.id, upload.orphanedAt.Int64)
		if err != nil {
			return nil, err
		}
		changed, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if changed != 0 {
			deleted = append(deleted, upload.id)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return deleted, nil
}
