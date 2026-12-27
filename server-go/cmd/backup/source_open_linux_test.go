//go:build linux

package main

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestOpenRegularSourceRejectsSymlinkAndFIFO(t *testing.T) {
	directory := t.TempDir()
	target := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(target, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(directory, "linked")); err != nil {
		t.Fatal(err)
	}
	if file, err := openRegularSource(directory, "linked"); err == nil {
		file.Close()
		t.Fatal("source symlink was accepted")
	}
	if err := unix.Mkfifo(filepath.Join(directory, "pipe"), 0o600); err != nil {
		t.Fatal(err)
	}
	if file, err := openRegularSource(directory, "pipe"); err == nil {
		file.Close()
		t.Fatal("FIFO source was accepted")
	}
	if got, err := os.ReadFile(target); err != nil || string(got) != "outside" {
		t.Fatalf("symlink target changed or became unreadable: %q, %v", got, err)
	}
}

func TestOpenRegularSourceRejectsSymlinkedDirectory(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(t.TempDir(), "outside")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(target, "file"), []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, "linked-dir")); err != nil {
		t.Fatal(err)
	}
	if file, err := openRegularSource(filepath.Join(root, "linked-dir"), "file"); err == nil {
		file.Close()
		t.Fatal("source directory symlink was accepted")
	}
}
