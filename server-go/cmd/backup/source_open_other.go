//go:build !linux

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

func openRegularSource(directory, name string) (*os.File, error) {
	if name == "" || name == "." || name == ".." || filepath.Base(name) != name || strings.ContainsAny(name, `/\\`) {
		return nil, errors.New("invalid backup source name")
	}
	// #nosec G703 -- directory is an internal media path; copyNewFiles constrains its folder name and checks the data root.
	dirInfo, err := os.Lstat(directory)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("backup source directory is not a regular directory")
	}
	path := filepath.Join(directory, name)
	// #nosec G703 -- name is a single ReadDir basename; reject links and non-regular files before opening.
	before, err := os.Lstat(path)
	if err != nil || !before.Mode().IsRegular() || before.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("backup source is not a regular non-symlink file")
	}
	// #nosec G304,G703 -- the checked basename is opened and its inode is verified before any bytes are read.
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	opened, openErr := file.Stat()
	// #nosec G703 -- re-check the same bounded path to detect replacement between lstat and open.
	after, pathErr := os.Lstat(path)
	if openErr != nil || pathErr != nil || !opened.Mode().IsRegular() || !after.Mode().IsRegular() ||
		!os.SameFile(before, opened) || !os.SameFile(opened, after) {
		_ = file.Close()
		return nil, errors.New("backup source changed while opening")
	}
	return file, nil
}
