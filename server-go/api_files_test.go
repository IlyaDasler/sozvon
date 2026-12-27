package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/config"
	"sozvon/server/internal/store"
)

func TestUploadStreamsToPrivateFileAndRegistersMetadata(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("uploadprivate", "", "Upload Private", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), secret: []byte("upload-secret"), cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.filesDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(app.filesDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("encrypted-attachment"), 4096)
	request := httptest.NewRequest("POST", "/api/files?name=../../private.bin", bytes.NewReader(payload))
	request.Header.Set("Content-Type", "application/octet-stream")
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.upload(response, request)
	if response.Code != 200 {
		t.Fatalf("upload status = %d: %s", response.Code, response.Body.String())
	}
	var attachment struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Size int64  `json:"size"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &attachment); err != nil {
		t.Fatal(err)
	}
	if attachment.ID == "" || attachment.Name != "private.bin" || attachment.Size != int64(len(payload)) {
		t.Fatalf("unexpected upload metadata: %+v", attachment)
	}
	stored, err := os.ReadFile(filepath.Join(app.filesDir(), attachment.ID))
	if err != nil || !bytes.Equal(stored, payload) {
		t.Fatalf("stored upload differs: bytes=%d err=%v", len(stored), err)
	}
	if runtime.GOOS != "windows" {
		fileInfo, err := os.Stat(filepath.Join(app.filesDir(), attachment.ID))
		if err != nil {
			t.Fatal(err)
		}
		if fileInfo.Mode().Perm() != 0o600 {
			t.Fatalf("upload permissions = %04o, want 0600", fileInfo.Mode().Perm())
		}
		dirInfo, err := os.Stat(app.filesDir())
		if err != nil {
			t.Fatal(err)
		}
		if dirInfo.Mode().Perm() != 0o700 {
			t.Fatalf("upload directory permissions = %04o, want 0700", dirInfo.Mode().Perm())
		}
	}
	if _, err := st.UploadByID(attachment.ID); err != nil {
		t.Fatalf("upload metadata was not persisted: %v", err)
	}
}

func TestUploadHandlerExtendsServerReadDeadline(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("slowupload", "", "Slow Upload", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), cfg: config.Config{DataDir: root}}
	handler := requestTimeout(30*time.Millisecond, time.Second)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(context.WithValue(r.Context(), userKey, user))
		app.upload(w, r)
	}))
	httpServer := newHTTPServer("127.0.0.1:0", handler, 80*time.Millisecond)
	listener, err := net.Listen("tcp", httpServer.Addr)
	if err != nil {
		t.Fatal(err)
	}
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = httpServer.Serve(listener)
	}()
	t.Cleanup(func() {
		_ = httpServer.Shutdown(context.Background())
		<-serveDone
	})

	bodyReader, bodyWriter := io.Pipe()
	writerDone := make(chan error, 1)
	go func() {
		defer bodyWriter.Close()
		for i := 0; i < 4; i++ {
			if _, err := bodyWriter.Write([]byte("chunk")); err != nil {
				writerDone <- err
				return
			}
			time.Sleep(60 * time.Millisecond)
		}
		writerDone <- nil
	}()
	request, err := http.NewRequest(http.MethodPost, "http://"+listener.Addr().String()+"/api/uploads?name=slow.bin", bodyReader)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", "application/octet-stream")
	response, err := (&http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil}}).Do(request)
	if err != nil {
		t.Fatalf("slow upload request failed despite the upload-specific read deadline: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("slow upload status = %d, want 200", response.StatusCode)
	}
	if err := <-writerDone; err != nil {
		t.Fatalf("upload body writer failed: %v", err)
	}
}

func TestUploadRemovesFileWhenMetadataPersistenceFails(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("uploaddbfail", "", "Upload DB Failure", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), cfg: config.Config{DataDir: root}}
	request := httptest.NewRequest("POST", "/api/files?name=orphan.bin", bytes.NewBufferString("payload"))
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.upload(response, request)
	if response.Code != 500 {
		t.Fatalf("upload status with closed database = %d, want 500", response.Code)
	}
	entries, err := os.ReadDir(app.filesDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("uncertain metadata outcome left %d files, want one file retained for reconciliation", len(entries))
	}
	// Once the database is available again, startup orphan cleanup reconciles
	// the untracked bytes without risking a file whose metadata commit succeeded.
	reopened, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	app.store = reopened
	info, err := os.Stat(filepath.Join(app.filesDir(), entries[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	old := info.ModTime().Add(-(uploadReadTimeout + time.Minute))
	if err := os.Chtimes(filepath.Join(app.filesDir(), entries[0].Name()), old, old); err != nil {
		t.Fatal(err)
	}
	app.cleanupOrphanFiles()
	entries, err = os.ReadDir(app.filesDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("orphan reconciliation left %d files", len(entries))
	}
}

func TestOrphanCleanupKeepsRecentFilesUntilUploadCanFinish(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.filesDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	const id = "0123456789abcdef0123456789abcdef"
	path := filepath.Join(app.filesDir(), id)
	if err := os.WriteFile(path, []byte("in progress"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.cleanupOrphanFiles()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("recent unregistered upload was removed: %v", err)
	}
	old := time.Now().Add(-(uploadReadTimeout + time.Minute + time.Second))
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	app.cleanupOrphanFiles()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("stale orphan was not removed: %v", err)
	}
}

func TestUploadRejectsOversizeBodyWithoutLeavingPartialFile(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("uploadtoolarge", "", "Upload Too Large", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, limits: newLimiter(), cfg: config.Config{DataDir: root}}
	body := bytes.NewReader(make([]byte, maxFileBytes+1))
	request := httptest.NewRequest("POST", "/api/files?name=large.bin", body)
	request = request.WithContext(context.WithValue(request.Context(), userKey, user))
	response := httptest.NewRecorder()
	app.upload(response, request)
	if response.Code != 413 {
		t.Fatalf("oversize upload status = %d, want 413", response.Code)
	}
	entries, err := os.ReadDir(app.filesDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("rejected oversized request left %d partial files", len(entries))
	}
}

func TestFileURLSignature(t *testing.T) {
	app := &server{secret: []byte("test-secret")}
	const id = "0123456789abcdef0123456789abcdef"
	link := app.fileURL(id, "документ.pdf")

	req := httptest.NewRequest("GET", link, nil)
	if !app.fileURLOK(id, req) {
		t.Fatal("подписанная ссылка не прошла проверку")
	}
	if app.fileURLOK("ffffffffffffffffffffffffffffffff", req) {
		t.Fatal("подпись подошла к чужому файлу")
	}

	expired := "/api/files/" + id + "/x?expires=1&sig=" + url.QueryEscape(app.fileSignature(id, 1))
	req = httptest.NewRequest("GET", expired, nil)
	if app.fileURLOK(id, req) {
		t.Fatal("просроченная ссылка прошла проверку")
	}

	unsigned := "/api/files/" + id + "/x"
	req = httptest.NewRequest("GET", unsigned, nil)
	if app.fileURLOK(id, req) {
		t.Fatal("ссылка без подписи прошла проверку")
	}
}

func TestServeFileEncodesContentDispositionFilename(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("filenameescape", "", "Filename Escape", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const id = "0123456789abcdef0123456789abcdef"
	name := "report; filename*=UTF-8''evil.zip"
	if _, err := st.CreateUpload(id, user.ID, name, "application/octet-stream", 1, "file"); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("filename-secret"), cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.filesDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(app.filesDir(), id), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", app.fileURL(id, name), nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", id)
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, route))
	response := httptest.NewRecorder()
	app.serveFile(response, request)
	if response.Code != 200 {
		t.Fatalf("file response status = %d, want 200", response.Code)
	}
	got := response.Header().Get("Content-Disposition")
	want := "attachment; filename*=UTF-8''report%3B%20filename%2A%3DUTF-8%27%27evil.zip"
	if got != want {
		t.Fatalf("Content-Disposition = %q, want %q", got, want)
	}
}

func TestServeFileRejectsSymlinkedUpload(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks requires Windows developer mode or elevated privileges")
	}
	root := t.TempDir()
	dataDir := filepath.Join(root, "data")
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("symlink-file-owner", "", "Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const id = "0123456789abcdef0123456789abcdef"
	if _, err := st.CreateUpload(id, user.ID, "secret.bin", "application/octet-stream", 19, "file"); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "files"), 0o700); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(root, "secret.txt")
	if err := os.WriteFile(secret, []byte("private server data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, filepath.Join(dataDir, "files", id)); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("file-link-secret"), cfg: config.Config{DataDir: dataDir}}
	request := httptest.NewRequest(http.MethodGet, app.fileURL(id, "secret.bin"), nil)
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("id", id)
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx))
	response := httptest.NewRecorder()
	app.serveFile(response, request)
	if response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), "private server data") {
		t.Fatalf("symlink upload response = %d %q, want 404 without target contents", response.Code, response.Body.String())
	}
}

func TestExpiredOrphanFileIsRemovedButReferencedFileRemains(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("filegc", "", "File GC", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := st.CreateUser("filegc_peer", "", "File GC Peer", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	unusedID := strings.Repeat("a", 32)
	usedID := strings.Repeat("b", 32)
	for _, id := range []string{unusedID, usedID} {
		if _, err := st.CreateUpload(id, user.ID, "test.bin", "application/octet-stream", 1, "file"); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.MarkUploadsUsed([]string{usedID}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(user.ID, peer.ID, "", `[{"id":"`+usedID+`"}]`, "", "", nil); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("test-secret"), cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.filesDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{unusedID, usedID} {
		if err := os.WriteFile(filepath.Join(app.filesDir(), id), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const start = int64(300000)
	if deleted, err := st.DeleteOrphanedUploads(start); err != nil || len(deleted) != 0 {
		t.Fatalf("first GC = %v, %v; want grace period", deleted, err)
	}
	deleted, err := st.DeleteOrphanedUploads(start + 49*60*60)
	if err != nil || len(deleted) != 1 || deleted[0] != unusedID {
		t.Fatalf("expired GC = %v, %v; want only unused upload", deleted, err)
	}
	app.cleanupOrphanFiles(deleted...)
	if _, err := os.Stat(filepath.Join(app.filesDir(), unusedID)); !os.IsNotExist(err) {
		t.Fatalf("orphan file remains after cleanup: err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(app.filesDir(), usedID)); err != nil {
		t.Fatalf("message-referenced file was removed: err=%v", err)
	}
	request := httptest.NewRequest("GET", app.fileURL(usedID, "test.bin"), nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", usedID)
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, route))
	response := httptest.NewRecorder()
	app.serveFile(response, request)
	if response.Code != 200 {
		t.Fatalf("message-referenced file status = %d, want 200", response.Code)
	}
	if fileURLTTL != 24*time.Hour {
		t.Fatalf("signed URL TTL = %s, want 24h", fileURLTTL)
	}
}

func TestAttachmentBatchValidationHasNoSideEffects(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("filevalidate", "", "File Validate", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const validID = "0123456789abcdef0123456789abcdef"
	if _, err := st.CreateUpload(validID, user.ID, "valid.bin", "application/octet-stream", 1, "file"); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("test-secret")}
	_, err = app.resolveAttachments(user, []struct {
		ID string `json:"id"`
	}{{ID: validID}, {ID: "bad-id"}})
	if err == nil {
		t.Fatal("invalid later attachment was accepted")
	}
	upload, err := st.UploadByID(validID)
	if err != nil || upload.Used {
		t.Fatalf("earlier valid attachment mutated despite batch rejection: upload=%+v err=%v", upload, err)
	}
	if err := st.MarkUploadsUsed([]string{validID, "missing-upload"}); err == nil {
		t.Fatal("atomic batch mark accepted a missing upload")
	}
	upload, err = st.UploadByID(validID)
	if err != nil || upload.Used {
		t.Fatalf("partial atomic mark was not rolled back: upload=%+v err=%v", upload, err)
	}
}

func TestServeFileReturnsNotFoundAfterOrphanCollection(t *testing.T) {
	root := t.TempDir()
	st, err := store.Open(filepath.Join(root, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("filegone", "", "File Gone", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	const id = "0123456789abcdef0123456789abcdef"
	if _, err := st.CreateUpload(id, user.ID, "gone.bin", "application/octet-stream", 1, "file"); err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("test-secret"), cfg: config.Config{DataDir: root}}
	if err := os.MkdirAll(app.filesDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(app.filesDir(), id), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DeleteOrphanedUploads(500000); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DeleteOrphanedUploads(500000 + 49*60*60); err != nil {
		t.Fatal(err)
	}
	link := app.fileURL(id, "gone.bin") // fresh valid signature, but the upload row is gone
	request := httptest.NewRequest("GET", link, nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("id", id)
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, route))
	response := httptest.NewRecorder()
	app.serveFile(response, request)
	if response.Code != 404 {
		t.Fatalf("collected upload status = %d, want 404", response.Code)
	}
}
func TestDownloadNames(t *testing.T) {
	for name, expected := range map[string]string{"safe.png": "safe.png", "thing.e\u202exe. ": "thing.exe.blocked", "run.CMD": "run.CMD.blocked", "../page.html": "page.html.blocked"} {
		if got := contentDispositionName(name); got != expected {
			t.Errorf("%q => %q", name, got)
		}
	}
}
