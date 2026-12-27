// Резервная копия «Созвона»: база целиком (на ходу, сервер останавливать не нужно),
// аватарки, баннеры и вложения. Повторяет src/backup.js из Node-сервера:
// BACKUP_DIR — куда класть, BACKUP_KEEP_DAYS — сколько дней хранить.
package main

import (
	"bytes"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"sozvon/server/internal/securefile"

	_ "modernc.org/sqlite"
)

// Таблицы, наличие которых подтверждает, что копия содержит схему приложения.
var checkedTables = []string{"users", "messages", "room_messages", "uploads", "key_backups", "conv_keys"}

// Go stores new banners in avatars. Legacy profiles still use banners/<id>.<ext>.
var mediaFolders = []string{"files", "avatars", "banners", "wallpapers"}

func main() {
	dataDir := os.Getenv("DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	backupDir := os.Getenv("BACKUP_DIR")
	if backupDir == "" {
		backupDir = filepath.Join(filepath.Dir(dataDir), "sozvon-backups")
	}
	keepDays := 14
	if value := os.Getenv("BACKUP_KEEP_DAYS"); value != "" {
		if parsed, err := strconv.Atoi(value); err == nil && parsed > 0 {
			keepDays = parsed
		}
	}
	if keepDays < 1 {
		keepDays = 14
	}

	target, copied, err := runBackup(dataDir, backupDir, keepDays)
	if err != nil {
		fmt.Fprintln(os.Stderr, "ОШИБКА:", err)
		os.Exit(1)
	}
	fmt.Printf("Резервная копия готова: %s (новых файлов: %d, хранение: %d дней)\n", target, copied, keepDays)
}

// runBackup делает копию и возвращает путь к файлу базы и число новых файлов.
func runBackup(dataDir, backupDir string, keepDays int) (string, int, error) {
	if keepDays < 1 || keepDays > int((1<<63-1)/(24*time.Hour)) {
		return "", 0, errors.New("недопустимый срок хранения резервных копий")
	}
	dataRoot, err := securefile.OpenDirectory(dataDir)
	if err != nil {
		return "", 0, fmt.Errorf("каталог данных: %w", err)
	}
	sourceInfo, err := dataRoot.Stat(".")
	if err := errors.Join(err, dataRoot.Close()); err != nil {
		return "", 0, fmt.Errorf("проверить каталог данных: %w", err)
	}
	backupRoot, err := openOrCreateDirectoryPath(backupDir, 0o700)
	if err != nil {
		return "", 0, fmt.Errorf("каталог копий: %w", err)
	}
	defer backupRoot.Close()
	targetInfo, err := backupRoot.Stat(".")
	if err != nil {
		return "", 0, fmt.Errorf("проверить каталог копий: %w", err)
	}
	if os.SameFile(sourceInfo, targetInfo) {
		return "", 0, errors.New("каталог копий совпадает с каталогом данных")
	}
	if err := backupRoot.Chmod(".", 0o700); err != nil {
		return "", 0, fmt.Errorf("защитить каталог копий: %w", err)
	}
	stamp := time.Now().Format("2006-01-02-15-04-05.000000000")
	targetName := "sozvon-" + stamp + ".db"
	target := filepath.Join(backupRoot.Name(), targetName)
	if _, err := backupRoot.Lstat(targetName); err == nil {
		return "", 0, fmt.Errorf("файл резервной копии уже существует: %s", target)
	} else if !os.IsNotExist(err) {
		return "", 0, fmt.Errorf("проверить путь резервной копии: %w", err)
	}
	partial, err := stageDatabase(dataDir, backupRoot)
	if err != nil {
		return "", 0, err
	}
	// Offsite sync only sees a completed snapshot after every media directory
	// has succeeded. Never rotate the last good backup after a partial run.
	copied := 0
	for _, folder := range mediaFolders {
		n, err := copyNewFiles(dataDir, backupDir, folder)
		copied += n
		if err != nil {
			return "", copied, cleanupFailedArtifact(backupRoot, partial, "неполную копию", err)
		}
	}
	db, err := sql.Open("sqlite", "file:"+filepath.Join(backupRoot.Name(), partial)+"?mode=ro")
	if err == nil {
		err = errors.Join(checkHistoryFiles(db, backupRoot), db.Close())
	}
	if err != nil {
		return "", copied, cleanupFailedArtifact(backupRoot, partial, "неполную копию", err)
	}
	if err := backupRoot.Rename(partial, targetName); err != nil {
		return "", copied, cleanupFailedArtifact(backupRoot, partial, "временную копию", fmt.Errorf("опубликовать копию: %w", err))
	}
	if err := dropOld(dataDir, backupDir, keepDays); err != nil {
		return target, copied, err
	}
	return target, copied, nil
}

// stageDatabase keeps the verified snapshot private until its attachments are ready.
func stageDatabase(dataDir string, backupRoot *os.Root) (string, error) {
	sourcePath := filepath.Join(dataDir, "sozvon.db")
	dataRoot, err := securefile.OpenDirectory(dataDir)
	if err != nil {
		return "", fmt.Errorf("unsafe sqlite source root: %w", err)
	}
	defer dataRoot.Close()
	if err := ensureSQLitePaths(dataRoot); err != nil {
		return "", fmt.Errorf("unsafe sqlite source path: %w", err)
	}
	partialName := ""
	for i := 0; i < 10; i++ {
		candidate, err := randomBackupTempName()
		if err != nil {
			return "", fmt.Errorf("создать временное имя копии базы: %w", err)
		}
		file, err := backupRoot.OpenFile(candidate, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", fmt.Errorf("создать временный путь копии базы: %w", err)
		}
		if err := file.Close(); err != nil {
			return "", errors.Join(fmt.Errorf("закрыть временный файл копии базы: %w", err), cleanupFailedArtifact(backupRoot, candidate, "временный файл базы", nil))
		}
		if err := backupRoot.Remove(candidate); err != nil {
			return "", fmt.Errorf("подготовить временный путь копии базы: %w", err)
		}
		partialName = candidate
		break
	}
	if partialName == "" {
		return "", errors.New("unable to allocate database backup path")
	}
	partial := filepath.Join(backupRoot.Name(), partialName)

	// The backup process only needs a read snapshot of the live database; keep
	// its SQLite connection read-only while VACUUM INTO writes the separate copy.
	source, err := sql.Open("sqlite", "file:"+sourcePath+"?mode=ro&_pragma=busy_timeout(5000)")
	if err != nil {
		return "", errors.Join(fmt.Errorf("открыть базу: %w", err), cleanupFailedArtifact(backupRoot, partialName, "временный файл базы", nil))
	}
	if _, err := source.Exec(`VACUUM INTO ?`, partial); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", errors.Join(fmt.Errorf("VACUUM INTO: %w", err), source.Close()))
	}
	if err := source.Close(); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", fmt.Errorf("закрыть исходную базу: %w", err))
	}
	partialFile, err := backupRoot.Open(partialName)
	if err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", fmt.Errorf("открыть копию для защиты: %w", err))
	}
	if err := partialFile.Chmod(0o600); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", errors.Join(fmt.Errorf("защитить файл копии: %w", err), partialFile.Close()))
	}
	if err := partialFile.Close(); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", fmt.Errorf("закрыть защищённую копию: %w", err))
	}

	copyDB, err := sql.Open("sqlite", "file:"+partial+"?mode=ro")
	if err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", fmt.Errorf("открыть копию: %w", err))
	}
	var check string
	if err := copyDB.QueryRow(`PRAGMA integrity_check`).Scan(&check); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", errors.Join(fmt.Errorf("проверка копии: %w", err), copyDB.Close()))
	}
	if check != "ok" {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", errors.Join(fmt.Errorf("копия базы повреждена: %s", check), copyDB.Close()))
	}
	// Validate the copied schema, but do not compare it with a row count taken
	// before VACUUM INTO: deletions between those snapshots would reject a valid backup.
	if _, err := countRows(copyDB); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", errors.Join(fmt.Errorf("строки копии: %w", err), copyDB.Close()))
	}
	if err := checkHistoryFiles(copyDB, dataRoot); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "неполную копию", errors.Join(err, copyDB.Close()))
	}
	if err := copyDB.Close(); err != nil {
		return "", cleanupFailedArtifact(backupRoot, partialName, "непроверенную копию базы", fmt.Errorf("закрыть проверенную копию: %w", err))
	}
	return partialName, nil
}

// Only require live attachments in the snapshot. Unsent uploads can disappear
// during GC. A moderated user's retained posts may refer to purged uploads.
func checkHistoryFiles(db *sql.DB, root *os.Root) error {
	rows, err := db.Query(`
		WITH refs AS (
			SELECT json_extract(f.value, '$.id') AS id FROM messages m, json_each(NULLIF(m.attachments, '')) f
			UNION
			SELECT json_extract(f.value, '$.id') FROM room_messages m, json_each(NULLIF(m.attachments, '')) f
		)
		SELECT refs.id, uploads.size FROM refs JOIN uploads ON uploads.id = refs.id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var files *os.Root
	for rows.Next() {
		var id string
		var size int64
		if err := rows.Scan(&id, &size); err != nil {
			return fmt.Errorf("описание вложения: %w", err)
		}
		if !isBasename(id) || size <= 0 {
			return errors.New("некорректное описание вложения")
		}
		if files == nil {
			files, err = openChildDirectory(root, "files")
			if err != nil {
				return fmt.Errorf("папка вложений: %w", err)
			}
			defer files.Close()
		}
		info, err := files.Lstat(id)
		if err != nil {
			return fmt.Errorf("вложение %q: %w", id, err)
		}
		if !info.Mode().IsRegular() || info.Size() != size {
			return fmt.Errorf("вложение %q не соответствует снимку базы", id)
		}
	}
	return rows.Err()
}

func ensureSQLitePaths(root *os.Root) error {
	for _, name := range []string{"sozvon.db", "sozvon.db-wal", "sozvon.db-shm", "sozvon.db-journal"} {
		info, err := root.Lstat(name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%s must be a regular non-symlink file", name)
		}
	}
	return nil
}

func cleanupFailedArtifact(root *os.Root, name, description string, cause error) error {
	if removeErr := root.Remove(name); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
		return errors.Join(cause, fmt.Errorf("удалить %s: %w", description, removeErr))
	}
	return cause
}

// countRows — число записей в контрольных таблицах.
func countRows(db *sql.DB) (map[string]int64, error) {
	counts := make(map[string]int64, len(checkedTables))
	for _, table := range checkedTables {
		var count int64
		if err := db.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&count); err != nil {
			return nil, fmt.Errorf("%s: %w", table, err)
		}
		counts[table] = count
	}
	return counts, nil
}

// copyNewFiles — файлы не меняются (имя — случайный id), поэтому копируем только новые.
func copyNewFiles(dataDir, backupDir, folder string) (int, error) {
	if !slices.Contains(mediaFolders, folder) {
		return 0, errors.New("invalid backup media directory")
	}
	dataRoot, err := securefile.OpenDirectory(dataDir)
	if err != nil {
		return 0, err
	}
	defer dataRoot.Close()
	sourceRoot, err := openChildDirectory(dataRoot, folder)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	defer sourceRoot.Close()
	backupRoot, err := securefile.OpenDirectory(backupDir)
	if err != nil {
		return 0, err
	}
	defer backupRoot.Close()
	destinationRoot, err := openOrCreateChildDirectory(backupRoot, folder, 0o700)
	if err != nil {
		return 0, err
	}
	defer destinationRoot.Close()
	if err := destinationRoot.Chmod(".", 0o700); err != nil {
		return 0, err
	}
	entries, err := readRootDirectory(sourceRoot)
	if err != nil {
		return 0, err
	}
	copied := 0
	var sourceBuf, targetBuf []byte
	for _, entry := range entries {
		name := entry.Name()
		if !isBasename(name) || !entry.Type().IsRegular() {
			continue
		}
		sourceInfo, statErr := sourceRoot.Lstat(name)
		if statErr != nil {
			return copied, fmt.Errorf("проверить исходный файл %q: %w", name, statErr)
		}
		if !sourceInfo.Mode().IsRegular() || sourceInfo.Mode()&os.ModeSymlink != 0 {
			continue
		}
		if targetInfo, err := destinationRoot.Lstat(name); err == nil {
			if !targetInfo.Mode().IsRegular() {
				return copied, fmt.Errorf("копия %q не является обычным файлом", name)
			}
			// IDs identify immutable content. A truncated source must never
			// replace a larger retained copy, including profile images that
			// lack an expected size in the database.
			if targetInfo.Size() > sourceInfo.Size() {
				return copied, fmt.Errorf("исходный файл %s/%q короче сохранённой копии", folder, name)
			}
			if targetInfo.Size() == sourceInfo.Size() {
				if sourceBuf == nil {
					sourceBuf, targetBuf = make([]byte, 64*1024), make([]byte, 64*1024)
				}
				equal, err := sameContents(sourceRoot, destinationRoot, name, sourceBuf, targetBuf)
				if err != nil {
					return copied, fmt.Errorf("сравнить вложение %q: %w", name, err)
				}
				// Neither copy has a trusted checksum. Replacing the backup
				// would destroy the last good bytes if the live disk failed.
				if !equal {
					return copied, fmt.Errorf("содержимое %s/%q отличается при одинаковом размере, проверьте обе версии файла", folder, name)
				}
				now := time.Now()
				if err := destinationRoot.Chtimes(name, now, now); err != nil {
					return copied, fmt.Errorf("обновить срок хранения копии %q: %w", name, err)
				}
				continue
			}
		} else if !os.IsNotExist(err) {
			return copied, fmt.Errorf("проверить копию %q: %w", name, err)
		}
		if err := copyFile(sourceRoot, destinationRoot, name); err != nil {
			return copied, err
		}
		copied++
	}
	return copied, nil
}

func sameContents(src, dst *os.Root, name string, a, b []byte) (bool, error) {
	left, err := openRegularSource(src.Name(), name)
	if err != nil {
		return false, err
	}
	defer left.Close()
	right, err := openRegularSource(dst.Name(), name)
	if err != nil {
		return false, err
	}
	defer right.Close()
	for {
		n, errA := io.ReadFull(left, a)
		m, errB := io.ReadFull(right, b)
		for _, err := range []error{errA, errB} {
			if err != nil && err != io.ErrUnexpectedEOF && err != io.EOF {
				return false, err
			}
		}
		if !bytes.Equal(a[:n], b[:m]) {
			return false, nil
		}
		if errA != nil {
			return true, nil
		}
	}
}

func copyFile(sourceRoot, destinationRoot *os.Root, name string) error {
	if !isBasename(name) {
		return errors.New("invalid backup media filename")
	}
	before, err := sourceRoot.Lstat(name)
	if err != nil || !before.Mode().IsRegular() || before.Mode()&os.ModeSymlink != 0 {
		return errors.Join(errors.New("backup source is not a regular non-symlink file"), err)
	}
	source, err := openRegularSource(sourceRoot.Name(), name)
	if err != nil {
		return fmt.Errorf("open regular backup source %q: %w", name, err)
	}
	info, err := source.Stat()
	after, pathErr := sourceRoot.Lstat(name)
	if err != nil || pathErr != nil || !info.Mode().IsRegular() || !os.SameFile(before, info) || !os.SameFile(info, after) {
		return errors.Join(errors.New("backup source is not a regular file"), err, pathErr, source.Close())
	}
	var target *os.File
	tempName := ""
	for i := 0; i < 10; i++ {
		candidate, err := randomBackupTempName()
		if err != nil {
			return errors.Join(err, source.Close())
		}
		target, err = destinationRoot.OpenFile(candidate, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return errors.Join(err, source.Close())
		}
		tempName = candidate
		break
	}
	if target == nil {
		return errors.Join(errors.New("unable to allocate backup temporary file"), source.Close())
	}
	n, copyErr := io.Copy(target, source)
	if copyErr == nil && n != info.Size() {
		copyErr = fmt.Errorf("размер файла %q изменился во время копирования", name)
	}
	if copyErr == nil {
		copyErr = target.Sync()
	}
	cause := errors.Join(copyErr, target.Close(), source.Close())
	if cause != nil {
		return errors.Join(cause, destinationRoot.Remove(tempName))
	}
	if err := destinationRoot.Rename(tempName, name); err != nil {
		return errors.Join(fmt.Errorf("опубликовать копию файла: %w", err), destinationRoot.Remove(tempName))
	}
	return nil
}

// dropOld — старые копии базы и файлы, которых больше нет на сервере и которые вышли из срока.
func dropOld(dataDir, backupDir string, keepDays int) error {
	limit := time.Now().Add(-time.Duration(keepDays) * 24 * time.Hour)
	dataRoot, err := securefile.OpenDirectory(dataDir)
	if err != nil {
		return err
	}
	defer dataRoot.Close()
	backupRoot, err := securefile.OpenDirectory(backupDir)
	if err != nil {
		return err
	}
	defer backupRoot.Close()
	entries, err := readRootDirectory(backupRoot)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !isBasename(name) {
			continue
		}
		info, err := backupRoot.Lstat(name)
		if err != nil {
			return fmt.Errorf("проверить файл резервной копии %q: %w", name, err)
		}
		if strings.HasPrefix(name, "sozvon-") && strings.HasSuffix(name, ".db") && info.ModTime().Before(limit) {
			if err := backupRoot.Remove(name); err != nil {
				return err
			}
		}
	}
	for _, folder := range mediaFolders {
		backupFolder, err := openChildDirectory(backupRoot, folder)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return fmt.Errorf("каталог резервных копий %q: %w", folder, err)
		}
		defer backupFolder.Close()
		copies, err := readRootDirectory(backupFolder)
		if err != nil {
			return fmt.Errorf("прочитать каталог резервных копий %q: %w", folder, err)
		}
		sourceFolder, sourceErr := openChildDirectory(dataRoot, folder)
		if sourceErr != nil && !errors.Is(sourceErr, os.ErrNotExist) {
			return fmt.Errorf("каталог исходных файлов %q: %w", folder, sourceErr)
		}
		if sourceFolder != nil {
			defer sourceFolder.Close()
		}
		for _, entry := range copies {
			if entry.IsDir() {
				continue
			}
			name := entry.Name()
			if !isBasename(name) {
				continue
			}
			info, err := backupFolder.Lstat(name)
			if err != nil {
				return fmt.Errorf("проверить файл резервной копии %q: %w", entry.Name(), err)
			}
			if !info.ModTime().Before(limit) {
				continue
			}
			// Файл ещё есть в резервной копии, но на сервере его уже нет — можно удалять
			var sourceStatErr error
			if sourceFolder != nil {
				_, sourceStatErr = sourceFolder.Stat(name)
			}
			if errors.Is(sourceStatErr, os.ErrNotExist) || sourceFolder == nil {
				if err := backupFolder.Remove(name); err != nil {
					return fmt.Errorf("удалить осиротевший файл резервной копии %q: %w", entry.Name(), err)
				}
			} else if sourceStatErr != nil {
				return fmt.Errorf("проверить исходный файл %q: %w", entry.Name(), sourceStatErr)
			}
		}
		if err := backupFolder.Close(); err != nil {
			return err
		}
	}
	return nil
}
