// Package backupaccess keeps the data directory private by default and only
// grants a dedicated, read-only backup group access when deployment opts in.
package backupaccess

import (
	"os"
)

const ReadGroupEnv = "SOZVON_BACKUP_READ_GROUP"

func Enabled() bool { return os.Getenv(ReadGroupEnv) == "1" }

func DirectoryMode() os.FileMode {
	if Enabled() {
		return 0o750 | os.ModeSetgid
	}
	return 0o700
}

func FileMode() os.FileMode {
	if Enabled() {
		return 0o640
	}
	return 0o600
}
