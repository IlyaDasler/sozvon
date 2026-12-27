//go:build studio_preview && windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Only the isolated Windows preview reads this per-user DPAPI blob.
// A local key change takes effect on the next request, without a restart.
func init() {
	previewWeather = true
	localSovonKey = func() string {
		data := os.Getenv("DATA_DIR")
		if os.Getenv("LISTEN_ADDR") != "127.0.0.1:47681" || !filepath.IsAbs(data) {
			return ""
		}
		path := filepath.Join(data, "assistant.dpapi")
		stat, err := os.Lstat(path)
		if err != nil || !stat.Mode().IsRegular() || stat.Size() > 4096 {
			return ""
		}
		b, err := os.ReadFile(path)
		if err != nil || len(b) == 0 || len(b) > 4096 {
			return ""
		}
		input := windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
		var out windows.DataBlob
		if windows.CryptUnprotectData(&input, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out) != nil {
			return ""
		}
		defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(out.Data))))
		secret := unsafe.Slice(out.Data, int(out.Size))
		defer clear(secret)
		if len(secret) < 16 || len(secret) > 256 || !strings.HasPrefix(string(secret), "sk-") {
			return ""
		}
		for _, c := range secret {
			if c <= 32 || c >= 127 {
				return ""
			}
		}
		return string(secret)
	}
}
