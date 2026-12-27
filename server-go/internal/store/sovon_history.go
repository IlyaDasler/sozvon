package store

import (
	"database/sql"
	"errors"
)

var ErrHistoryChanged = errors.New("sovon history changed")

type SovonEntry struct {
	Seq int64  `json:"seq"`
	ID  string `json:"id"`
	IV  string `json:"iv"`
	CT  string `json:"ct"`
}
type SovonPage struct {
	Generation int64        `json:"generation"`
	Last       int64        `json:"last"`
	Sealed     string       `json:"sealed"`
	Entries    []SovonEntry `json:"entries"`
}

func sovonHead(tx *sql.Tx, user int64) (SovonPage, error) {
	p := SovonPage{Generation: 1, Entries: []SovonEntry{}}
	err := tx.QueryRow("SELECT generation,last_seq,sealed_key FROM sovon_history WHERE user_id=?", user).Scan(&p.Generation, &p.Last, &p.Sealed)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return p, err
}

func (s *Store) SovonPage(user, before, after int64) (SovonPage, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return SovonPage{}, err
	}
	defer tx.Rollback()
	p, err := sovonHead(tx, user)
	if err != nil {
		return p, err
	}
	end := p.Last
	if before > 0 {
		end = min(end, before-1)
	}
	if after > 0 && after <= end {
		end = min(end, after+40)
	}
	rows, err := tx.Query("SELECT seq,entry_id,iv,ciphertext FROM sovon_entries WHERE user_id=? AND seq BETWEEN ? AND ? ORDER BY seq", user, max(end-39, after+1), end)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	for rows.Next() {
		var e SovonEntry
		if err := rows.Scan(&e.Seq, &e.ID, &e.IV, &e.CT); err != nil {
			return p, err
		}
		p.Entries = append(p.Entries, e)
	}
	return p, rows.Err()
}

// An append never replaces another device's messages. Competing first writers
// must re-encrypt with the winning account envelope. A clear advances the fence.
func (s *Store) AppendSovon(user int64, public string, generation int64, sealed string, e SovonEntry) (int64, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var current string
	if err := tx.QueryRow("SELECT coalesce(public_key,'') FROM users WHERE id=?", user).Scan(&current); err != nil {
		return 0, err
	}
	if current == "" || current != public {
		return 0, ErrHistoryChanged
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO sovon_history(user_id) VALUES(?)", user); err != nil {
		return 0, err
	}
	p, err := sovonHead(tx, user)
	if err != nil {
		return 0, err
	}
	if p.Generation != generation || (p.Sealed != "" && p.Sealed != sealed) {
		return 0, ErrHistoryChanged
	}
	var seq int64
	err = tx.QueryRow("SELECT seq FROM sovon_entries WHERE user_id=? AND entry_id=?", user, e.ID).Scan(&seq)
	if err == nil {
		return seq, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	seq = p.Last + 1
	if _, err = tx.Exec("INSERT INTO sovon_entries(user_id,seq,entry_id,iv,ciphertext) VALUES(?,?,?,?,?)", user, seq, e.ID, e.IV, e.CT); err != nil {
		return 0, err
	}
	if _, err = tx.Exec("UPDATE sovon_history SET last_seq=?,sealed_key=? WHERE user_id=?", seq, sealed, user); err != nil {
		return 0, err
	}
	return seq, tx.Commit()
}

func (s *Store) ClearSovon(user, generation, last int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE sovon_history SET generation=generation+1,last_seq=0,sealed_key='' WHERE user_id=? AND generation=? AND last_seq=?", user, generation, last)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return ErrHistoryChanged
	}
	if _, err = tx.Exec("DELETE FROM sovon_entries WHERE user_id=?", user); err != nil {
		return err
	}
	return tx.Commit()
}
