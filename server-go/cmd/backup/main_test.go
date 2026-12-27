package main

import (
	"database/sql"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"sozvon/server/internal/store"

	_ "modernc.org/sqlite"
)

func TestBackupCopiesDatabaseAndFiles(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("backup", "hash", "Копия", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := st.CreateUser("backup-peer", "hash", "Собеседник", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(owner.ID, peer.ID, "личная история", "", "", "", nil); err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Backup history", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "History", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateRoomMessage(room.ID, owner.ID, "история комнаты", false, nil, nil); err != nil {
		t.Fatal(err)
	}
	st.Close()

	filesDir := filepath.Join(dataDir, "files")
	if err := os.MkdirAll(filesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filesDir, "abc123"), []byte("вложение"), 0o644); err != nil {
		t.Fatal(err)
	}
	avatarsDir := filepath.Join(dataDir, "avatars")
	if err := os.MkdirAll(avatarsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(avatarsDir, "avatar1.webp"), []byte("webp"), 0o644); err != nil {
		t.Fatal(err)
	}
	wallpapersDir := filepath.Join(dataDir, "wallpapers")
	if err := os.MkdirAll(wallpapersDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wallpapersDir, "wallpaper1.webp"), []byte("wallpaper"), 0o644); err != nil {
		t.Fatal(err)
	}

	backupDir := filepath.Join(t.TempDir(), "nested", "backup's")
	target, copied, err := runBackup(dataDir, backupDir, 14)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("файла копии нет: %v", err)
	}
	if copied != 3 {
		t.Fatalf("скопировано файлов: %d, ждали 3", copied)
	}
	if got, err := os.ReadFile(filepath.Join(backupDir, "wallpapers", "wallpaper1.webp")); err != nil || string(got) != "wallpaper" {
		t.Fatalf("резервная копия обоев: %q, ошибка %v", got, err)
	}
	if runtime.GOOS != "windows" {
		for path, want := range map[string]os.FileMode{
			backupDir:                              0o700,
			filepath.Join(backupDir, "files"):      0o700,
			filepath.Join(backupDir, "wallpapers"): 0o700,
			target:                                 0o600,
			filepath.Join(backupDir, "files", "abc123"): 0o600,
		} {
			info, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			if got := info.Mode().Perm(); got != want {
				t.Errorf("backup path %s mode = %04o, want %04o", path, got, want)
			}
		}
	}

	copyDB, err := sql.Open("sqlite", "file:"+target+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	var users, directMessages, roomMessages int64
	if err := copyDB.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users); err != nil {
		t.Fatal(err)
	}
	if err := copyDB.QueryRow(`SELECT COUNT(*) FROM messages`).Scan(&directMessages); err != nil {
		t.Fatal(err)
	}
	if err := copyDB.QueryRow(`SELECT COUNT(*) FROM room_messages`).Scan(&roomMessages); err != nil {
		t.Fatal(err)
	}
	copyDB.Close()
	if users != 2 || directMessages != 1 || roomMessages != 1 {
		t.Fatalf("данные истории в копии: users=%d, DM=%d, room messages=%d; want 2, 1, 1", users, directMessages, roomMessages)
	}

	// Повторный прогон не копирует те же файлы заново
	if _, again, err := runBackup(dataDir, backupDir, 14); err != nil || again != 0 {
		t.Fatalf("повторная копия: файлов %d, ошибка %v", again, err)
	}

	// Старые копии за пределами срока хранения удаляются
	oldBackup := filepath.Join(backupDir, "sozvon-2020-01-01-00.db")
	if err := os.WriteFile(oldBackup, []byte("старое"), 0o644); err != nil {
		t.Fatal(err)
	}
	oldTime := time.Now().Add(-30 * 24 * time.Hour)
	if err := os.Chtimes(oldBackup, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	// А этот файл на сервере ещё есть — его удалять нельзя
	kept := filepath.Join(backupDir, "files", "abc123")
	if err := os.Chtimes(kept, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	// Этот есть только в копии и старый — удаляем
	orphan := filepath.Join(backupDir, "files", "old-orphan")
	if err := os.WriteFile(orphan, []byte("старое"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(orphan, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	wallpaperOrphan := filepath.Join(backupDir, "wallpapers", "old-orphan.webp")
	if err := os.WriteFile(wallpaperOrphan, []byte("старые обои"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(wallpaperOrphan, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}

	if err := dropOld(dataDir, backupDir, 14); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(oldBackup); !os.IsNotExist(err) {
		t.Fatal("старая копия базы не удалилась")
	}
	if _, err := os.Stat(kept); err != nil {
		t.Fatal("удалили файл, который ещё есть на сервере")
	}
	if _, err := os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatal("старый файл-сирота не удалился")
	}
	if _, err := os.Stat(wallpaperOrphan); !os.IsNotExist(err) {
		t.Fatal("старые обои-сироты не удалились")
	}
}

func TestCopyDatabaseUsesReadOnlySourceWhileWALStoreRemainsOpen(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateUser("live-backup", "hash", "Живая копия", "#0090ff"); err != nil {
		t.Fatal(err)
	}

	backupDir := t.TempDir()
	target, _, err := runBackup(dataDir, backupDir, 14)
	if err != nil {
		t.Fatal(err)
	}
	copyDB, err := sql.Open("sqlite", "file:"+target+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer copyDB.Close()
	var users int64
	if err := copyDB.QueryRow(`SELECT COUNT(*) FROM users WHERE username = ?`, "live-backup").Scan(&users); err != nil {
		t.Fatal(err)
	}
	if users != 1 {
		t.Fatalf("WAL snapshot has %d matching rows, want 1", users)
	}
	if _, err := st.CreateUser("after-backup", "hash", "После копии", "#0090ff"); err != nil {
		t.Fatalf("store could not resume writes after backup: %v", err)
	}
}

func TestBackupDoesNotPublishIncompleteHistory(t *testing.T) {
	data, dest := t.TempDir(), t.TempDir()
	st, err := store.Open(data)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("snapshot", "hash", "A", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := st.CreateUser("snapshot-peer", "hash", "B", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	first, _, err := runBackup(data, dest, 14)
	if err != nil {
		t.Fatal(err)
	}
	const id = "abcdef0123456789abcdef0123456789"
	const attachments = `[{"id":"` + id + `","size":4}]`
	if _, err := st.CreateUpload(id, user.ID, "file", "application/octet-stream", 4, "file"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(user.ID, peer.ID, "", attachments, "", "", nil); err != nil {
		t.Fatal(err)
	}
	checkFailure := func(reason string) {
		t.Helper()
		if target, _, err := runBackup(data, dest, 14); err == nil || target != "" {
			t.Errorf("%s: incomplete backup %q, err=%v", reason, target, err)
		}
		entries, err := os.ReadDir(dest)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if !entry.IsDir() && entry.Name() != filepath.Base(first) && entry.Name() != "avatars" {
				t.Fatalf("%s left artifact %s", reason, entry.Name())
			}
		}
		if _, err := os.Stat(first); err != nil {
			t.Fatal(err)
		}
	}
	checkFailure("missing file")
	if err := os.MkdirAll(filepath.Join(data, "files"), 0o700); err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(data, "files", id)
	if err := os.WriteFile(source, []byte("cut"), 0o600); err != nil {
		t.Fatal(err)
	}
	checkFailure("short upload")
	if err := os.WriteFile(source, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dest, "avatars"), []byte("busy"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(data, "avatars"), 0o700); err != nil {
		t.Fatal(err)
	}
	checkFailure("media destination unavailable")
	if err := os.Remove(filepath.Join(dest, "avatars")); err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(user.ID, "Backup", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, user.ID, "Room", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	root, err := st.CreateRoomMessage(room.ID, user.ID, "root", false, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	const replyID = "0123456789abcdef0123456789abcdef"
	if _, err := st.CreateUpload(replyID, user.ID, "reply", "image/png", 4, "image"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateRoomMessageWithData(room.ID, user.ID, "reply", false, &root.ID, nil,
		`[{"id":"`+replyID+`"}]`, "", ""); err != nil {
		t.Fatal(err)
	}
	checkFailure("missing thread attachment")
	if err := os.WriteFile(filepath.Join(data, "files", replyID), []byte("file"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Banned accounts can leave room posts in place after their uploads are purged.
	if _, err := st.CreateRoomMessageWithData(room.ID, user.ID, "retained", false, nil, nil,
		`[{"id":"purged"}]`, "", ""); err != nil {
		t.Fatal(err)
	}
	if _, _, err := runBackup(data, dest, 14); err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(dest, "files", id)
	expired := time.Now().Add(-30 * 24 * time.Hour)
	if err := os.Chtimes(first, expired, expired); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, []byte("oops"), 0o600); err != nil {
		t.Fatal(err)
	}
	if target, _, err := runBackup(data, dest, 14); err == nil || target != "" {
		t.Fatal("published conflicting same-sized files")
	}
	if _, err := os.Stat(first); err != nil {
		t.Fatalf("rotated backups after a conflict: %v", err)
	}
	if got, err := os.ReadFile(backup); err != nil || string(got) != "data" {
		t.Fatalf("previous complete backup overwritten: %q, %v", got, err)
	}
	if err := os.WriteFile(source, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := runBackup(data, dest, 14); err == nil {
		t.Fatal("live file truncation ignored")
	}
	if got, err := os.ReadFile(backup); err != nil || string(got) != "data" {
		t.Fatalf("previous complete backup overwritten: %q, %v", got, err)
	}
}

func TestBackupRejectsSameSizeDamage(t *testing.T) {
	data, dest := t.TempDir(), t.TempDir()
	for _, root := range []string{data, dest} {
		if err := os.Mkdir(filepath.Join(root, "files"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	backup := filepath.Join(dest, "files", "encrypted")
	if err := os.WriteFile(filepath.Join(data, "files", "encrypted"), []byte("good"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(backup, []byte("bad!"), 0o600); err != nil {
		t.Fatal(err)
	}
	if n, err := copyNewFiles(data, dest, "files"); err == nil || n != 0 {
		t.Fatalf("expected a conflict: %d, %v", n, err)
	}
	if got, err := os.ReadFile(backup); err != nil || string(got) != "bad!" {
		t.Fatalf("%q, %v", got, err)
	}
}

func TestBackupRejectsUnsafeSettings(t *testing.T) {
	data, dest := t.TempDir(), t.TempDir()
	st, err := store.Open(data)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := runBackup(data, data, 14); err == nil {
		t.Fatal("backup placed in live directory")
	}
	if _, _, err := runBackup(data, dest, 110000); err == nil {
		t.Fatal("overflowing retention time accepted")
	}
}

func TestCopyDatabaseRejectsSymlinkedSQLiteFilesAndSidecars(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("создание симлинков зависит от прав Windows")
	}
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		t.Run(suffix, func(t *testing.T) {
			dataDir := t.TempDir()
			backupDir := t.TempDir()
			target := filepath.Join(t.TempDir(), "outside")
			if err := os.WriteFile(target, []byte("outside data"), 0o600); err != nil {
				t.Fatal(err)
			}
			link := filepath.Join(dataDir, "sozvon.db"+suffix)
			if err := os.Symlink(target, link); err != nil {
				t.Fatal(err)
			}
			if _, _, err := runBackup(dataDir, backupDir, 14); err == nil || !strings.Contains(err.Error(), "unsafe sqlite source path") {
				t.Fatalf("copyDatabase error = %v, want unsafe-path rejection", err)
			}
			if got, err := os.ReadFile(target); err != nil || string(got) != "outside data" {
				t.Fatalf("symlink target changed or unreadable: %q, %v", got, err)
			}
			entries, err := os.ReadDir(backupDir)
			if err != nil {
				t.Fatal(err)
			}
			if len(entries) != 0 {
				t.Fatalf("backup artifacts created before source validation: %+v", entries)
			}
		})
	}
}

func TestCopyNewFilesRepairsTruncatedExistingBackup(t *testing.T) {
	dataDir := t.TempDir()
	backupDir := t.TempDir()
	sourceDir := filepath.Join(dataDir, "files")
	backupFiles := filepath.Join(backupDir, "files")
	if err := os.MkdirAll(sourceDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(backupFiles, 0o700); err != nil {
		t.Fatal(err)
	}
	const name = "abcdef0123456789abcdef0123456789"
	want := []byte("complete attachment payload")
	if err := os.WriteFile(filepath.Join(sourceDir, name), want, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(backupFiles, name), []byte("truncated"), 0o600); err != nil {
		t.Fatal(err)
	}

	copied, err := copyNewFiles(dataDir, backupDir, "files")
	if err != nil {
		t.Fatal(err)
	}
	if copied != 1 {
		t.Fatalf("repaired file count = %d, want 1", copied)
	}
	got, err := os.ReadFile(filepath.Join(backupFiles, name))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("repaired backup = %q, want %q", got, want)
	}
	entries, err := os.ReadDir(backupFiles)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != name {
		t.Fatalf("temporary or partial copies remain: %+v", entries)
	}
}

func TestCopyNewFilesRefreshesRetentionWhileSourceExists(t *testing.T) {
	dataDir := t.TempDir()
	backupDir := t.TempDir()
	sourceDir := filepath.Join(dataDir, "files")
	backupFiles := filepath.Join(backupDir, "files")
	if err := os.MkdirAll(sourceDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(backupFiles, 0o700); err != nil {
		t.Fatal(err)
	}
	const name = "abcdef0123456789abcdef0123456789"
	content := []byte("retained attachment")
	source := filepath.Join(sourceDir, name)
	backup := filepath.Join(backupFiles, name)
	if err := os.WriteFile(source, content, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(backup, content, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-30 * 24 * time.Hour)
	if err := os.Chtimes(backup, old, old); err != nil {
		t.Fatal(err)
	}

	if copied, err := copyNewFiles(dataDir, backupDir, "files"); err != nil || copied != 0 {
		t.Fatalf("refresh live asset: copied=%d err=%v", copied, err)
	}
	info, err := os.Stat(backup)
	if err != nil {
		t.Fatal(err)
	}
	if info.ModTime().Before(time.Now().Add(-time.Minute)) {
		t.Fatalf("backup retention timestamp was not refreshed: %s", info.ModTime())
	}
	if err := os.Remove(source); err != nil {
		t.Fatal(err)
	}
	if err := dropOld(dataDir, backupDir, 14); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(backup); err != nil {
		t.Fatalf("recently retired media must remain restorable: %v", err)
	}

	old = time.Now().Add(-15 * 24 * time.Hour)
	if err := os.Chtimes(backup, old, old); err != nil {
		t.Fatal(err)
	}
	if err := dropOld(dataDir, backupDir, 14); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(backup); !os.IsNotExist(err) {
		t.Fatalf("expired orphaned media should be pruned after retention: %v", err)
	}
}

func TestCopyNewFilesDoesNotFollowSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("создание симлинков зависит от прав Windows")
	}
	dataDir := t.TempDir()
	backupDir := t.TempDir()
	sourceDir := filepath.Join(dataDir, "files")
	backupFiles := filepath.Join(backupDir, "files")
	if err := os.MkdirAll(sourceDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(backupFiles, 0o700); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(outside, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(sourceDir, "linked-upload")); err != nil {
		t.Fatal(err)
	}
	copied, err := copyNewFiles(dataDir, backupDir, "files")
	if err != nil || copied != 0 {
		t.Fatalf("симлинк источника: скопировано %d, ошибка %v", copied, err)
	}
	if _, err := os.Stat(filepath.Join(backupFiles, "linked-upload")); !os.IsNotExist(err) {
		t.Fatal("симлинк из каталога данных не должен копироваться")
	}
	if err := os.RemoveAll(backupFiles); err != nil {
		t.Fatal(err)
	}
	outsideDir := t.TempDir()
	if err := os.Symlink(outsideDir, backupFiles); err != nil {
		t.Fatal(err)
	}
	if _, err := copyNewFiles(dataDir, backupDir, "files"); err == nil {
		t.Fatal("ожидался отказ от симлинка в каталоге назначения")
	}
}

func TestOpenRegularSourceAcceptsOnlySingleBasename(t *testing.T) {
	dir := t.TempDir()
	want := []byte("backup media")
	if err := os.WriteFile(filepath.Join(dir, "upload.bin"), want, 0o600); err != nil {
		t.Fatal(err)
	}
	file, err := openRegularSource(dir, "upload.bin")
	if err != nil {
		t.Fatal(err)
	}
	got, readErr := io.ReadAll(file)
	closeErr := file.Close()
	if readErr != nil || closeErr != nil || string(got) != string(want) {
		t.Fatalf("read source = %q, read error %v, close error %v", got, readErr, closeErr)
	}
	for _, name := range []string{"", ".", "..", "../outside", `nested\\file`, "/absolute"} {
		if file, err := openRegularSource(dir, name); err == nil {
			_ = file.Close()
			t.Errorf("openRegularSource accepted unsafe name %q", name)
		}
	}
}

func TestDropOldReportsInvalidBackupMediaDirectory(t *testing.T) {
	dataDir := t.TempDir()
	backupDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(backupDir, "files"), []byte("not a directory"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := dropOld(dataDir, backupDir, 14); err == nil {
		t.Fatal("dropOld silently accepted an unreadable backup media directory")
	}
}

func TestCleanupFailedArtifactRemovesFileAndPreservesCause(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := root.WriteFile("partial.db", []byte("incomplete database"), 0o600); err != nil {
		t.Fatal(err)
	}
	cause := os.ErrInvalid
	if got := cleanupFailedArtifact(root, "partial.db", "частичную копию", cause); !errors.Is(got, cause) {
		t.Fatalf("cleanup error %v does not preserve the original failure", got)
	}
	if _, err := root.Stat("partial.db"); !os.IsNotExist(err) {
		t.Fatalf("unverified backup still exists: %v", err)
	}
}
