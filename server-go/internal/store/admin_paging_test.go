package store

import (
	"fmt"
	"testing"
)

func TestModerationPageBoundaries(t *testing.T) {
	st := newStore(t)
	owner, err := st.CreateUser("pages", "scrypt$x$y", "Owner", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if _, err := st.CreateHub(owner.ID, fmt.Sprintf("Hub %d", i), "#0090ff"); err != nil {
			t.Fatal(err)
		}
	}
	all, total, err := st.AdminChannels("", "", 100, 0)
	if err != nil || len(all) != total || total <= 3 {
		t.Fatalf("mixed list: %v, %d/%d", err, len(all), total)
	}
	for offset := 0; offset < total; offset += 2 {
		items, count, err := st.AdminChannels("", "", 2, offset)
		if err != nil || count != total || len(items) != min(2, total-offset) {
			t.Fatalf("offset %d: %v, %d/%d", offset, err, len(items), count)
		}
		for i, item := range items {
			want := all[offset+i]
			if item.Kind != want.Kind || item.ID != want.ID {
				t.Fatalf("unexpected item at %d", offset+i)
			}
		}
	}
	var oldest int64
	for i := 0; i < 1002; i++ {
		id, err := st.CreateReport(owner.ID, "channel", all[0].ID, "abuse", "fixture")
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			oldest = id
		}
		if i == 10 {
			if err := st.ResolveReport(id, owner.ID, "resolved", "done"); err != nil {
				t.Fatal(err)
			}
		}
	}
	page, count, err := st.ModerationReports("open", 100, 1000)
	if err != nil || count != 1001 || len(page) != 1 || page[0].ID != oldest {
		t.Fatalf("last page: %v, %d/%d", err, len(page), count)
	}
}
