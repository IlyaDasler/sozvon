package store

func (s *Store) SovonCloud(user int64) (bool, error) {
	var enabled bool
	err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sovon_preferences WHERE user_id=? AND cloud=1)", user).Scan(&enabled)
	return enabled, err
}

func (s *Store) SetSovonCloud(user int64, enabled bool) error {
	_, err := s.db.Exec("INSERT INTO sovon_preferences(user_id,cloud) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET cloud=excluded.cloud", user, enabled)
	return err
}

// ClaimSovonTour lets only the first signed-in device start the introduction.
func (s *Store) ClaimSovonTour(user int64) (bool, error) {
	result, err := s.db.Exec(`INSERT INTO sovon_preferences(user_id,tour_seen) VALUES (?,1)
		ON CONFLICT(user_id) DO UPDATE SET tour_seen=1 WHERE tour_seen=0`, user)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}
