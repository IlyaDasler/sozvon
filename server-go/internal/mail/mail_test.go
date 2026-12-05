package mail

import (
	"os"
	"runtime"
	"testing"
)

func TestTestCodeFileIsRestrictedToOwner(t *testing.T) {
	path := t.TempDir() + string(os.PathSeparator) + "mail-codes.jsonl"
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	mailer := New(Options{TestFile: path})
	if err := mailer.Send("register", "person@example.test"); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		return // Windows ACLs do not map to Unix permission bits.
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Fatalf("test code file mode = %04o, want 0600", got)
	}
}
