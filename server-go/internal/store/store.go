package store

import (
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"sozvon/server/internal/backupaccess"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Store struct {
	db *sql.DB
}

// Open открывает ту же базу, что использует Node-сервер: тот же файл, WAL,
// busy_timeout и внешние ключи — база остаётся совместимой для отката.
func Open(dataDir string) (*Store, error) {
	directoryMode := backupaccess.DirectoryMode()
	fileMode := backupaccess.FileMode()
	if err := os.MkdirAll(dataDir, directoryMode); err != nil {
		return nil, fmt.Errorf("data dir: %w", err)
	}
	dataInfo, err := os.Lstat(dataDir)
	if err != nil {
		return nil, fmt.Errorf("data dir metadata: %w", err)
	}
	if !dataInfo.IsDir() || dataInfo.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("data dir must be a real directory, not a symlink or special file")
	}
	// The database contains accounts, messages, and authentication material.
	// Tighten existing directories too, not just newly-created ones.
	// #nosec G302 -- data is owner-only by default; the explicit VPS opt-in
	// adds read access for the dedicated backup group without granting writes.
	if err := os.Chmod(dataDir, directoryMode); err != nil {
		return nil, fmt.Errorf("secure data dir: %w", err)
	}
	file := filepath.Join(dataDir, "sozvon.db")
	// SQLite opens the database and its journal/WAL sidecars by path. Reject
	// pre-existing links and special files before handing those paths to the
	// driver; otherwise a stale link in a formerly permissive data directory
	// could make startup read or modify a file outside the database directory.
	for _, path := range []string{file, file + "-wal", file + "-shm", file + "-journal"} {
		if err := requireRegularOrMissing(path); err != nil {
			return nil, fmt.Errorf("unsafe sqlite path %q: %w", filepath.Base(path), err)
		}
	}
	dsn := "file:" + file +
		"?_pragma=busy_timeout(5000)" +
		"&_pragma=journal_mode(WAL)" +
		"&_pragma=foreign_keys(1)" +
		// FULL syncs the WAL after every commit so an acknowledged message/history
		// update survives an OS crash or power loss, not only an application crash.
		"&_pragma=synchronous(FULL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// Одно соединение на запись: у Node так же, и это убирает «database is locked»
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		return nil, errors.Join(fmt.Errorf("ping sqlite: %w", err), db.Close())
	}
	if err := os.Chmod(file, fileMode); err != nil {
		return nil, errors.Join(fmt.Errorf("secure sqlite file: %w", err), db.Close())
	}
	return &Store{db: db}, nil
}

func requireRegularOrMissing(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("must be a regular non-symlink file")
	}
	return nil
}

func (s *Store) Close() error { return s.db.Close() }

// Migrate идемпотентен: уже применённые версии пропускаются.
func (s *Store) Migrate() error {
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version TEXT PRIMARY KEY,
		applied_at INTEGER NOT NULL
	)`); err != nil {
		return fmt.Errorf("schema_migrations: %w", err)
	}
	entries, err := migrations.ReadDir("migrations")
	if err != nil {
		return fmt.Errorf("read migrations: %w", err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".sql") {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)

	for _, name := range names {
		var exists int
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM schema_migrations WHERE version = ?`, name).Scan(&exists); err != nil {
			return fmt.Errorf("check migration %s: %w", name, err)
		}
		if exists > 0 {
			continue
		}
		body, err := migrations.ReadFile("migrations/" + name)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", name, err)
		}
		tx, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("begin %s: %w", name, err)
		}
		if _, err := tx.Exec(string(body)); err != nil {
			return errors.Join(fmt.Errorf("apply %s: %w", name, err), tx.Rollback())
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, unixepoch())`, name); err != nil {
			return errors.Join(fmt.Errorf("record %s: %w", name, err), tx.Rollback())
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit %s: %w", name, err)
		}
	}
	// Legacy Node servers created messages without mention_all. 006 uses
	// CREATE TABLE IF NOT EXISTS, so its ledger entry alone cannot prove
	// the column exists. Check the actual schema, including upgraded stores.
	var hasMentionAll bool
	if err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='mention_all')`).Scan(&hasMentionAll); err != nil {
		return fmt.Errorf("inspect legacy DM schema: %w", err)
	}
	if !hasMentionAll {
		if _, err := s.db.Exec(`ALTER TABLE messages ADD COLUMN mention_all INTEGER NOT NULL DEFAULT 0`); err != nil {
			return fmt.Errorf("upgrade legacy DM schema: %w", err)
		}
	}
	// Fail startup before accepting messages if any other projection column
	// is missing. Preparing the query does not read user data.
	rows, err := s.db.Query(`SELECT ` + dmColumns + `, send_id FROM messages LIMIT 0`)
	if err != nil {
		return fmt.Errorf("validate DM schema: %w", err)
	}
	return rows.Close()
}

// Applied — для проверки идемпотентности в тестах и при старте.
func (s *Store) Applied() ([]string, error) {
	rows, err := s.db.Query(`SELECT version FROM schema_migrations ORDER BY version`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var versions []string
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			return nil, err
		}
		versions = append(versions, version)
	}
	return versions, rows.Err()
}
