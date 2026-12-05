package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestUploadRouteGetsLongerTimeoutThanOtherRequests(t *testing.T) {
	handler := requestTimeout(20*time.Millisecond, 200*time.Millisecond)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			return
		case <-time.After(60 * time.Millisecond):
			_, _ = w.Write([]byte("ok"))
		}
	}))

	upload := httptest.NewRecorder()
	uploadRequest := httptest.NewRequest(http.MethodPost, "/api/uploads", nil)
	handler.ServeHTTP(upload, uploadRequest)
	if upload.Code != http.StatusOK {
		t.Fatalf("upload status = %d, want 200", upload.Code)
	}

	ordinary := httptest.NewRecorder()
	ordinaryRequest := httptest.NewRequest(http.MethodPost, "/api/messages", nil)
	handler.ServeHTTP(ordinary, ordinaryRequest)
	if ordinary.Code != http.StatusGatewayTimeout {
		t.Fatalf("ordinary request status = %d, want 504", ordinary.Code)
	}
}

func TestWebSocketRouteIsNotWrappedInRequestTimeout(t *testing.T) {
	handler := requestTimeout(20*time.Millisecond, 200*time.Millisecond)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			t.Errorf("WebSocket request context was cancelled: %v", r.Context().Err())
		case <-time.After(60 * time.Millisecond):
		}
		w.WriteHeader(http.StatusSwitchingProtocols)
	}))

	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/ws", nil)
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusSwitchingProtocols {
		t.Fatalf("WebSocket status = %d, want %d", response.Code, http.StatusSwitchingProtocols)
	}
}

func TestHTTPServerReadTimeoutStopsSlowRequestBody(t *testing.T) {
	readResult := make(chan error, 1)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, err := io.Copy(io.Discard, r.Body)
		readResult <- err
		if err != nil {
			http.Error(w, "request body timed out", http.StatusRequestTimeout)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	server := newHTTPServer("127.0.0.1:0", handler, 100*time.Millisecond)
	listener, err := net.Listen("tcp", server.Addr)
	if err != nil {
		t.Fatal(err)
	}
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = server.Serve(listener)
	}()
	t.Cleanup(func() {
		_ = server.Shutdown(context.Background())
		<-serveDone
	})

	bodyReader, bodyWriter := io.Pipe()
	defer bodyReader.Close()
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		defer bodyWriter.Close()
		for i := 0; i < 20; i++ {
			if _, err := bodyWriter.Write([]byte("x")); err != nil {
				return
			}
			time.Sleep(25 * time.Millisecond)
		}
	}()
	request, err := http.NewRequest(http.MethodPost, "http://"+listener.Addr().String()+"/slow", bodyReader)
	if err != nil {
		t.Fatal(err)
	}
	response, requestErr := (&http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil}}).Do(request)
	if response != nil {
		_ = response.Body.Close()
	}
	select {
	case readErr := <-readResult:
		if readErr == nil {
			t.Fatal("slow request body completed despite server read timeout")
		}
	case <-time.After(time.Second):
		t.Fatalf("server did not stop reading the slow request body (client error: %v)", requestErr)
	}
	_ = bodyReader.Close()
	<-writerDone
}
