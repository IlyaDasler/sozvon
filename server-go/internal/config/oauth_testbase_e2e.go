//go:build e2e

package config

import "os"

func oauthTestBase() string { return os.Getenv("OAUTH_TEST_BASE") }
