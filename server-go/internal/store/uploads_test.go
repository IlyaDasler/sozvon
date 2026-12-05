package store

import (
	"errors"
	"testing"
)

func TestDeleteOrphanedUploadsAfterGraceAndRetainReferencedFiles(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateUser("uploadgc_a", "", "Upload GC A", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.CreateUser("uploadgc_b", "", "Upload GC B", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"failed-insert", "referenced", "unused"} {
		if _, err := st.CreateUpload(id, a.ID, id, "application/octet-stream", 1, "file"); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.MarkUploadsUsed([]string{"failed-insert", "referenced"}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(a.ID, b.ID, "", `[{"id":"referenced"}]`, "", "", nil); err != nil {
		t.Fatal(err)
	}
	const start = int64(100000)
	first, err := st.DeleteOrphanedUploads(start)
	if err != nil || len(first) != 0 {
		t.Fatalf("first GC = %v, %v; want no deletion", first, err)
	}
	if err := st.MarkUploadsUsed([]string{"failed-insert", "missing"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("partial mark error = %v, want ErrNotFound", err)
	}
	if upload, err := st.UploadByID("failed-insert"); err != nil || !upload.Used {
		t.Fatalf("batch mark was not rolled back: upload=%+v err=%v", upload, err)
	}
	deleted, err := st.DeleteOrphanedUploads(start + 49*60*60)
	if err != nil {
		t.Fatal(err)
	}
	if len(deleted) != 2 || deleted[0] != "failed-insert" || deleted[1] != "unused" {
		t.Fatalf("deleted = %v, want failed-insert and unused", deleted)
	}
	if _, err := st.UploadByID("referenced"); err != nil {
		t.Fatalf("message-referenced upload was deleted: %v", err)
	}
}

func TestMarkUploadsUsedResetsOrphanGraceForRetry(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("uploadretry", "", "Upload Retry", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateUpload("retry-upload", user.ID, "retry.bin", "application/octet-stream", 1, "file"); err != nil {
		t.Fatal(err)
	}
	const start = int64(200000)
	if _, err := st.DeleteOrphanedUploads(start); err != nil {
		t.Fatal(err)
	}
	if err := st.MarkUploadsUsed([]string{"retry-upload"}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(user.ID, user.ID+1, "", `[{"id":"retry-upload"}]`, "", "", nil); err == nil {
		t.Fatal("insert with missing recipient unexpectedly succeeded")
	}
	// A failed insert remains eligible for cleanup after a fresh grace period.
	if deleted, err := st.DeleteOrphanedUploads(start + 49*60*60); err != nil || len(deleted) != 0 {
		t.Fatalf("GC ignored refreshed orphan grace: deleted=%v err=%v", deleted, err)
	}
	deleted, err := st.DeleteOrphanedUploads(start + 98*60*60)
	if err != nil || len(deleted) != 1 || deleted[0] != "retry-upload" {
		t.Fatalf("later GC = %v, %v; want retry-upload", deleted, err)
	}
}

func TestDeleteOrphanedUploadsRetainsRoomAndThreadAttachments(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("uploadgc_room_owner", "", "Room Owner", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := st.CreateHub(owner.ID, "Upload GC", "#336699")
	if err != nil {
		t.Fatal(err)
	}
	room, err := st.CreateRoom(hub.ID, owner.ID, "attachments", "text", false)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"room-root", "thread-reply"} {
		if _, err := st.CreateUpload(id, owner.ID, id, "image/png", 1, "image"); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.MarkUploadsUsed([]string{"room-root", "thread-reply"}); err != nil {
		t.Fatal(err)
	}
	root, err := st.CreateRoomMessageWithData(room.ID, owner.ID, "root", false, nil, nil, `[{"id":"room-root"}]`, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateRoomMessageWithData(room.ID, owner.ID, "reply", false, &root.ID, nil, `[{"id":"thread-reply"}]`, "", ""); err != nil {
		t.Fatal(err)
	}
	const start = int64(300000)
	if deleted, err := st.DeleteOrphanedUploads(start); err != nil || len(deleted) != 0 {
		t.Fatalf("first room GC = %v, %v; want no deletions", deleted, err)
	}
	if deleted, err := st.DeleteOrphanedUploads(start + 49*60*60); err != nil || len(deleted) != 0 {
		t.Fatalf("later room GC = %v, %v; room/thread attachments must remain referenced", deleted, err)
	}
	for _, id := range []string{"room-root", "thread-reply"} {
		if _, err := st.UploadByID(id); err != nil {
			t.Fatalf("message attachment %q was collected: %v", id, err)
		}
	}
}
