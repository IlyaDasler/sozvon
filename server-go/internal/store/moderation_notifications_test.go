package store

import (
	"errors"
	"testing"
)

func TestReportNotificationsReachAuthorizedModeratorsAndReporter(t *testing.T) {
	st := newStore(t)
	reporter, err := st.CreateUser("reporter", "scrypt$x$y", "Автор жалобы", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	super, err := st.CreateUser("super", "scrypt$x$y", "Суперадмин", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	moderator, err := st.CreateUser("moderator", "scrypt$x$y", "Модератор", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := st.CreateUser("viewer", "scrypt$x$y", "Без права", "#777777")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnsureAdminRole(super.ID, "super_admin", 0, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := st.EnsureAdminRole(moderator.ID, "moderator", AdminPermReports, super.ID, 0); err != nil {
		t.Fatal(err)
	}
	if err := st.EnsureAdminRole(viewer.ID, "moderator", AdminPermUsersView, super.ID, 0); err != nil {
		t.Fatal(err)
	}

	reportID, notices, err := st.CreateReportWithNotifications(reporter.ID, "user", viewer.ID, "abuse", "Описание нарушения")
	if err != nil {
		t.Fatal(err)
	}
	if reportID <= 0 || len(notices) != 2 {
		t.Fatalf("reportID=%d moderator notices=%d, want 2", reportID, len(notices))
	}
	for _, userID := range []int64{super.ID, moderator.ID} {
		items, err := st.ModerationNotifications(userID, 50)
		if err != nil || len(items) != 1 || items[0].Kind != "report_new" || items[0].ReportID != reportID {
			t.Fatalf("moderator %d notices=%+v err=%v", userID, items, err)
		}
	}
	items, err := st.ModerationNotifications(viewer.ID, 50)
	if err != nil || len(items) != 0 {
		t.Fatalf("unauthorized moderator received notices=%+v err=%v", items, err)
	}

	decision, err := st.ResolveReportWithNotification(reportID, moderator.ID, "resolved", "Проверили жалобу и приняли меры")
	if err != nil || decision == nil || decision.UserID != reporter.ID || decision.Kind != "report_decision" {
		t.Fatalf("decision=%+v err=%v", decision, err)
	}
	items, err = st.ModerationNotifications(reporter.ID, 50)
	if err != nil || len(items) != 1 || items[0].Kind != "report_decision" || items[0].Body != "Решение: Проверили жалобу и приняли меры" {
		t.Fatalf("reporter notices=%+v err=%v", items, err)
	}
	if _, err := st.ResolveReportWithNotification(reportID, moderator.ID, "rejected", "Повторное решение"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second resolution error=%v, want ErrNotFound", err)
	}
}
