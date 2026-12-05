//go:build linux

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

const mediaDirOpenFlags = unix.O_RDONLY | unix.O_CLOEXEC | unix.O_DIRECTORY | unix.O_NOFOLLOW

func openDirectoryPathNoSymlinks(path string) (int, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return -1, err
	}
	fd, err := unix.Open(string(filepath.Separator), mediaDirOpenFlags, 0)
	if err != nil {
		return -1, err
	}
	for _, part := range strings.Split(strings.Trim(absolute, string(filepath.Separator)), string(filepath.Separator)) {
		if part == "" || part == "." {
			continue
		}
		next, openErr := unix.Openat(fd, part, mediaDirOpenFlags, 0)
		_ = unix.Close(fd)
		if openErr != nil {
			return -1, openErr
		}
		fd = next
	}
	return fd, nil
}

func openRegularMediaFile(dataDir, mediaDir, name string) (*os.File, error) {
	if filepath.Base(mediaDir) != mediaDir || mediaDir == "." || mediaDir == ".." ||
		filepath.Base(name) != name || name == "." || name == ".." || strings.ContainsAny(name, `/\\`) {
		return nil, errors.New("invalid media path")
	}
	rootFD, err := openDirectoryPathNoSymlinks(dataDir)
	if err != nil {
		return nil, err
	}
	defer unix.Close(rootFD)
	dirFD, err := unix.Openat(rootFD, mediaDir, mediaDirOpenFlags, 0)
	if err != nil {
		return nil, err
	}
	defer unix.Close(dirFD)
	fd, err := unix.Openat(dirFD, name, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	var stat unix.Stat_t
	if err := unix.Fstat(fd, &stat); err != nil {
		_ = unix.Close(fd)
		return nil, err
	}
	if stat.Mode&unix.S_IFMT != unix.S_IFREG {
		_ = unix.Close(fd)
		return nil, errors.New("media path is not a regular file")
	}
	return os.NewFile(uintptr(fd), name), nil
}
