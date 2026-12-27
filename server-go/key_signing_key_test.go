package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestLoadKeySigningKey(t *testing.T) {
	t.Run("missing configured key is an error", func(t *testing.T) {
		t.Setenv("UPDATE_SIGNING_KEY", filepath.Join(t.TempDir(), "missing.pem"))
		if key, err := loadKeySigningKey(); err == nil || key != nil {
			t.Fatalf("loadKeySigningKey() = (%v, %v), want error and no key", key, err)
		}
	})

	t.Run("valid Ed25519 PKCS8 key loads", func(t *testing.T) {
		_, privateKey, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		der, err := x509.MarshalPKCS8PrivateKey(privateKey)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "signing.pem")
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("UPDATE_SIGNING_KEY", path)
		got, err := loadKeySigningKey()
		if err != nil {
			t.Fatal(err)
		}
		if !got.Equal(privateKey) {
			t.Fatal("loaded signing key does not match configured key")
		}
	})

	t.Run("invalid PEM is rejected", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "invalid.pem")
		if err := os.WriteFile(path, []byte("not a private key"), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("UPDATE_SIGNING_KEY", path)
		if key, err := loadKeySigningKey(); err == nil || key != nil {
			t.Fatalf("loadKeySigningKey() = (%v, %v), want error and no key", key, err)
		}
	})

	t.Run("symlink is rejected", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("creating symlinks requires Windows developer mode or elevated privileges")
		}
		dir := t.TempDir()
		target := filepath.Join(dir, "outside.pem")
		if err := os.WriteFile(target, []byte("not a key"), 0o600); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(dir, "signing.pem")
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
		t.Setenv("UPDATE_SIGNING_KEY", link)
		if key, err := loadKeySigningKey(); err == nil || key != nil {
			t.Fatalf("loadKeySigningKey() followed a symlink: (%v, %v)", key, err)
		}
	})

	t.Run("group-readable key is rejected on POSIX", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("POSIX mode-bit assertion is not available on Windows")
		}
		_, privateKey, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		der, err := x509.MarshalPKCS8PrivateKey(privateKey)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "signing.pem")
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Setenv("UPDATE_SIGNING_KEY", path)
		if key, err := loadKeySigningKey(); err == nil || key != nil {
			t.Fatalf("loadKeySigningKey() accepted group-readable file: (%v, %v)", key, err)
		}
	})
}
