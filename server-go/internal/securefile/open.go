package securefile

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// OpenRegular opens a configured file without following a swapped final path
// or allowing a basename to escape its configured directory.
func OpenRegular(path string) (*os.File, os.FileInfo, error) {
	dir := filepath.Dir(path)
	name := filepath.Base(path)
	if name == "." || name == ".." || strings.ContainsAny(name, `/\\`) {
		return nil, nil, errors.New("invalid configured file path")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, nil, err
	}
	before, err := root.Lstat(name)
	if err != nil {
		return nil, nil, errors.Join(err, root.Close())
	}
	if !before.Mode().IsRegular() || before.Mode()&os.ModeSymlink != 0 {
		return nil, nil, errors.Join(errors.New("configured path is not a regular file"), root.Close())
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, nil, errors.Join(err, root.Close())
	}
	opened, statErr := file.Stat()
	after, pathErr := root.Lstat(name)
	if statErr != nil || pathErr != nil || !opened.Mode().IsRegular() ||
		!os.SameFile(before, opened) || !os.SameFile(opened, after) {
		return nil, nil, errors.Join(errors.New("configured file changed while opening"), statErr, pathErr, file.Close(), root.Close())
	}
	if err := root.Close(); err != nil {
		return nil, nil, errors.Join(err, file.Close())
	}
	return file, opened, nil
}

// OpenDirectory opens a checked directory beneath its configured parent and
// keeps subsequent operations rooted to that directory after a rename.
func OpenDirectory(path string) (*os.Root, error) {
	name := filepath.Base(path)
	if name == "." || name == ".." || strings.ContainsAny(name, `/\\`) {
		return nil, errors.New("invalid configured directory path")
	}
	parent, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	before, err := parent.Lstat(name)
	if err != nil {
		return nil, errors.Join(err, parent.Close())
	}
	if !before.IsDir() || before.Mode()&os.ModeSymlink != 0 {
		return nil, errors.Join(errors.New("configured path is not a regular directory"), parent.Close())
	}
	root, err := parent.OpenRoot(name)
	if err != nil {
		return nil, errors.Join(err, parent.Close())
	}
	opened, statErr := root.Stat(".")
	after, pathErr := parent.Lstat(name)
	if statErr != nil || pathErr != nil || !after.IsDir() || after.Mode()&os.ModeSymlink != 0 ||
		!os.SameFile(before, opened) || !os.SameFile(opened, after) {
		return nil, errors.Join(errors.New("configured directory changed while opening"), statErr, pathErr, root.Close(), parent.Close())
	}
	if err := parent.Close(); err != nil {
		return nil, errors.Join(err, root.Close())
	}
	return root, nil
}
