package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/config"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/store"
)

type failingEntropyReader struct{ err error }

func (r failingEntropyReader) Read([]byte) (int, error) { return 0, r.err }

func TestRandomTokenFailsClosedWhenEntropySourceFails(t *testing.T) {
	token, err := randomTokenWithReader(failingEntropyReader{err: errors.New("entropy unavailable")}, 32)
	if err == nil || token != "" {
		t.Fatalf("randomTokenWithReader() = (%q, %v), want empty token and error", token, err)
	}
}

func TestRandomTokenUsesCryptographicEntropy(t *testing.T) {
	raw := make([]byte, 24)
	for i := range raw {
		raw[i] = byte(i + 1)
	}
	token, err := randomTokenWithReader(bytes.NewReader(raw), len(raw))
	if err != nil {
		t.Fatalf("randomTokenWithReader() error = %v", err)
	}
	if want := base64.RawURLEncoding.EncodeToString(raw); token != want {
		t.Fatalf("random token = %q, want encoding of supplied entropy %q", token, want)
	}
	if _, err := randomToken(32); err != nil {
		t.Fatalf("system cryptographic random source failed: %v", err)
	}
}

func mustJar(t *testing.T) *cookiejar.Jar {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return jar
}

type adminTestClient struct {
	t      *testing.T
	server *httptest.Server
	client *http.Client
	csrf   string
	store  *store.Store
	owner  *store.User
	app    *server
}

func newAdminTestClient(t *testing.T) *adminTestClient {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("password123")
	if err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUser("admin", hash, "Админ", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.EnableTotp(owner.ID, "JBSWY3DPEHPK3PXP", ""); err != nil {
		t.Fatal(err)
	}
	moderator, err := st.CreateUser("moder", hash, "Модератор", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("target", hash, "Цель", "#e5484d")
	if err != nil {
		t.Fatal(err)
	}
	_ = moderator.ID
	_ = target.ID
	app := &server{
		cfg:    config.Config{SuperAdminIDs: []int64{owner.ID}, DataDir: t.TempDir()},
		store:  st,
		secret: []byte("test-secret-0123456789"),
		limits: newLimiter(),
	}
	app.dummyHash, _ = auth.HashPassword("dummy-password")
	app.ensureSuperAdmins()
	server := httptest.NewServer(app.routes())
	t.Cleanup(server.Close)
	jar, _ := cookiejar.New(nil)
	return &adminTestClient{t: t, server: server, client: &http.Client{Jar: jar}, store: st, owner: owner, app: app}
}

func (c *adminTestClient) do(method, path string, body any, csrf bool) (*http.Response, map[string]any) {
	c.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, c.server.URL+path, reader)
	req.Header.Set("Content-Type", "application/json")
	if csrf {
		req.Header.Set("X-CSRF-Token", c.csrf)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	data := map[string]any{}
	raw, _ := io.ReadAll(resp.Body)
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &data)
	}
	return resp, data
}

func (c *adminTestClient) login(username string) {
	c.t.Helper()
	request := map[string]any{"username": username, "password": "password123"}
	if username == "admin" {
		code, err := totpCode("JBSWY3DPEHPK3PXP", uint64(time.Now().Unix()/30))
		if err != nil {
			c.t.Fatal(err)
		}
		request["totpCode"] = code
	}
	resp, body := c.do(http.MethodPost, "/api/admin/login", request, false)
	if resp.StatusCode != http.StatusOK {
		c.t.Fatalf("login %s: %d %v", username, resp.StatusCode, body)
	}
	c.csrf, _ = body["csrfToken"].(string)
	if c.csrf == "" {
		c.t.Fatal("csrf token missing")
	}
}

func TestBanRequestFailsClosedWhenTargetRoleLookupFails(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	moderator, err := st.CreateUser("role-check-moderator", "hash", "Moderator", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	target, err := st.CreateUser("role-check-target", "hash", "Target", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	otherDB, err := sql.Open("sqlite", "file:"+filepath.Join(dataDir, "sozvon.db")+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer otherDB.Close()
	if _, err := otherDB.Exec(`DROP TABLE admin_role_grants`); err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodPost, "/api/admin/users/"+strconv.FormatInt(target.ID, 10)+"/ban", strings.NewReader(`{"reason":"test reason"}`))
	request.Header.Set("Content-Type", "application/json")
	routeCtx := chi.NewRouteContext()
	routeCtx.URLParams.Add("id", strconv.FormatInt(target.ID, 10))
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeCtx))
	request = request.WithContext(contextWithAdmin(request, &adminSessionInfo{
		User: moderator,
		Role: &store.AdminRole{Role: "moderator", Permissions: store.AdminPermUsersBan},
	}))
	response := httptest.NewRecorder()
	(&server{store: st}).adminBan(response, request)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("ban request status=%d, want 500 when target-role lookup fails; body=%s", response.Code, response.Body.String())
	}
	approvals, err := st.AdminApprovals("open", 20)
	if err != nil || len(approvals) != 0 {
		t.Fatalf("role lookup failure created a ban approval: approvals=%+v err=%v", approvals, err)
	}
}

func TestAdminAuditRequiresPermissionAndScopesModeratorRows(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	moderator, err := st.CreateUser("audit-moderator", "hash", "Moderator", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUser("audit-other", "hash", "Other", "#12a594")
	if err != nil {
		t.Fatal(err)
	}
	app := &server{store: st, secret: []byte("test-audit-secret")}
	for _, entry := range []struct {
		actor  int64
		action string
	}{
		{moderator.ID, "own-action"},
		{other.ID, "other-action"},
	} {
		actor, err := st.UserByID(entry.actor)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req = req.WithContext(contextWithAdmin(req, &adminSessionInfo{User: actor, Role: &store.AdminRole{Role: "super_admin"}}))
		app.audit(req, entry.action, "user", other.ID, "", nil)
	}
	request := func(role *store.AdminRole) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/moderation/audit", nil)
		req = req.WithContext(contextWithAdmin(req, &adminSessionInfo{User: moderator, Role: role}))
		response := httptest.NewRecorder()
		app.adminAudit(response, req)
		return response
	}

	denied := request(&store.AdminRole{Role: "moderator", Permissions: store.AdminPermUsersView})
	if denied.Code != http.StatusForbidden {
		t.Fatalf("audit without audit permission status=%d, want 403", denied.Code)
	}
	if strings.Contains(denied.Body.String(), "own-action") || strings.Contains(denied.Body.String(), "other-action") {
		t.Fatalf("denied audit response leaked audit metadata: %s", denied.Body.String())
	}
	allowed := request(&store.AdminRole{Role: "moderator", Permissions: store.AdminPermAuditOwn})
	var result struct {
		Audit []store.AdminAudit `json:"audit"`
	}
	if err := json.Unmarshal(allowed.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if allowed.Code != http.StatusOK || len(result.Audit) != 1 || result.Audit[0].ActorID != moderator.ID {
		t.Fatalf("moderator audit status=%d rows=%+v, want only actor %d", allowed.Code, result.Audit, moderator.ID)
	}
	all := request(&store.AdminRole{Role: "super_admin", Permissions: 0})
	result.Audit = nil
	if err := json.Unmarshal(all.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if all.Code != http.StatusOK || len(result.Audit) != 2 {
		t.Fatalf("super-admin audit status=%d rows=%+v, want both actors", all.Code, result.Audit)
	}
}

func TestSuperAdminCannotLoginWithoutTwoFactor(t *testing.T) {
	c := newAdminTestClient(t)
	if err := c.store.DisableTotp(c.owner.ID); err != nil {
		t.Fatal(err)
	}
	resp, body := c.do(http.MethodPost, "/api/admin/login", map[string]any{"username": "admin", "password": "password123"}, false)
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(body["error"].(string), "двухфакторный вход") {
		t.Fatalf("login without 2FA: %d %v", resp.StatusCode, body)
	}
	if cookie := resp.Header.Get("Set-Cookie"); strings.Contains(cookie, adminCookieName+"=") {
		t.Fatalf("created admin session without 2FA: %q", cookie)
	}
}

func TestAdminLoginLocksAccountAfterFailedSecondFactor(t *testing.T) {
	c := newAdminTestClient(t)
	for attempt := 0; attempt < maxLoginFails; attempt++ {
		resp, _ := c.do(http.MethodPost, "/api/admin/login", map[string]any{
			"username": "admin", "password": "password123", "totpCode": "000000",
		}, false)
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("попытка неверного второго фактора %d: %d", attempt+1, resp.StatusCode)
		}
	}
	resp, _ := c.do(http.MethodPost, "/api/admin/login", map[string]any{
		"username": "admin", "password": "password123", "totpCode": "000000",
	}, false)
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("после лимита попыток вход не заблокирован: %d", resp.StatusCode)
	}
}

func TestExistingSuperAdminSessionIsRevokedWhenTwoFactorIsDisabled(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	if err := c.store.DisableTotp(c.owner.ID); err != nil {
		t.Fatal(err)
	}
	resp, body := c.do(http.MethodGet, "/api/admin/me", nil, false)
	if resp.StatusCode != http.StatusForbidden || !strings.Contains(body["error"].(string), "двухфакторный вход") {
		t.Fatalf("admin session without 2FA: %d %v", resp.StatusCode, body)
	}
}

func TestAdminPanelIsServedAndProtected(t *testing.T) {
	c := newAdminTestClient(t)
	resp, err := c.client.Get(c.server.URL + "/admin")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Header.Get("Content-Security-Policy"), "frame-ancestors") {
		t.Fatalf("admin page: %d %q", resp.StatusCode, resp.Header.Get("Content-Security-Policy"))
	}
	resp, _ = c.do(http.MethodGet, "/api/admin/users", nil, false)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous admin api: %d", resp.StatusCode)
	}
}

func TestModeratorCanRequestBanAndOnlySuperApproves(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	resp, body := c.do(http.MethodGet, "/api/admin/me", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("me: %d %v", resp.StatusCode, body)
	}
	if token, _ := body["csrfToken"].(string); token != "" {
		c.csrf = token
	}
	resp, body = c.do(http.MethodGet, "/api/admin/users", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("users: %d %v", resp.StatusCode, body)
	}
	users, _ := body["users"].([]any)
	if len(users) < 3 {
		t.Fatalf("users: %v", body)
	}
	var moderatorID, targetID int64
	for _, raw := range users {
		user, _ := raw.(map[string]any)
		if user["Username"] == "moder" {
			moderatorID = int64(user["ID"].(float64))
		}
		if user["Username"] == "target" {
			targetID = int64(user["ID"].(float64))
		}
	}
	resp, body = c.do(http.MethodPost, "/api/admin/roles", map[string]any{"userId": moderatorID, "role": "moderator", "reason": "test"}, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("grant: %d %v", resp.StatusCode, body)
	}
	if err := c.store.SetUserSuspended(targetID, moderatorID, 0, "blocked target test"); err != nil {
		t.Fatal(err)
	}
	resp, body = c.do(http.MethodPost, "/api/admin/roles", map[string]any{"userId": targetID, "role": "moderator", "reason": "blocked target"}, true)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("blocked account role grant: %d %v", resp.StatusCode, body)
	}
	if _, err := c.store.ActiveAdminRole(targetID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("blocked account received a role: %v", err)
	}
	if err := c.store.ClearUserSuspension(targetID, c.owner.ID, true); err != nil {
		t.Fatal(err)
	}

	moderator := &adminTestClient{t: t, server: c.server, client: &http.Client{Jar: mustJar(t)}}
	moderator.login("moder")
	resp, body = moderator.do(http.MethodPost, "/api/admin/users/"+strconv.FormatInt(targetID, 10)+"/ban", map[string]any{"reason": "нарушение правил"}, true)
	if resp.StatusCode != http.StatusAccepted || body["pending"] != true {
		t.Fatalf("moderator ban request: %d %v", resp.StatusCode, body)
	}
	approvalID := int64(body["approvalId"].(float64))

	// Модератор не может выдать роль.
	resp, _ = moderator.do(http.MethodPost, "/api/admin/roles", map[string]any{"userId": targetID, "role": "moderator"}, true)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("moderator grant role: %d", resp.StatusCode)
	}

	resp, body = c.do(http.MethodPost, "/api/admin/approvals/"+strconv.FormatInt(approvalID, 10)+"/approve", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("approve: %d %v", resp.StatusCode, body)
	}
	resp, body = c.do(http.MethodGet, "/api/admin/users?q=target", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("users after ban: %d", resp.StatusCode)
	}
	list, _ := body["users"].([]any)
	if len(list) == 0 {
		t.Fatal("target disappeared")
	}
	user := list[0].(map[string]any)
	if user["BannedAt"].(float64) == 0 {
		t.Fatalf("target not banned: %v", user)
	}
}

func TestAdminChannelPrivacyAndLastLogin(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	hub, err := c.store.CreateHub(c.owner.ID, "Приватный", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	resp, body := c.do(http.MethodPatch, "/api/admin/channels/hub/"+strconv.FormatInt(hub.ID, 10)+"/privacy", map[string]any{"privacy": "hidden", "reason": "тест"}, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("privacy: %d %v", resp.StatusCode, body)
	}
	resp, body = c.do(http.MethodGet, "/api/admin/channels?kind=hub", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("channels: %d", resp.StatusCode)
	}
	found := false
	for _, raw := range body["channels"].([]any) {
		item := raw.(map[string]any)
		if int64(item["ID"].(float64)) == hub.ID {
			found = true
			if item["Privacy"] != "hidden" {
				t.Fatalf("privacy: %v", item["Privacy"])
			}
		}
	}
	if !found {
		t.Fatal("hub not listed")
	}
}

func TestSuperAdminBanAndRestoreEmptyAccount(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	resp, body := c.do(http.MethodGet, "/api/admin/users?q=target", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("users: %d", resp.StatusCode)
	}
	list := body["users"].([]any)
	if len(list) != 1 {
		t.Fatalf("target: %v", body)
	}
	targetID := int64(list[0].(map[string]any)["ID"].(float64))
	resp, body = c.do(http.MethodPost, "/api/admin/users/"+strconv.FormatInt(targetID, 10)+"/ban", map[string]any{"reason": "тест"}, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ban: %d %v", resp.StatusCode, body)
	}
	user, err := c.store.UserByID(targetID)
	if err != nil || user.BannedAt == 0 || user.PasswordHash != "!" {
		t.Fatalf("banned: %+v %v", user, err)
	}
	resp, body = c.do(http.MethodPost, "/api/admin/users/"+strconv.FormatInt(targetID, 10)+"/unban", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("unban: %d %v", resp.StatusCode, body)
	}
	if body["temporaryPassword"] == "" {
		t.Fatal("temporary password missing")
	}
	user, err = c.store.UserByID(targetID)
	if err != nil || user.BannedAt != 0 || user.PasswordHash == "!" {
		t.Fatalf("restored: %+v %v", user, err)
	}
	if user.PublicKey != "" {
		t.Fatalf("public key restored: %q", user.PublicKey)
	}
}

func TestModeratorCannotLiftAdminSuspensionButCanLiftOwn(t *testing.T) {
	c := newAdminTestClient(t)
	target, err := c.store.UserByUsername("target")
	if err != nil {
		t.Fatal(err)
	}
	moderator, err := c.store.UserByUsername("moder")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.store.EnsureAdminRole(moderator.ID, "moderator", store.AdminPermAllModerator, c.owner.ID, 0); err != nil {
		t.Fatal(err)
	}
	if err := c.store.EnsureAdminRole(target.ID, "moderator", store.AdminPermAllModerator, c.owner.ID, 0); err != nil {
		t.Fatal(err)
	}
	if err := c.store.SetUserSuspended(target.ID, c.owner.ID, 0, "review required"); err != nil {
		t.Fatal(err)
	}

	moderatorClient := &adminTestClient{t: t, server: c.server, client: &http.Client{Jar: mustJar(t)}, store: c.store}
	moderatorClient.login("moder")
	resp, body := moderatorClient.do(http.MethodDelete, "/api/admin/users/"+strconv.FormatInt(target.ID, 10)+"/suspend", nil, true)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("moderator lifted another admin's suspension: status=%d body=%v", resp.StatusCode, body)
	}

	stillSuspended, err := c.store.UserByID(target.ID)
	if err != nil || stillSuspended.SuspendedAt == 0 || stillSuspended.SuspendedBy != c.owner.ID {
		t.Fatalf("denied request changed suspension: user=%+v err=%v", stillSuspended, err)
	}

	c.login("admin")
	resp, body = c.do(http.MethodDelete, "/api/admin/users/"+strconv.FormatInt(target.ID, 10)+"/suspend", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("super admin could not lift suspension: status=%d body=%v", resp.StatusCode, body)
	}

	ordinary, err := c.store.CreateUser("ordinary-suspended", "hash", "Ordinary", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.store.SetUserSuspended(ordinary.ID, moderator.ID, 0, "own action"); err != nil {
		t.Fatal(err)
	}
	resp, body = moderatorClient.do(http.MethodDelete, "/api/admin/users/"+strconv.FormatInt(ordinary.ID, 10)+"/suspend", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("moderator could not lift own ordinary-user suspension: status=%d body=%v", resp.StatusCode, body)
	}
}

func TestModeratorChannelDeleteNeedsSuperApproval(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	hub, err := c.store.CreateHub(c.owner.ID, "На удаление", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	resp, body := c.do(http.MethodGet, "/api/admin/users?q=moder", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("users: %d", resp.StatusCode)
	}
	moderID := int64(body["users"].([]any)[0].(map[string]any)["ID"].(float64))
	c.do(http.MethodPost, "/api/admin/roles", map[string]any{"userId": moderID, "role": "moderator", "reason": "test"}, true)
	moderator := &adminTestClient{t: t, server: c.server, client: &http.Client{Jar: mustJar(t)}}
	moderator.login("moder")
	resp, body = moderator.do(http.MethodDelete, "/api/admin/channels/hub/"+strconv.FormatInt(hub.ID, 10), map[string]any{"reason": "нарушение"}, true)
	if resp.StatusCode != http.StatusAccepted || body["pending"] != true {
		t.Fatalf("delete request: %d %v", resp.StatusCode, body)
	}
	approvalID := int64(body["approvalId"].(float64))
	resp, body = c.do(http.MethodPost, "/api/admin/approvals/"+strconv.FormatInt(approvalID, 10)+"/approve", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("approve: %d %v", resp.StatusCode, body)
	}
	if _, err := c.store.HubByID(hub.ID); err == nil {
		t.Fatal("hub still exists")
	}
}

func TestModerationApiUsesAppSession(t *testing.T) {
	c := newAdminTestClient(t)
	c.login("admin")
	// Выдаём модератора.
	resp, body := c.do(http.MethodGet, "/api/admin/users?q=moder", nil, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("users: %d", resp.StatusCode)
	}
	moderID := int64(body["users"].([]any)[0].(map[string]any)["ID"].(float64))
	c.do(http.MethodPost, "/api/admin/roles", map[string]any{"userId": moderID, "role": "moderator", "reason": "test"}, true)

	login := func(username string) string {
		req, _ := http.NewRequest(http.MethodPost, c.server.URL+"/api/login", bytes.NewReader([]byte(`{"username":"`+username+`","password":"password123"}`)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Client-Version", "3.8.3")
		res, err := c.client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var payload map[string]any
		_ = json.NewDecoder(res.Body).Decode(&payload)
		if res.StatusCode != http.StatusOK {
			t.Fatalf("app login %s: %d %v", username, res.StatusCode, payload)
		}
		return payload["token"].(string)
	}
	modToken := login("moder")
	req, _ := http.NewRequest(http.MethodGet, c.server.URL+"/api/moderation/me", nil)
	req.Header.Set("Authorization", "Bearer "+modToken)
	req.Header.Set("X-Client-Version", "3.8.3")
	res, err := c.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var me map[string]any
	_ = json.NewDecoder(res.Body).Decode(&me)
	if res.StatusCode != http.StatusOK || me["isSuper"] != false {
		t.Fatalf("moderation me: %d %v", res.StatusCode, me)
	}
}

func TestSuperAdminModerationApiRequiresTwoFactorEnrollment(t *testing.T) {
	c := newAdminTestClient(t)
	if err := c.store.DisableTotp(c.owner.ID); err != nil {
		t.Fatal(err)
	}
	loginReq, _ := http.NewRequest(http.MethodPost, c.server.URL+"/api/login", strings.NewReader(`{"username":"admin","password":"password123"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("X-Client-Version", "3.8.3")
	loginRes, err := c.client.Do(loginReq)
	if err != nil {
		t.Fatal(err)
	}
	defer loginRes.Body.Close()
	var loginPayload map[string]any
	if err := json.NewDecoder(loginRes.Body).Decode(&loginPayload); err != nil {
		t.Fatal(err)
	}
	if loginRes.StatusCode != http.StatusOK {
		t.Fatalf("ordinary app login should still allow access to account settings: %d %v", loginRes.StatusCode, loginPayload)
	}

	request, _ := http.NewRequest(http.MethodGet, c.server.URL+"/api/moderation/me", nil)
	request.Header.Set("Authorization", "Bearer "+loginPayload["token"].(string))
	response, err := c.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var payload map[string]any
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusForbidden || payload["needsTotp"] != true {
		t.Fatalf("super-admin moderation without TOTP should be denied with guidance: %d %v", response.StatusCode, payload)
	}
}

func TestReportNotificationLifecycleThroughAppAPI(t *testing.T) {
	c := newAdminTestClient(t)
	c.app.hub = realtime.NewHub()

	passwordHash, err := auth.HashPassword("report-password-123")
	if err != nil {
		t.Fatal(err)
	}
	reporter, err := c.store.CreateUser("reporter-flow", passwordHash, "Автор жалобы", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}

	appToken := func(username, totp string) string {
		t.Helper()
		payload := map[string]string{"username": username, "password": "password123"}
		if username == reporter.Username {
			payload["password"] = "report-password-123"
		}
		if totp != "" {
			payload["totpCode"] = totp
		}
		body, _ := json.Marshal(payload)
		request, _ := http.NewRequest(http.MethodPost, c.server.URL+"/api/login", bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-Client-Version", "3.8.7")
		response, err := c.client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var result map[string]any
		if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
			t.Fatal(err)
		}
		if response.StatusCode != http.StatusOK {
			t.Fatalf("app login %s: %d %v", username, response.StatusCode, result)
		}
		return result["token"].(string)
	}

	requestAs := func(method, route, token string, body any) (int, map[string]any) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			encoded, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(encoded)
		}
		request, _ := http.NewRequest(method, c.server.URL+route, reader)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set("X-Client-Version", "3.8.7")
		response, err := c.client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var result map[string]any
		if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
			t.Fatal(err)
		}
		return response.StatusCode, result
	}

	adminCode, err := totpCode("JBSWY3DPEHPK3PXP", uint64(time.Now().Unix()/30))
	if err != nil {
		t.Fatal(err)
	}
	adminToken := appToken("admin", adminCode)
	reporterToken := appToken(reporter.Username, "")

	status, created := requestAs(http.MethodPost, "/api/reports", reporterToken, map[string]any{
		"targetType": "user", "targetId": c.owner.ID, "category": "abuse", "reason": "Проверка полного цикла жалобы",
	})
	if status != http.StatusOK {
		t.Fatalf("create report: %d %v", status, created)
	}
	reportID := int64(created["id"].(float64))

	status, inbox := requestAs(http.MethodGet, "/api/moderation-notifications", adminToken, nil)
	if status != http.StatusOK || !containsModerationNotice(inbox["notifications"], "report_new", reportID) {
		t.Fatalf("moderator inbox misses new report notification: %d %v", status, inbox)
	}

	status, resolved := requestAs(http.MethodPost, "/api/moderation/reports/"+strconv.FormatInt(reportID, 10)+"/resolve", adminToken, map[string]string{
		"status": "resolved", "resolution": "Жалоба проверена, приняты меры",
	})
	if status != http.StatusOK {
		t.Fatalf("resolve report: %d %v", status, resolved)
	}

	status, feedback := requestAs(http.MethodGet, "/api/moderation-notifications", reporterToken, nil)
	if status != http.StatusOK || !containsModerationNotice(feedback["notifications"], "report_decision", reportID) {
		t.Fatalf("reporter inbox misses decision notification: %d %v", status, feedback)
	}
	items := feedback["notifications"].([]any)
	decision := items[0].(map[string]any)
	if !strings.Contains(decision["body"].(string), "Жалоба проверена") {
		t.Fatalf("reporter notification lacks resolution text: %v", decision)
	}

	status, read := requestAs(http.MethodPost, "/api/moderation-notifications/read", reporterToken, map[string]any{"ids": []int64{int64(decision["id"].(float64))}})
	if status != http.StatusOK || read["ok"] != true {
		t.Fatalf("mark decision notification read: %d %v", status, read)
	}
}

func containsModerationNotice(raw any, kind string, reportID int64) bool {
	items, ok := raw.([]any)
	if !ok {
		return false
	}
	for _, item := range items {
		notice, ok := item.(map[string]any)
		if ok && notice["kind"] == kind && int64(notice["reportId"].(float64)) == reportID {
			return true
		}
	}
	return false
}
