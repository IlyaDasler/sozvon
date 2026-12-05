package main

import "testing"

func TestResolveListenAddr(t *testing.T) {
	tests := []struct {
		name       string
		configured string
		port       string
		want       string
	}{
		{name: "defaults to loopback", port: "3000", want: "127.0.0.1:3000"},
		{name: "blank override defaults to loopback", configured: "  ", port: "3000", want: "127.0.0.1:3000"},
		{name: "explicit container bind is preserved", configured: "0.0.0.0:3000", port: "3000", want: "0.0.0.0:3000"},
		{name: "explicit custom bind is preserved", configured: "127.0.0.1:8080", port: "3000", want: "127.0.0.1:8080"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := resolveListenAddr(tt.configured, tt.port); got != tt.want {
				t.Fatalf("resolveListenAddr(%q, %q) = %q, want %q", tt.configured, tt.port, got, tt.want)
			}
		})
	}
}
