//go:build !e2e

package config

const E2EBuild = false

func oauthTestBase() string { return "" }

func mailTestFile() string { return "" }
