package store

import "testing"

func TestUpgrade395PreservesHistoryAfterInterruptedMigration(t *testing.T) {
	dir := t.TempDir()
	old := openBeforeMigration(t, dir, "036_")
	write := func(query string, values ...any) int64 {
		t.Helper()
		result, err := old.db.Exec(query, values...)
		if err != nil {
			t.Fatal(err)
		}
		id, err := result.LastInsertId()
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	a, err := old.CreateUser("writer395", "hash", "Аня", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	b, err := old.CreateUser("reader395", "hash", "Боря", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	// Seed using the 3.9.5 schema. CreateHub reads the latest columns after insert.
	hubID := write(`INSERT INTO hubs (name,owner_id,icon_color,created_at,default_perms) VALUES ('Чат',?,'#0090ff',100,511)`, a.ID)
	write(`INSERT INTO hub_members (hub_id,user_id,manager,created_at) VALUES (?,?,0,100)`, hubID, a.ID)
	room := write(`INSERT INTO rooms (name,kind,owner_id,created_at,hub_id,position,private,default_perms,privacy) VALUES ('Общий чат','text',?,100,?,1,0,511,'public')`, a.ID, hubID)
	write(`INSERT INTO room_members (room_id,user_id,created_at) VALUES (?,?,100)`, room, a.ID)
	const files = `[{"id":"photo395"}]`
	const envelope = `{"v":1,"epoch":1,"ct":"sealed-395"}`
	write(`INSERT INTO key_backups(user_id,salt,iv,ct,legacy_ct) VALUES (?,'salt','iv','backup','legacy')`, a.ID)
	write(`INSERT INTO conv_keys(conv,epoch,user_id,sealed,created_at) VALUES ('dm:1-2',1,?,'sealed-key',100)`, a.ID)
	write(`INSERT INTO uploads(id,owner_id,name,mime,size,kind,used,created_at) VALUES ('photo395',?,'фото','image/png',42,'image',1,100)`, a.ID)
	const dm = `INSERT INTO messages(from_id,to_id,text,created_at,enc,attachments) VALUES (?,?,'',100,?,?)`
	first := write(dm, a.ID, b.ID, envelope, files)
	second := write(dm, a.ID, b.ID, envelope, files)
	root := write(`INSERT INTO room_messages(room_id,from_id,text,created_at,enc) VALUES (?,?,'',101,?)`, room, a.ID, envelope)
	reply := write(`INSERT INTO room_messages(room_id,from_id,text,created_at,enc,thread_root,reply_to) VALUES (?,?,'',102,?,?,?)`, room, a.ID, envelope, root, root)

	// Force the final statement in 037 to fail after both ALTERs ran.
	write(`CREATE INDEX room_send_once ON room_messages(created_at)`)
	if err := old.Migrate(); err == nil {
		t.Fatal("expected index name conflict")
	}
	var columns int
	if err := old.db.QueryRow(`SELECT count(*) FROM (
		SELECT name FROM pragma_table_info('messages') UNION ALL SELECT name FROM pragma_table_info('room_messages')
	) WHERE name='send_id'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatal("partial migration persisted", columns, err)
	}
	write(`DROP INDEX room_send_once`)
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for range 2 {
		if err := st.Migrate(); err != nil {
			t.Fatal(err)
		}
	}
	hub, err := st.HubByID(hubID)
	if err != nil || hub.Name != "Чат" || hub.Cover != "" {
		t.Fatal("legacy channel after cover migration", hub, err)
	}
	if r, err := st.RoomByID(room); err != nil || r.Kind != "text" || len(r.Members) != 1 {
		t.Fatal("legacy room changed during migration", r, err)
	}
	key, err := st.KeyBackup(a.ID)
	if err != nil || key == nil || key.NeedsRewrap || key.CT != "backup" || key.LegacyCT != "legacy" {
		t.Fatal("key backup changed", err)
	}
	if sealed, err := st.ConvKeyMine("dm:1-2", a.ID, 1); err != nil || sealed != "sealed-key" {
		t.Fatal("conversation key changed", err)
	}
	for _, id := range []int64{first, second} {
		m, err := st.DMByID(id)
		if err != nil || m.Enc != envelope || m.Attachments != files || m.FromID != a.ID || m.ToID != b.ID {
			t.Fatal("DM changed", id, err)
		}
	}
	upload, err := st.UploadByID("photo395")
	if err != nil || !upload.Used || upload.OwnerID != a.ID || upload.Size != 42 {
		t.Fatal("lost attachment reference", err)
	}
	rows, err := st.ThreadMessages(room, root)
	if err != nil || len(rows) != 2 || rows[0].ID != root || rows[0].Replies != 1 || rows[1].ID != reply ||
		rows[1].ReplyTo == nil || *rows[1].ReplyTo != root || rows[0].Enc != envelope || rows[1].Enc != envelope {
		t.Fatal("thread changed", err)
	}
	var integrity string
	if err := st.db.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatal("database integrity", err)
	}
}
