package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func openChildDirectory(parent *os.Root, name string) (*os.Root, error) {
	if !isBasename(name) {
		return nil, errors.New("invalid directory name")
	}
	before, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.IsDir() || before.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("expected a regular directory: %s", name)
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, statErr := child.Stat(".")
	after, pathErr := parent.Lstat(name)
	if statErr != nil || pathErr != nil || !after.IsDir() || after.Mode()&os.ModeSymlink != 0 ||
		!os.SameFile(before, opened) || !os.SameFile(opened, after) {
		return nil, errors.Join(errors.New("directory changed while opening"), statErr, pathErr, child.Close())
	}
	return child, nil
}

func openOrCreateChildDirectory(parent *os.Root, name string, perm os.FileMode) (*os.Root, error) {
	if !isBasename(name) {
		return nil, errors.New("invalid directory name")
	}
	if err := parent.Mkdir(name, perm); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	return openChildDirectory(parent, name)
}

func openOrCreateDirectoryPath(path string, perm os.FileMode) (*os.Root, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	volume := filepath.VolumeName(absolute)
	rootPath := string(filepath.Separator)
	if volume != "" {
		rootPath = volume + string(filepath.Separator)
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return nil, err
	}
	relative := strings.TrimPrefix(absolute, rootPath)
	if relative == "" {
		return root, nil
	}
	for _, part := range strings.Split(relative, string(filepath.Separator)) {
		if part == "" || part == "." {
			continue
		}
		if err := root.Mkdir(part, perm); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, errors.Join(err, root.Close())
		}
		next, err := openChildDirectory(root, part)
		if err != nil {
			return nil, errors.Join(err, root.Close())
		}
		if err := root.Close(); err != nil {
			return nil, errors.Join(err, next.Close())
		}
		root = next
	}
	return root, nil
}

func readRootDirectory(root *os.Root) ([]os.DirEntry, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	entries, readErr := dir.ReadDir(-1)
	return entries, errors.Join(readErr, dir.Close())
}

func isBasename(name string) bool {
	return name != "" && name != "." && name != ".." && filepath.Base(name) == name && !strings.ContainsAny(name, `/\\`)
}

func randomBackupTempName() (string, error) {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", err
	}
	return ".sozvon-file-" + hex.EncodeToString(token[:]) + ".partial", nil
}
