package backupaccess

import (
	"os"
	"testing"
)

func TestPrivateModesAreTheDefault(t *testing.T) {
	t.Setenv(ReadGroupEnv, "")
	if got := DirectoryMode(); got != 0o700 {
		t.Fatalf("default directory mode = %04o, want 0700", got.Perm())
	}
	if got := FileMode(); got != 0o600 {
		t.Fatalf("default file mode = %04o, want 0600", got.Perm())
	}
}

func TestBackupGroupAccessIsExplicitAndReadOnly(t *testing.T) {
	t.Setenv(ReadGroupEnv, "1")
	directory := DirectoryMode()
	if directory.Perm() != 0o750 || directory&os.ModeSetgid == 0 {
		t.Fatalf("backup directory mode = %v, want setgid 0750", directory)
	}
	if got := FileMode(); got != 0o640 {
		t.Fatalf("backup file mode = %04o, want 0640", got.Perm())
	}
	t.Setenv(ReadGroupEnv, "true")
	if got := DirectoryMode(); got != 0o700 {
		t.Fatalf("non-exact opt-in directory mode = %04o, want 0700", got.Perm())
	}
}
