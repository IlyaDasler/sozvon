package main

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5/middleware"
)

const defaultRequestReadTimeout = 30 * time.Second

func newHTTPServer(addr string, handler http.Handler, readTimeout time.Duration) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadTimeout:       readTimeout,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
}

func requestTimeout(defaultTimeout, uploadTimeout time.Duration) func(http.Handler) http.Handler {
	defaultMiddleware := middleware.Timeout(defaultTimeout)
	uploadMiddleware := middleware.Timeout(uploadTimeout)
	return func(next http.Handler) http.Handler {
		defaultHandler := defaultMiddleware(next)
		uploadHandler := uploadMiddleware(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// WebSocket handlers hijack the HTTP connection and can live for hours.
			// Chi's timeout wrapper later tries to write a 504 on that hijacked
			// connection, producing a noisy net/http warning and interrupting it.
			if r.Method == http.MethodGet && r.URL.Path == "/ws" {
				next.ServeHTTP(w, r)
				return
			}
			if r.Method == http.MethodPost && r.URL.Path == "/api/uploads" {
				uploadHandler.ServeHTTP(w, r)
				return
			}
			defaultHandler.ServeHTTP(w, r)
		})
	}
}
