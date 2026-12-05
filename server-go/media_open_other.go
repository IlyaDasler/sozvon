//go:build !linux

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

func openRegularMediaFile(dataDir, mediaDir, name string) (*os.File, error) {
	if filepath.Base(mediaDir) != mediaDir || mediaDir == "." || mediaDir == ".." ||
		filepath.Base(name) != name || name == "." || name == ".." || strings.ContainsAny(name, `/\\`) {
		return nil, errors.New("invalid media path")
	}
	// Root pins filesystem access to the configured data directory and prevents
	// a renamed directory or path swap from redirecting reads outside it.
	dataRoot, err := os.OpenRoot(dataDir)
	if err != nil {
		return nil, err
	}
	defer dataRoot.Close()
	dirInfo, err := dataRoot.Lstat(mediaDir)
	if err != nil || !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("media directory is not a regular directory")
	}
	mediaRoot, err := dataRoot.OpenRoot(mediaDir)
	if err != nil {
		return nil, err
	}
	defer mediaRoot.Close()
	currentDir, dirOpenErr := dataRoot.Stat(mediaDir)
	if dirOpenErr != nil || !os.SameFile(dirInfo, currentDir) {
		return nil, errors.New("media directory changed while opening")
	}
	before, err := mediaRoot.Lstat(name)
	if err != nil || !before.Mode().IsRegular() || before.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("media path is not a regular file")
	}
	file, err := mediaRoot.Open(name)
	if err != nil {
		return nil, err
	}
	opened, openErr := file.Stat()
	after, pathErr := mediaRoot.Lstat(name)
	if openErr != nil || pathErr != nil || !opened.Mode().IsRegular() || !after.Mode().IsRegular() ||
		!os.SameFile(before, opened) || !os.SameFile(opened, after) {
		_ = file.Close()
		return nil, errors.New("media path changed while opening")
	}
	return file, nil
}
