//go:build e2e

package config

import "os"

func oauthTestBase() string { return os.Getenv("OAUTH_TEST_BASE") }

func mailTestFile() string { return os.Getenv("MAIL_TEST_FILE") }
