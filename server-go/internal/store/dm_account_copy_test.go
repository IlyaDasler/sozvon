package store

import (
	"encoding/json"
	"errors"
	"strconv"
	"testing"
)

func TestAddDMMessageAccountCopyIsRecipientScopedAndIdempotent(t *testing.T) {
	st := newStore(t)
	sender, err := st.CreateUser("dmcopy-sender", "hash", "Sender", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	recipient, err := st.CreateUser("dmcopy-recipient", "hash", "Recipient", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	deviceHash := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	envelope := `{"v":3,"from":` + strconv.FormatInt(sender.ID, 10) + `,"copies":[{"deviceHash":"` + deviceHash + `","ratchet":{"v":3}}]}`
	message, err := st.InsertDM(sender.ID, recipient.ID, "🔒", "[]", "", envelope, nil)
	if err != nil {
		t.Fatal(err)
	}

	if err := st.AddDMMessageAccountCopy(message.ID, recipient.ID, deviceHash, "sealed-for-recipient"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddDMMessageAccountCopy(message.ID, recipient.ID, deviceHash, "different-copy"); err != nil {
		t.Fatalf("duplicate copy should be idempotent: %v", err)
	}
	if err := st.AddDMMessageAccountCopy(message.ID, sender.ID, deviceHash, "attacker-copy"); !errors.Is(err, ErrDMMessageKeyCopyUnavailable) {
		t.Fatalf("sender must not add an account copy for the recipient: %v", err)
	}
	updated, err := st.DMByID(message.ID)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		AccountCopies []struct {
			UserID     int64  `json:"userId"`
			DeviceHash string `json:"deviceHash"`
			SealedKey  string `json:"sealedKey"`
		} `json:"accountCopies"`
	}
	if err := json.Unmarshal([]byte(updated.Enc), &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.AccountCopies) != 1 || decoded.AccountCopies[0].UserID != recipient.ID || decoded.AccountCopies[0].DeviceHash != deviceHash || decoded.AccountCopies[0].SealedKey != "sealed-for-recipient" {
		t.Fatalf("unexpected account copies: %+v", decoded.AccountCopies)
	}
}

func TestAddDMMessageAccountCopyRequiresMatchingDeviceAndV3Envelope(t *testing.T) {
	st := newStore(t)
	sender, err := st.CreateUser("dmcopy-sender2", "hash", "Sender", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	recipient, err := st.CreateUser("dmcopy-recipient2", "hash", "Recipient", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		name, envelope, deviceHash string
	}{
		{"wrong device", `{"v":3,"copies":[{"deviceHash":"some-other-device"}]}`, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
		{"legacy format", `{"v":1,"copies":[{"deviceHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}`, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			message, err := st.InsertDM(sender.ID, recipient.ID, "🔒", "[]", "", fixture.envelope, nil)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.AddDMMessageAccountCopy(message.ID, recipient.ID, fixture.deviceHash, "sealed"); !errors.Is(err, ErrDMMessageKeyCopyUnavailable) {
				t.Fatalf("account copy should be rejected, got %v", err)
			}
		})
	}
}

func TestDMHistoryAfterUsesExclusiveCursorAndChronologicalOrder(t *testing.T) {
	st := newStore(t)
	a, err := st.CreateUser("dm-after-a", "hash", "A", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.CreateUser("dm-after-b", "hash", "B", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUser("dm-after-other", "hash", "Other", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	first, err := st.InsertDM(a.ID, b.ID, "one", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDM(other.ID, a.ID, "unrelated global id", "[]", "", "", nil); err != nil {
		t.Fatal(err)
	}
	second, err := st.InsertDM(b.ID, a.ID, "two", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	third, err := st.InsertDM(a.ID, b.ID, "three", "[]", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := st.DMHistoryAfter(a.ID, b.ID, first.ID, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 1 || page[0].ID != second.ID {
		t.Fatalf("first after page = %+v", page)
	}
	page, err = st.DMHistoryAfter(a.ID, b.ID, second.ID, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 1 || page[0].ID != third.ID {
		t.Fatalf("second after page = %+v", page)
	}
}
