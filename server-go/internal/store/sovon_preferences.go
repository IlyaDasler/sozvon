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
