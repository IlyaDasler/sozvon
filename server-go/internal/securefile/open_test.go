package securefile

import (
	"io"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestOpenRegular(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "secret")
	if err := os.WriteFile(path, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	file, info, err := OpenRegular(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if !info.Mode().IsRegular() {
		t.Fatalf("mode %v is not regular", info.Mode())
	}
	body, err := io.ReadAll(file)
	if err != nil || string(body) != "secret" {
		t.Fatalf("opened file content = %q, err = %v", body, err)
	}
}

func TestOpenRegularRejectsSymlink(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(outside, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "secret")); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlink creation unavailable: %v", err)
		}
		t.Fatal(err)
	}
	if file, _, err := OpenRegular(filepath.Join(dir, "secret")); err == nil {
		_ = file.Close()
		t.Fatal("opened configured symlink")
	}
}

func TestOpenDirectoryRejectsSymlink(t *testing.T) {
	parent := t.TempDir()
	outside := t.TempDir()
	link := filepath.Join(parent, "media")
	if err := os.Symlink(outside, link); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlink creation unavailable: %v", err)
		}
		t.Fatal(err)
	}
	if root, err := OpenDirectory(link); err == nil {
		_ = root.Close()
		t.Fatal("opened configured directory symlink")
	}
}

func TestOpenDirectoryPinsRegularDirectory(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "media")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	root, err := OpenDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if info, err := root.Stat("."); err != nil || !info.IsDir() {
		t.Fatalf("root stat = %v, err = %v", info, err)
	}
}
