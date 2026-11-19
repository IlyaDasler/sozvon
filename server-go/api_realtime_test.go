package main

import (
	"testing"

	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

func TestAutoStatusIsAggregatedAcrossLiveDevices(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("presence-sync", "hash", "Presence Sync", "#123456")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, hub: realtime.NewHub()}
	phone := realtime.NewConn(user.ID, "phone", nil)
	desktop := realtime.NewConn(user.ID, "desktop", nil)
	app.hub.Add(phone)
	app.hub.Add(desktop)

	app.hub.SetIdle(phone, true)
	if changed := app.reconcileAutoStatus(user.ID); changed {
		t.Fatal("idle phone must not mark active desktop user idle")
	}
	app.hub.SetIdle(desktop, true)
	if changed := app.reconcileAutoStatus(user.ID); !changed {
		t.Fatal("account should become idle once all devices are idle")
	}
	current, err := st.UserByID(user.ID)
	if err != nil || current.Status != "idle" {
		t.Fatalf("status after all devices idle = %q, err=%v", current.Status, err)
	}

	app.hub.SetIdle(phone, false)
	if changed := app.reconcileAutoStatus(user.ID); !changed {
		t.Fatal("activity on one device should restore online status")
	}
	app.hub.SetIdle(phone, true)
	app.hub.Remove(desktop)
	if changed := app.reconcileAutoStatus(user.ID); !changed {
		t.Fatal("disconnecting the last active device should leave account idle")
	}

	if err := st.UpdateUserStatus(user.ID, "dnd"); err != nil {
		t.Fatal(err)
	}
	if changed := app.reconcileAutoStatus(user.ID); changed {
		t.Fatal("automatic activity reconciliation must preserve Do Not Disturb")
	}
	current, err = st.UserByID(user.ID)
	if err != nil || current.Status != "dnd" {
		t.Fatalf("explicit DND status was overwritten: status=%q err=%v", current.Status, err)
	}
}
