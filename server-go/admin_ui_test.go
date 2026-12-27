package main

import (
	"strings"
	"testing"
)

func TestValidReportTextCountsUnicodeCharacters(t *testing.T) {
	if !validReportText("abuse", strings.Repeat("я", 2000)) {
		t.Fatal("a 2,000-character Cyrillic report reason should be accepted")
	}
	if validReportText("abuse", strings.Repeat("я", 2001)) {
		t.Fatal("report reasons longer than 2,000 characters should be rejected")
	}
	if validReportText(strings.Repeat("x", 81), "valid reason") {
		t.Fatal("categories longer than 80 characters should be rejected")
	}
}
