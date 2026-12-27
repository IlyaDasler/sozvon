package main

import "testing"

func TestPackLabels(t *testing.T) {
	p := packInput{Kind: "sticker", Items: make([]packItem, 2)}
	for _, labels := range [][]string{nil, {"👍🏽 ❤️", ""}, {"👨‍👩‍👧‍👦", "1️⃣"}} {
		p.Labels = labels
		if !p.validLabels() {
			t.Fatalf("expected valid: %q", labels)
		}
	}
	for _, labels := range [][]string{{"😂"}, {"ok", ""}, {"\n", ""}, {"😃", "😃😃😃😃😃😃😃😃😃😃😃😃😃😃😃😃😃"}} {
		p.Labels = labels
		if p.validLabels() {
			t.Fatalf("expected rejection: %q", labels)
		}
	}
}
