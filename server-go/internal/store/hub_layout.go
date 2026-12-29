package store

import (
	"database/sql"
	"errors"
)

func (s *Store) HubLayout(userID int64) (string, int64, error) {
	var data string
	var revision int64
	err := s.db.QueryRow("SELECT layout, revision FROM user_hub_layout WHERE user_id = ?", userID).Scan(&data, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, nil
	}
	return data, revision, err
}

// Only the first device may import its old local preferences. A later
// import must never undo a drag that has already reached the server.
func (s *Store) SaveHubLayout(userID int64, data string, initial bool) (int64, error) {
	var revision int64
	err := s.db.QueryRow(`INSERT INTO user_hub_layout(user_id, layout, revision) VALUES (?, ?, 1)
		ON CONFLICT(user_id) DO UPDATE SET layout = excluded.layout, revision = revision + 1
		WHERE NOT ? RETURNING revision`, userID, data, initial).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return revision, err
}
