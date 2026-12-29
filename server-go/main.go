// Сервер «Созвона» на Go. Фаза 2: аккаунты, сессии, /me, билет WebSocket.
// Совместимость: тот же формат токенов и паролей, та же схема базы, те же ответы.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"sozvon/server/internal/auth"
	"sozvon/server/internal/config"
	"sozvon/server/internal/linkpreview"
	"sozvon/server/internal/livekit"
	"sozvon/server/internal/mail"
	"sozvon/server/internal/oauth"
	"sozvon/server/internal/realtime"
	"sozvon/server/internal/securefile"
	"sozvon/server/internal/store"
)

var colors = []string{"#e5484d", "#f76b15", "#ffc53d", "#30a46c", "#12a594", "#0090ff", "#6e56cf", "#d6409f"}

type server struct {
	cfg           config.Config
	store         *store.Store
	secret        []byte
	mu            sync.Mutex
	statusMu      sync.Mutex
	resetStartMu  sync.Mutex
	tickets       map[string]ticket
	hub           *realtime.Hub
	mail          *mail.Mailer
	push          *pushService
	preview       *linkpreview.Fetcher
	oauth         oauth.Options
	webOAuth      oauthState
	calls         *callManager
	voice         *voiceManager
	livekit       livekit.Options
	keySigningKey ed25519.PrivateKey
	limits        *limiter
	sovon         *sovonProvider

	weatherTransport http.RoundTripper
	// Фиктивный хеш для выравнивания времени входа: не даёт отличить
	// несуществующий логин от неверного пароля по скорости ответа.
	dummyHash string

	telegramToken       string
	telegramAPIBase     string
	telegramBotUsername string
	telegramBotMu       sync.RWMutex
}

func authRandomID() string { return auth.RandomID(16) }

func resolveListenAddr(configured, port string) string {
	if address := strings.TrimSpace(configured); address != "" {
		return address
	}
	return "127.0.0.1:" + port
}

type ticket struct {
	userID  int64
	sid     string
	expires time.Time
}

func (a *server) backfillKeyHistory() {
	if len(a.keySigningKey) == 0 {
		slog.Warn("подпись истории ключей недоступна; новые записи не будут создаваться до настройки UPDATE_SIGNING_KEY")
		return
	}
	unsigned, err := a.store.UnsignedKeyHistory()
	if err != nil {
		slog.Error("key history signature backfill query", "error", err)
	} else {
		for _, entry := range unsigned {
			signature := a.signKeyHistory(entry.EntryHash)
			if signature == "" {
				slog.Error("key history signature backfill stopped: signing key unavailable")
				break
			}
			if err := a.store.SetKeyHistorySignature(entry.ID, signature); err != nil {
				slog.Warn("key history signature backfill", "entry", entry.ID, "error", err)
			}
		}
	}
	users, err := a.store.UsersMissingKeyHistory()
	if err != nil {
		slog.Error("key history backfill query", "error", err)
		return
	}
	for _, user := range users {
		if err := a.store.RecordKeyHistory(user.ID, user.PublicKey, a.signKeyHistory); err != nil {
			slog.Warn("key history backfill", "user", user.ID, "error", err)
		}
	}
	if len(users) > 0 {
		slog.Info("история ключей создана для существующих ключей", "count", len(users))
	}
}

func loadKeySigningKey() (ed25519.PrivateKey, error) {
	configuredPath := strings.TrimSpace(os.Getenv("UPDATE_SIGNING_KEY"))
	path := configuredPath
	if path == "" {
		path = "/etc/sozvon-update-signing.key"
	}
	file, info, err := securefile.OpenRegular(path)
	if err != nil {
		if configuredPath == "" && errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, errors.Join(errors.New("read update signing key"), err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		_ = file.Close()
		return nil, errors.New("update signing key permissions must be owner-only")
	}
	data, readErr := io.ReadAll(io.LimitReader(file, 16*1024+1))
	closeErr := file.Close()
	if readErr != nil || closeErr != nil {
		return nil, errors.Join(errors.New("read update signing key"), readErr, closeErr)
	}
	if len(data) > 16*1024 {
		return nil, errors.New("update signing key file is too large")
	}
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, errors.New("update signing key is not a PKCS#8 PEM private key")
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, errors.Join(errors.New("parse update signing key"), err)
	}
	signingKey, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("update signing key is not Ed25519")
	}
	return signingKey, nil
}

func (a *server) signKeyHistory(entryHash string) string {
	if len(a.keySigningKey) == 0 {
		return ""
	}
	return base64.StdEncoding.EncodeToString(ed25519.Sign(a.keySigningKey, []byte(entryHash)))
}

func main() {
	cfg := config.Load()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	st, err := store.Open(cfg.DataDir)
	if err != nil {
		logger.Error("не удалось открыть базу", "error", err)
		os.Exit(1)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		logger.Error("не удалось применить миграции", "error", err)
		os.Exit(1)
	}
	applied, err := st.Applied()
	if err != nil {
		logger.Error("не удалось прочитать применённые миграции", "error", err)
		os.Exit(1)
	}
	logger.Info("миграции применены", "versions", applied)

	secret, err := auth.Secret(cfg.DataDir)
	if err != nil {
		logger.Error("не удалось получить секрет", "error", err)
		os.Exit(1)
	}

	allowPrivatePreview := config.E2EBuild && linkpreview.AllowPrivateForTests(os.Getenv("SOZVON_E2E"), os.Getenv("LINK_PREVIEW_ALLOW_PRIVATE"))
	keySigningKey, err := loadKeySigningKey()
	if err != nil {
		logger.Error("не удалось загрузить ключ подписи обновлений", "error", err)
		os.Exit(1)
	}
	app := &server{cfg: cfg, sovon: newSovonProvider(), store: st, secret: secret, tickets: map[string]ticket{}, hub: realtime.NewHub(), calls: newCallManager(), voice: newVoiceManager(), oauth: oauth.Options{ClientID: cfg.YandexClientID, ClientSecret: cfg.YandexClientSecret, TestBase: cfg.OAuthTestBase}, preview: linkpreview.New(allowPrivatePreview), mail: mail.New(mail.Options{Host: cfg.SMTPHost, Port: cfg.SMTPPort, User: cfg.SMTPUser, Pass: cfg.SMTPPass, From: cfg.SMTPFrom, TestFile: cfg.MailTestFile}), livekit: livekit.Options{URL: cfg.LiveKitURL, APIURL: cfg.LiveKitAPIURL, Key: cfg.LiveKitKey, Secret: cfg.LiveKitSecret, MinMembers: cfg.LiveKitMinMembers}, limits: newLimiter(), keySigningKey: keySigningKey}
	if push, err := newPushService(os.Getenv("FIREBASE_SERVICE_ACCOUNT")); err != nil {
		logger.Warn("FCM выключен", "error", err)
	} else if push != nil {
		app.push = push
		logger.Info("FCM включён", "project", push.projectID)
	}
	// Хеш для «пустой» проверки пароля (см. login): та же стоимость scrypt.
	app.dummyHash, err = auth.HashPassword(auth.RandomID(32))
	if err != nil {
		logger.Error("не удалось подготовить проверку пароля", "error", err)
		os.Exit(1)
	}
	app.backfillKeyHistory()
	app.ensureSuperAdmins()

	app.telegramToken = strings.TrimSpace(os.Getenv("TELEGRAM_BOT_TOKEN"))
	app.telegramAPIBase = strings.TrimSpace(os.Getenv("TELEGRAM_API_BASE"))
	if app.telegramAPIBase == "" {
		app.telegramAPIBase = "https://api.telegram.org"
	}

	router := app.routes()

	listenAddr := resolveListenAddr(os.Getenv("LISTEN_ADDR"), cfg.Port)
	httpServer := newHTTPServer(listenAddr, router, defaultRequestReadTimeout)
	// Напоминания о событиях: раз в полминуты, как в серверной логике
	go app.eventRemindersLoop()
	go app.accountPurgeLoop()
	if app.telegramToken != "" {
		go app.telegramBotLoop(context.Background())
	}
	go func() {
		logger.Info("сервер запущен", "addr", httpServer.Addr, "data", cfg.DataDir)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("сервер остановился", "error", err)
			os.Exit(1)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(ctx); err != nil {
		logger.Error("не удалось остановить сервер", "error", err)
	}
	logger.Info("сервер остановлен")
}

// routes — все маршруты сервера. Вынесено из main, чтобы проверять статику и API в тестах.
func (a *server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "private, no-store")
		}
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()")
		next.ServeHTTP(w, r)
	})
}

// appCORS разрешает только локальные origin оболочек приложения.
// Electron сериализует свой file:// origin отдельно от opaque origin "null".
// Оборачиваем весь chi router, чтобы OPTIONS не попадал в его 405 handler.
func (a *server) appCORS(next http.Handler) http.Handler {
	allowed := map[string]bool{
		"https://localhost":     true,
		"capacitor://localhost": true,
		"http://localhost":      true,
		"file://":               true,
		"file://localhost":      true,
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if allowed[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Client-Version, X-Device-Key")
			w.Header().Set("Access-Control-Max-Age", "600")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func requestRoute(r *http.Request) string {
	if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
		return rc.RoutePattern()
	}
	return "unmatched"
}

// logRequests — свой логгер вместо chi.Logger: не пишет query-строку,
// иначе одноразовые WS-билеты и токены оседают в журналах.
func (a *server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		if config.E2EBuild && os.Getenv("E2E_TRACE") == "1" {
			// E2E diagnostics only: identify a request stalled inside middleware or
			// a handler without recording query strings, headers, or credentials.
			slog.Info("http start", "method", r.Method, "path", r.URL.Path)
		}
		wrapped := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(wrapped, r)
		slog.Info("http",
			"method", r.Method,
			"route", requestRoute(r),
			"status", wrapped.Status(),
			"ms", time.Since(start).Milliseconds(),
			"ip", clientIP(r),
		)
	})
}

func (a *server) routes() http.Handler {
	router := chi.NewRouter()
	router.Use(middleware.RequestID, middleware.Recoverer, requestTimeout(30*time.Second, uploadReadTimeout), a.securityHeaders, a.logRequests)
	router.Get("/api/files/{id}/{name}", a.serveFile)
	router.Get("/api/avatars/{name}", a.serveMedia)
	router.Get("/api/banners/{name}", a.serveBanner)
	router.Get("/api/wallpapers/{name}", a.serveWallpaper)
	router.Get("/api/hubs/{id}/icon", a.serveHubIcon)
	router.Get("/ws", a.requireClientVersion(http.HandlerFunc(a.websocket)).ServeHTTP)
	router.Get("/admin", a.adminPage)
	router.Get("/admin/", a.adminPage)
	router.Get("/admin/app.js", a.adminJS)
	router.Get("/admin/app.css", a.adminCSS)
	router.Get("/appeal", a.appealPage)
	router.Get("/appeal/", a.appealPage)
	router.Get("/appeal/app.js", a.appealJS)

	router.Route("/api", func(r chi.Router) {
		r.Use(a.requireClientVersion)
		r.Get("/health", a.health)
		r.Get("/key-transparency/export", a.keyTransparencyExport)
		r.Get("/version", a.versionInfo)
		r.Get("/time", func(w http.ResponseWriter, r *http.Request) {
			// Часы сервера, а не компьютера: по ним клиент выбирает рассвет/день/закат/ночь
			writeJSON(w, http.StatusOK, map[string]any{"now": time.Now().UnixMilli()})
		})
		r.Post("/register/code", a.registerCode)
		r.Post("/register", a.register)
		r.Post("/phone/signup/start", a.phoneSignupStart)
		r.Post("/phone/signup/status", a.phoneSignupStatus)
		r.Post("/phone/signup/cancel", a.phoneSignupCancel)
		r.Post("/password/phone/start", a.passwordPhoneStart)
		r.Post("/password/phone/status", a.passwordPhoneStatus)
		r.Post("/password/phone/reset", a.passwordPhoneReset)
		r.Post("/login", a.login)
		r.Post("/password/code", a.passwordCode)
		r.Post("/password/reset", a.passwordReset)
		r.Get("/oauth/providers", a.oauthProviders)
		r.Get("/oauth/{provider}/url", a.oauthURL)
		r.Post("/oauth/{provider}", a.oauthAuth)
		r.Post("/signup/complete", a.signupComplete)
		r.Get("/oauth/{provider}/web", a.oauthWebStart)
		r.Get("/oauth/{provider}/callback", a.oauthWebCallback)
		r.Post("/oauth/web/exchange", a.oauthWebExchange)
		r.Post("/appeals", a.createAppeal)

		r.Post("/admin/login", a.adminLogin)
		r.Group(func(r chi.Router) {
			r.Use(a.adminAuth)
			r.Get("/admin/me", a.adminMe)
			r.Post("/admin/logout", a.adminLogout)
			r.Get("/admin/users", a.adminUsers)
			r.Get("/admin/channels", a.adminChannels)
			r.Get("/admin/roles", a.adminRolesList)
			r.Post("/admin/roles", a.adminGrantRole)
			r.Delete("/admin/roles/{id}", a.adminRevokeRole)
			r.Patch("/admin/channels/{kind}/{id}/privacy", a.adminSetPrivacy)
			r.Put("/admin/channels/{kind}/{id}/block", a.adminBlockChannel)
			r.Delete("/admin/channels/{kind}/{id}", a.adminDeleteChannel)
			r.Post("/admin/users/{id}/suspend", a.adminSuspend)
			r.Delete("/admin/users/{id}/suspend", a.adminUnsuspend)
			r.Post("/admin/users/{id}/ban", a.adminBan)
			r.Post("/admin/users/{id}/unban", a.adminUnban)
			r.Get("/admin/approvals", a.adminApprovals)
			r.Post("/admin/approvals/{id}/approve", a.adminApprove)
			r.Post("/admin/approvals/{id}/reject", a.adminReject)
			r.Get("/admin/audit", a.adminAudit)
			r.Get("/admin/reports", a.adminReports)
			r.Get("/admin/reports/{id}", a.adminReportByID)
			r.Post("/admin/reports/{id}/resolve", a.adminResolveReport)
			r.Get("/admin/appeals", a.adminAppeals)
			r.Post("/admin/appeals/{id}/resolve", a.adminResolveAppeal)
		})

		r.Group(func(r chi.Router) {
			r.Use(a.requireAuth)
			r.Get("/link-preview", a.linkPreview)
			r.Get("/me/security-events", a.securityEvents)
			r.Post("/reports", a.createReport)
			r.Get("/moderation-notifications", a.moderationNotifications)
			r.Post("/moderation-notifications/read", a.markModerationNotificationsRead)
			r.Post("/push/register", a.registerPushToken)
			r.Delete("/push/token", a.deletePushToken)
			r.Route("/moderation", func(mr chi.Router) {
				mr.Use(a.moderationAuth)
				mr.Get("/me", a.moderationMe)
				mr.Get("/users", a.adminUsers)
				mr.Get("/channels", a.adminChannels)
				mr.Get("/roles", a.adminRolesList)
				mr.Post("/roles", a.adminGrantRole)
				mr.Delete("/roles/{id}", a.adminRevokeRole)
				mr.Patch("/channels/{kind}/{id}/privacy", a.adminSetPrivacy)
				mr.Put("/channels/{kind}/{id}/block", a.adminBlockChannel)
				mr.Delete("/channels/{kind}/{id}", a.adminDeleteChannel)
				mr.Post("/users/{id}/suspend", a.adminSuspend)
				mr.Delete("/users/{id}/suspend", a.adminUnsuspend)
				mr.Post("/users/{id}/ban", a.adminBan)
				mr.Post("/users/{id}/unban", a.adminUnban)
				mr.Get("/approvals", a.adminApprovals)
				mr.Post("/approvals/{id}/approve", a.adminApprove)
				mr.Post("/approvals/{id}/reject", a.adminReject)
				mr.Get("/audit", a.adminAudit)
				mr.Get("/reports", a.adminReports)
				mr.Get("/reports/{id}", a.adminReportByID)
				mr.Post("/reports/{id}/resolve", a.adminResolveReport)
				mr.Get("/appeals", a.adminAppeals)
				mr.Post("/appeals/{id}/resolve", a.adminResolveAppeal)
			})
			r.Get("/users/{id}/key-history", a.keyHistory)
			r.Get("/users/{id}/prekey", a.getPrekey)
			r.Get("/users/{id}/prekeys", a.getDevicePrekeys)
			r.Put("/me/prekey", a.putPrekey)
			r.Get("/me/prekey/status", a.prekeyStatus)
			r.Get("/me", a.me)
			r.Patch("/me/privacy", a.updatePrivacy)
			r.Patch("/me", a.patchMe)
			r.Patch("/me/password", a.patchMe)
			r.Put("/me/status", a.setMyStatus)
			r.Put("/me/key", a.setMyKey)
			r.Post("/key-transfer", a.keyTransferPut)
			r.Get("/key-transfer/{id}", a.keyTransferGet)
			r.Post("/key-backup/read", a.keyBackupRead)
			r.Put("/key-backup", a.keyBackupPut)
			r.Post("/account/delete", a.accountDelete)
			r.Post("/me/phone/start", a.phoneLinkStart)
			r.Post("/me/phone/status", a.phoneLinkStatus)
			r.Post("/account/restore", a.accountRestore)
			r.Post("/me/email/code", a.emailCode)
			r.Put("/me/email", a.updateEmail)
			r.Delete("/me/identities/{provider}", a.unlinkIdentity)
			r.Delete("/me/email", a.updateEmail)
			r.Get("/messages/{peerId}", a.dmMessages)
			r.Get("/messages/{peerId}/pins", a.dmPins)
			r.Post("/messages/{peerId}", a.sendDM)
			r.Post("/messages/{peerId}/{id}/account-copy", a.addDMMessageAccountCopy)
			r.Patch("/messages/{peerId}/{id}", a.editDM)
			r.Delete("/messages/{peerId}/{id}", a.deleteDM)
			r.Get("/messages/{peerId}/{id}/reactions", a.dmReactions)
			r.Post("/messages/{peerId}/{id}/reactions", a.dmReactions)
			r.Put("/messages/{peerId}/{id}/pin", a.dmPin)
			r.Delete("/messages/{peerId}/{id}/pin", a.dmPin)
			r.Put("/me/game", a.setMyGame)
			r.Put("/me/avatar", a.uploadAvatar)
			r.Delete("/me/avatar", a.uploadAvatar)
			r.Put("/me/banner", a.uploadBanner)
			r.Delete("/me/banner", a.uploadBanner)
			r.Post("/ws-ticket", a.wsTicket)
			r.Get("/sessions", a.sessions)
			r.Delete("/sessions/current", a.deleteCurrentSession)
			r.Delete("/sessions/{id}", a.deleteSession)
			r.Post("/sessions/revoke-others", a.revokeOtherSessions)

			r.Post("/sovon", a.sovonChat)
			r.Get("/sovon/limits", a.sovonLimits)
			r.Post("/sovon/tour", a.claimSovonTour)
			r.Get("/sovon/preferences", a.sovonPreferences)
			r.Put("/sovon/preferences", a.sovonPreferences)
			r.Get("/sovon/history", a.sovonHistory)
			r.Post("/sovon/history", a.sovonHistory)
			r.Delete("/sovon/history", a.sovonHistory)
			r.Get("/contacts", a.contacts)
			r.Post("/contacts", a.addContact)
			r.Put("/contacts/{id}/theme", a.contactTheme)
			r.Put("/contacts/{id}/wallpaper", a.contactWallpaper)
			r.Delete("/contacts/{id}/wallpaper", a.contactWallpaper)
			r.Delete("/contacts/{id}", a.removeContact)
			r.Get("/friend-requests", a.friendRequests)
			r.Post("/friend-requests/{id}/accept", a.acceptFriendRequest)
			r.Delete("/friend-requests/{id}", a.declineFriendRequest)
			r.Get("/blocks", a.blocks)
			r.Post("/blocks", a.blockUser)
			r.Post("/blocks/{id}", a.blockUser)
			r.Delete("/blocks/{id}", a.unblockUser)

			r.Get("/hubs", a.hubs)
			r.Get("/me/hub-layout", a.hubLayout)
			r.Put("/me/hub-layout", a.hubLayout)
			r.Post("/hubs", a.createHub)
			r.Patch("/hubs/{id}", a.patchHub)
			r.Put("/hubs/{id}/icon", a.hubIcon)
			r.Delete("/hubs/{id}/icon", a.hubIcon)
			r.Put("/hubs/{id}/cover", a.hubCover)
			r.Delete("/hubs/{id}/cover", a.hubCover)
			r.Delete("/hubs/{id}", a.deleteHub)
			r.Get("/hub-invites", a.hubInvites)

			r.Get("/keys/{conv}", a.convKeys)
			r.Put("/keys/{conv}", a.convKeys)
			r.Post("/keys/{conv}", a.convKeys)
			r.Get("/rooms", a.rooms)
			r.Post("/rooms", a.createRoom)
			r.Put("/hubs/{id}/rooms/order", a.hubRoomsOrder)
			r.Patch("/rooms/{id}", a.patchRoom)
			r.Put("/rooms/{id}/background", a.roomBackground)
			r.Delete("/rooms/{id}/background", a.roomBackground)
			r.Get("/rooms/{id}/messages", a.roomMessages)
			r.Post("/rooms/{id}/messages", a.sendRoomMessage)
			r.Post("/rooms/{id}/messages/{messageId}/account-copy", a.roomMessageAccountCopy)
			r.Get("/rooms/{id}/messages/{messageId}/thread", a.threadMessages)
			r.Get("/rooms/{id}/pins", a.roomPinsList)
			r.Post("/rooms/{id}/events", a.roomEventCreate)
			r.Put("/events/{eventId}/response", a.roomEventResponse)
			r.Patch("/events/{eventId}", a.roomEventPatch)
			r.Delete("/events/{eventId}", a.roomEventDelete)
			r.Post("/events/{eventId}/finish", a.roomEventFinish)
			r.Post("/rooms/{id}/timeouts", a.roomTimeouts)
			r.Delete("/rooms/{id}/timeouts/{userId}", a.roomTimeouts)
			r.Post("/rooms/{id}/disconnect", a.disconnectMember)
			r.Delete("/rooms/{id}/voice/{userId}", a.voiceKick)
			r.Put("/rooms/{id}/messages/{messageId}/pin", a.roomPin)
			r.Delete("/rooms/{id}/messages/{messageId}/pin", a.roomPin)
			r.Patch("/rooms/{id}/messages/{messageId}", a.roomEditMessage)
			r.Delete("/rooms/{id}/messages/{messageId}", a.roomDeleteMessage)
			r.Get("/rooms/{id}/messages/{messageId}/reactions", a.roomMessageReactions)
			r.Post("/rooms/{id}/messages/{messageId}/reactions", a.roomMessageReactions)
			r.Post("/hubs/{id}/members", a.hubAddMembers)
			r.Post("/hubs/{id}/groups", a.hubGroups)
			r.Patch("/hubs/{id}/groups/{groupId}", a.hubGroup)
			r.Delete("/hubs/{id}/groups/{groupId}", a.hubGroup)
			r.Put("/hubs/{id}/sovon", a.setAssistant)
			r.Post("/hubs/{id}/sovon/music", a.authorizeMusic)
			r.Put("/hubs/{id}/members/{userId}/music-perms", a.musicPermissions)
			r.Get("/hubs/{id}/music", a.musicLibrary)
			r.Post("/hubs/{id}/music", a.musicLibrary)
			r.Delete("/hubs/{id}/music/{list}", a.musicLibrary)
			r.Post("/hubs/{id}/music/{list}", a.musicLibrary)
			r.Put("/hubs/{id}/music/{list}/links", a.musicLibrary)
			r.Put("/hubs/{id}/music/import", a.musicLibrary)
			r.Get("/hubs/{id}/music/{list}/{track}", a.musicLibrary)
			r.Delete("/hubs/{id}/music/{list}/{track}", a.musicLibrary)
			r.Post("/hubs/{id}/packs", a.hubPack)
			r.Get("/hubs/{id}/packs/{pack}", a.hubPack)
			r.Delete("/hubs/{id}/packs/{pack}", a.hubPack)
			r.Put("/hubs/{id}/emojis/{name}", a.hubEmoji)
			r.Delete("/hubs/{id}/emojis/{name}", a.hubEmoji)
			r.Post("/hubs/{id}/invites", a.hubInvite)
			r.Post("/hub-invites/{id}/accept", a.acceptHubInvite)
			r.Delete("/hub-invites/{id}", a.declineHubInvite)
			r.Delete("/hubs/{id}/members/{userId}", a.hubMember)
			r.Put("/hubs/{id}/members/{userId}/manager", a.hubMemberManager)
			r.Put("/hubs/{id}/members/{userId}/nickname", a.hubMemberNickname)
			r.Delete("/hubs/{id}/members/{userId}/nickname", a.hubMemberNickname)
			r.Put("/hubs/{id}/members/{userId}/role", a.hubMemberRole)
			r.Post("/hubs/{id}/bans", a.hubBan)
			r.Delete("/hubs/{id}/bans/{userId}", a.hubBan)
			r.Post("/hubs/{id}/roles", a.hubRole)
			r.Patch("/hubs/{id}/roles/{roleId}", a.hubRole)
			r.Delete("/hubs/{id}/roles/{roleId}", a.hubRole)
			r.Delete("/rooms/{id}", a.roomDelete)
			r.Post("/rooms/{id}/bans", a.roomBans)
			r.Delete("/rooms/{id}/bans/{userId}", a.roomBans)
			r.Post("/rooms/{id}/members", a.addRoomMember)
			r.Delete("/rooms/{id}/members/{userId}", a.roomMembers)
			r.Put("/rooms/{id}/members/{userId}/role", a.roomRole)
			r.Post("/rooms/{id}/roles", a.roomRoles)
			r.Patch("/rooms/{id}/roles/{roleId}", a.roomRoles)
			r.Delete("/rooms/{id}/roles/{roleId}", a.roomRoles)
			r.Post("/read", a.readConv)
			r.Post("/rooms/{id}/read", a.markRoomRead)
			r.Get("/unread", a.unread)
			r.Get("/ice", a.ice)
			r.Post("/me/2fa/setup", a.totpSetup)
			r.Post("/me/2fa/enable", a.totpEnable)
			r.Post("/me/2fa/disable", a.totpDisable)
			r.Post("/uploads", a.upload)
		})
	})
	// Веб-клиент раздаётся из WEB_DIR.
	fileServer := a.staticHandler()
	router.NotFound(func(w http.ResponseWriter, r *http.Request) {
		// Неизвестный API — JSON-ошибка, как в Node; остальное — файлы клиента
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			fail(http.StatusNotFound, "Не найдено").write(w)
			return
		}
		if fileServer != nil {
			fileServer.ServeHTTP(w, r)
			return
		}
		http.NotFound(w, r)
	})
	return a.appCORS(router)
}

var webVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)

// setup.sh serves client/renderer directly from a checkout. Only use that
// client's version, never the API's advertised desktop update.
func checkoutRelease(dir string) string {
	dir = filepath.Clean(dir)
	if filepath.Base(dir) != "renderer" || filepath.Base(filepath.Dir(dir)) != "client" {
		return ""
	}
	var pkg struct{ Name, Version string }
	data, err := os.ReadFile(filepath.Join(filepath.Dir(dir), "package.json"))
	if err != nil || json.Unmarshal(data, &pkg) != nil || pkg.Name != "sozvon" || !webVersion.MatchString(pkg.Version) {
		return ""
	}
	return "v" + pkg.Version + "\n"
}

// Registry entries on Windows and MIME databases on minimal Linux installs
// vary. Serve the renderer with the same types on every supported host.
var rendererTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".wasm":  "application/wasm",
	".woff2": "font/woff2",
	".svg":   "image/svg+xml",
	".webp":  "image/webp",
	".wav":   "audio/wav",
}

func publicRendererFile(name string) bool {
	switch name {
	case ".release", "UNICODE-LICENSE.txt", "studio/LICENSE", "vendor/hash-wasm.LICENSE", "vendor/LICENSE-livekit-client", "vendor/README.md", "vendor/noise/LICENSE":
		return true
	}
	if !filepath.IsLocal(name) || strings.ContainsAny(name, "\\:") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if part == "" || strings.HasPrefix(part, ".") {
			return false
		}
	}
	switch filepath.Ext(name) {
	case ".jpg", ".png", ".gif", ".jpeg", ".ico":
		return true
	}
	return rendererTypes[filepath.Ext(name)] != ""
}

// staticHandler — раздача веб-клиента из WEB_DIR (если каталог задан и существует).
func (a *server) staticHandler() http.Handler {
	dir := a.cfg.WebDir
	if dir == "" {
		return nil
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return nil
	}
	fallback := checkoutRelease(dir)
	// WEB_DIR may be switched atomically between releases. Open the active
	// tree per request and serve regular files only, never directory listings.
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/.release" {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				w.Header().Set("Allow", "GET, HEAD")
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			}
			if _, err := os.Lstat(filepath.Join(dir, ".release")); os.IsNotExist(err) {
				if fallback == "" {
					http.NotFound(w, r)
				} else if r.Method == http.MethodGet {
					_, _ = w.Write([]byte(fallback))
				}
				return
			}
		}
		// The renderer reuses asset URLs across releases. Revalidate cached
		// files on reload, including scripts loaded by workers.
		if r.URL.Path != "/.release" {
			w.Header().Set("Cache-Control", "no-cache")
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		if !publicRendererFile(name) {
			http.NotFound(w, r)
			return
		}
		file, err := os.OpenInRoot(dir, name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		if contentType := rendererTypes[filepath.Ext(name)]; contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		http.ServeContent(w, r, name, info.ModTime(), file)
	})
}

// ---------- ответы ----------

type apiError struct {
	status int
	body   map[string]any
}

func fail(status int, message string) *apiError {
	return &apiError{status: status, body: map[string]any{"error": message}}
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (e *apiError) write(w http.ResponseWriter) { writeJSON(w, e.status, e.body) }
func (e *apiError) Error() string {
	if message, ok := e.body["error"].(string); ok {
		return message
	}
	return "api error"
}

func decode(r *http.Request, target any) error {
	return decodeLimit(r, target, 16<<10)
}

func decodeLimit(r *http.Request, target any, maxBytes int64) error {
	decoder := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxBytes))
	return decoder.Decode(target)
}

// ---------- форма пользователя как в Node (toSelf) ----------

type identityJSON struct {
	Provider string `json:"provider"`
	Email    string `json:"email"`
}

type privacyJSON struct {
	Typing         bool   `json:"typing"`
	ReadReceipts   bool   `json:"readReceipts"`
	GameActivity   bool   `json:"gameActivity"`
	FriendRequests bool   `json:"friendRequests"`
	InvitePolicy   string `json:"invitePolicy"`
}

type selfJSON struct {
	ID             int64          `json:"id"`
	Username       string         `json:"username"`
	DisplayName    string         `json:"displayName"`
	AvatarColor    string         `json:"avatarColor"`
	AvatarURL      *string        `json:"avatarUrl"`
	Bio            string         `json:"bio"`
	BannerColor    *string        `json:"bannerColor"`
	BannerURL      *string        `json:"bannerUrl"`
	Game           *string        `json:"game"`
	NameColor      *string        `json:"nameColor"`
	MemberSince    int64          `json:"memberSince"`
	PublicKey      *string        `json:"publicKey"`
	Email          *string        `json:"email"`
	Status         string         `json:"status"`
	HasPassword    bool           `json:"hasPassword"`
	TwoFactor      bool           `json:"twoFactor"`
	Identities     []identityJSON `json:"identities"`
	Privacy        privacyJSON    `json:"privacy"`
	DeletedAt      int64          `json:"deletedAt"`
	HasPhone       bool           `json:"hasPhone"`
	AtomicKeySetup bool           `json:"atomicKeySetup"`
}

func optional(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func (a *server) self(user *store.User) (selfJSON, error) {
	// email показываем так же, как Node: показной адрес важнее настоящего
	email := user.EmailShown
	if email == "" {
		email = user.Email
	}
	body := selfJSON{
		ID:             user.ID,
		DeletedAt:      user.DeletedAt,
		HasPhone:       user.PhoneHMAC != "",
		AtomicKeySetup: true,
		Username:       user.Username,
		DisplayName:    user.DisplayName,
		AvatarColor:    safeHexColor(user.AvatarColor, "#555555"),
		Bio:            user.Bio,
		MemberSince:    user.CreatedAt,
		Status:         user.Status,
		HasPassword:    user.PasswordHash != "",
		TwoFactor:      user.TotpSecret != "",
		Email:          optional(email),
		PublicKey:      optional(user.PublicKey),
		Game:           optional(user.Game),
		Privacy: privacyJSON{
			Typing:         user.PrivacyTyping,
			ReadReceipts:   user.PrivacyRead,
			GameActivity:   user.PrivacyGame,
			FriendRequests: user.FriendRequests,
			InvitePolicy:   user.InvitePolicy,
		},
	}
	if user.Avatar != "" {
		url := "/api/avatars/" + user.Avatar + ".webp"
		body.AvatarURL = &url
	}
	if user.Banner != "" {
		// /api/banners supports both current avatar-directory WebP IDs and
		// legacy Node banner files kept in the banners directory.
		url := "/api/banners/" + user.Banner
		body.BannerURL = &url
	}
	if isHexColor(user.NameColor) {
		nameColor := user.NameColor
		body.NameColor = &nameColor
	}
	if isHexColor(user.BannerColor) {
		color := user.BannerColor
		body.BannerColor = &color
	}
	identities, err := a.store.IdentitiesOf(user.ID)
	if err != nil {
		return body, err
	}
	body.Identities = make([]identityJSON, 0, len(identities))
	for _, item := range identities {
		body.Identities = append(body.Identities, identityJSON{Provider: item.Provider, Email: item.Email})
	}
	return body, nil
}

func (a *server) currentSelf(userID int64) (selfJSON, error) {
	user, err := a.store.UserByID(userID)
	if err != nil {
		return selfJSON{}, err
	}
	return a.self(user)
}

// ---------- вход и регистрация ----------

func (a *server) openSession(user *store.User, r *http.Request) (string, error) {
	token, _, err := a.startSession(user, r, false, nil)
	return token, err
}

func (a *server) startSession(user *store.User, r *http.Request, includeBackup bool, identity *store.LoginIdentity) (string, *store.KeyBackup, error) {
	sid := auth.RandomID(16)
	device := auth.DeviceNameWithVersion(r.UserAgent(), r.Header.Get("X-Client-Version"))
	keyHash := ""
	if key := strings.TrimSpace(r.Header.Get("X-Device-Key")); key != "" {
		keyHash = auth.HashDeviceKey(key)
	}
	backup, err := a.store.CreateLoginSession(sid, user, device, keyHash, includeBackup, identity)
	if err != nil {
		return "", nil, err
	}
	_ = a.store.SetSessionIPHash(sid, a.adminIPHash(r))
	_ = a.store.MarkLogin(user.ID)
	return auth.SignToken(a.secret, user.ID, sid), backup, nil
}

func (a *server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"app":            "sozvon",
		"inviteRequired": a.cfg.InviteCode != "",
		"emailCodes":     a.mail != nil && a.mail.Enabled(),
		"phoneAuth":      a.getTelegramBotUsername() != "",
		"latestVersion":  a.cfg.LatestClientVersion,
		"minClient":      a.versionPolicy().MinClient,
		"updateUrl":      a.cfg.ClientUpdateURL,
	})
}

func (a *server) register(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "register") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	var body registerBody
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	// Приглашение проверяем тем же правилом, что Node
	if a.cfg.InviteCode != "" && strings.TrimSpace(body.InviteCode) != a.cfg.InviteCode {
		fail(http.StatusForbidden, "Неверный код приглашения. Спросите его у владельца сервера").write(w)
		return
	}
	if a.blacklistBlocked(r, body.Username, body.Email, "") {
		fail(http.StatusForbidden, "Регистрация недоступна").write(w)
		return
	}
	if body.Email != "" {
		a.registerByEmail(w, r, body)
		return
	}
	username := auth.NormalizeUsername(body.Username)
	displayName := strings.TrimSpace(body.DisplayName)
	if displayName == "" {
		displayName = username
	}
	if !auth.ValidUsername(username) {
		fail(http.StatusBadRequest, "Логин: от 1 до 32 символов, без HTML-знаков; пробелы и кириллица разрешены").write(w)
		return
	}
	if !auth.ValidPassword(body.Password) {
		fail(http.StatusBadRequest, "Пароль должен быть от 8 до 128 символов").write(w)
		return
	}
	if !auth.ValidDisplayName(displayName) {
		fail(http.StatusBadRequest, "Имя должно быть от 1 до 32 символов").write(w)
		return
	}
	if _, err := a.store.UserByUsername(username); err == nil {
		fail(http.StatusConflict, "Этот логин уже занят").write(w)
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	user, err := a.store.CreateUser(username, hash, displayName, colors[time.Now().UnixNano()%int64(len(colors))])
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	token, err := a.openSession(user, r)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	self, err := a.self(user)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "user": self})
}

func (a *server) login(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !a.authLimit(r, "login") {
		fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
		return
	}
	var body struct {
		Username         string `json:"username"`
		Password         string `json:"password"`
		TotpCode         string `json:"totpCode"`
		IncludeKeyBackup bool   `json:"includeKeyBackup"`
		ExpectedUserID   int64  `json:"expectedUserId"`
	}
	if err := decode(r, &body); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	user, err := a.loginUser(body.Username)
	login := loginLimitKey(user, body.Username)
	if err == nil && user.BannedAt != 0 {
		appeal := "/appeal"
		if base := strings.TrimRight(a.cfg.PublicURL, "/"); base != "" {
			appeal = base + "/appeal"
		}
		fail(http.StatusForbidden, "Аккаунт забанен. Апелляция: "+appeal).write(w)
		return
	}
	if err == nil && user.SuspendedAt != 0 {
		fail(http.StatusForbidden, "Аккаунт временно заморожен").write(w)
		return
	}
	if err == nil && a.loginLocked(login) {
		fail(http.StatusTooManyRequests, "Слишком много неудачных попыток. Попробуйте через 15 минут или восстановите пароль").write(w)
		return
	}
	if err != nil {
		// Тратим столько же времени, сколько на реальную проверку пароля:
		// иначе по скорости ответа можно перебирать существующие логины.
		_ = auth.VerifyPassword(body.Password, a.dummyHash)
		a.loginFailed(login)
		fail(http.StatusUnauthorized, "Неверная почта, логин или пароль").write(w)
		return
	}
	if !auth.VerifyPassword(body.Password, userPasswordHash(user)) {
		a.loginFailed(login)
		fail(http.StatusUnauthorized, "Неверная почта, логин или пароль").write(w)
		return
	}
	if user.TotpSecret != "" && body.TotpCode == "" {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":    "Введите код из приложения-аутентификатора",
			"needTotp": true,
		})
		return
	}
	if !a.secondFactorOK(user, body.TotpCode) {
		// Неверный второй фактор — тоже неудачная попытка входа:
		// иначе TOTP можно перебирать, а счётчик обнуляется до проверки кода.
		a.loginFailed(login)
		fail(http.StatusUnauthorized, "Неверный код").write(w)
		return
	}
	if body.ExpectedUserID != 0 && body.ExpectedUserID != user.ID {
		fail(http.StatusConflict, "Данные аккаунта изменились. Войдите заново").write(w)
		return
	}
	a.loginSucceeded(login)
	includeBackup := body.IncludeKeyBackup && user.DeletedAt == 0 && !keyBackupClientTooOld(r) &&
		a.authLimit(r, "key-backup") && a.userLimit(user.ID, "key-backup-read", 10, time.Minute)
	token, backup, err := a.startSession(user, r, includeBackup, nil)
	if errors.Is(err, store.ErrCredentialsChanged) {
		fail(http.StatusConflict, "Данные аккаунта изменились. Войдите снова").write(w)
		return
	}
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	self, err := a.self(user)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	response := map[string]any{"token": token, "user": self}
	if backup != nil {
		response["keyBackup"] = keyBackupResponse(backup, false, true)
	}
	writeJSON(w, http.StatusOK, response)
}

// Use one failure counter for all sign-in methods on the same account.
func loginLimitKey(user *store.User, input string) string {
	if user != nil {
		return "account:" + itoa(user.ID)
	}
	return "unknown:" + auth.NormalizeUsername(input)
}

func userPasswordHash(user *store.User) string {
	if user == nil {
		return ""
	}
	return user.PasswordHash
}

// ---------- защищённые маршруты ----------

type contextKey string

const userKey contextKey = "user"
const sessionKey contextKey = "session"

func (a *server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tracePrekey := config.E2EBuild && os.Getenv("E2E_TRACE") == "1" && strings.HasSuffix(r.URL.Path, "/prekeys")
		if tracePrekey {
			slog.Info("e2e prekeys auth start")
		}
		header := r.Header.Get("Authorization")
		token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
		payload, err := auth.ReadToken(a.secret, token)
		if err != nil || payload.SID == "" {
			fail(http.StatusUnauthorized, "Требуется вход").write(w)
			return
		}
		if tracePrekey {
			slog.Info("e2e prekeys session lookup start")
		}
		session, err := a.store.SessionByID(payload.SID)
		if err != nil || session.UserID != payload.UID {
			fail(http.StatusUnauthorized, "Сессия недействительна").write(w)
			return
		}
		if tracePrekey {
			slog.Info("e2e prekeys session lookup done")
		}
		deviceKey := strings.TrimSpace(r.Header.Get("X-Device-Key"))
		if session.DeviceKeyHash != "" {
			if !auth.CheckDeviceKey(session.DeviceKeyHash, deviceKey) {
				fail(http.StatusUnauthorized, "Сессия привязана к другому устройству").write(w)
				return
			}
		} else if deviceKey != "" {
			// Привязываем legacy-сессию только один раз. При конкурентном запросе
			// другого устройства сравниваем с ключом, который записался первым.
			bound, err := a.store.BindSessionDeviceKey(session.ID, auth.HashDeviceKey(deviceKey))
			if err != nil {
				fail(http.StatusServiceUnavailable, "Не удалось проверить привязку устройства. Повторите запрос.").write(w)
				return
			}
			if !auth.CheckDeviceKey(bound, deviceKey) {
				fail(http.StatusUnauthorized, "Сессия привязана к другому устройству").write(w)
				return
			}
			session.DeviceKeyHash = bound
		}
		if tracePrekey {
			slog.Info("e2e prekeys auth user lookup start")
		}
		user, err := a.store.UserByID(session.UserID)
		if err != nil {
			fail(http.StatusUnauthorized, "Требуется вход").write(w)
			return
		}
		if tracePrekey {
			slog.Info("e2e prekeys auth user lookup done")
		}
		if user.BannedAt != 0 {
			fail(http.StatusForbidden, "Аккаунт забанен").write(w)
			return
		}
		if user.SuspendedAt != 0 {
			fail(http.StatusForbidden, "Аккаунт временно заморожен").write(w)
			return
		}
		if user.DeletedAt != 0 && !(r.Method == http.MethodGet && r.URL.Path == "/api/me") &&
			!(r.Method == http.MethodPost && r.URL.Path == "/api/account/restore") &&
			!(r.Method == http.MethodDelete && r.URL.Path == "/api/sessions/current") {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"error": "Аккаунт удаляется. Восстановите его или дождитесь окончания срока", "deletedAt": user.DeletedAt,
			})
			return
		}
		if time.Now().UnixMilli()-session.LastSeen > 5*60*1000 {
			_ = a.store.TouchSession(session.ID)
		}
		// Старая сессия должна показывать текущую версию приложения, а не ту,
		// с которой когда-то выполнялся вход.
		device := auth.DeviceNameWithVersion(r.UserAgent(), r.Header.Get("X-Client-Version"))
		if device != "" && device != session.Device {
			if err := a.store.SetSessionDevice(session.ID, device); err == nil {
				session.Device = device
			}
		}
		ctx := context.WithValue(r.Context(), userKey, user)
		ctx = context.WithValue(ctx, sessionKey, session)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (a *server) me(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	self, err := a.self(user)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, self)
}

func (a *server) patchMe(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	var request struct {
		DisplayName     *string        `json:"displayName"`
		AvatarColor     *string        `json:"avatarColor"`
		Bio             *string        `json:"bio"`
		BannerColor     *string        `json:"bannerColor"`
		NameColor       *string        `json:"nameColor"`
		NewPassword     string         `json:"newPassword"`
		KeyBackup       *keyBackupBody `json:"keyBackup"`
		PublicKey       string         `json:"publicKey"`
		TotpCode        string         `json:"totpCode"`
		CurrentPassword string         `json:"currentPassword"`
	}
	if err := decodeLimit(r, &request, 40<<10); err != nil {
		fail(http.StatusBadRequest, "Неверный формат запроса").write(w)
		return
	}
	if request.DisplayName != nil {
		name := strings.TrimSpace(*request.DisplayName)
		if len([]rune(name)) < 1 || len([]rune(name)) > 32 {
			fail(http.StatusBadRequest, "Имя — от 1 до 32 символов").write(w)
			return
		}
		request.DisplayName = &name
	}
	if request.AvatarColor != nil && !isHexColor(*request.AvatarColor) {
		fail(http.StatusBadRequest, "Неверный цвет аватара").write(w)
		return
	}
	if request.BannerColor != nil && *request.BannerColor != "" && !isHexColor(*request.BannerColor) {
		fail(http.StatusBadRequest, "Неверный цвет баннера").write(w)
		return
	}
	if request.NameColor != nil && *request.NameColor != "" && !isHexColor(*request.NameColor) {
		fail(http.StatusBadRequest, "Неверный цвет имени").write(w)
		return
	}
	atomicChange := strings.HasSuffix(r.URL.Path, "/me/password")
	if atomicChange && request.NewPassword == "" {
		fail(http.StatusBadRequest, "Введите новый пароль").write(w)
		return
	}
	if request.NewPassword != "" {
		if !a.userLimit(user.ID, "password-change", 10, time.Minute) {
			fail(http.StatusTooManyRequests, "Слишком много попыток, подождите минуту").write(w)
			return
		}
		if user.PasswordHash != "" && !auth.VerifyPassword(request.CurrentPassword, user.PasswordHash) {
			fail(http.StatusBadRequest, "Текущий пароль указан неверно").write(w)
			return
		}
		if !auth.ValidPassword(request.NewPassword) {
			fail(http.StatusBadRequest, "Пароль должен быть от 8 до 128 символов").write(w)
			return
		}
		var backup *store.KeyBackup
		if atomicChange || request.KeyBackup != nil {
			if request.PublicKey != user.PublicKey || (user.PublicKey != "") != (request.KeyBackup != nil) {
				fail(http.StatusConflict, "Сначала восстановите ключ переписки на этом устройстве").write(w)
				return
			}
			if request.KeyBackup != nil {
				if !request.KeyBackup.valid(w) {
					return
				}
				backup = request.KeyBackup.stored()
			}
		}
		if !a.confirmKeyChange(w, user, request.TotpCode) {
			return
		}
		hash, err := auth.HashPassword(request.NewPassword)
		if err != nil {
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		current := ""
		if session, ok := r.Context().Value(sessionKey).(*store.Session); ok && session != nil {
			current = session.ID
		}
		if err := a.store.ChangePasswordAndRevokeOtherSessions(user, current, hash, backup); err != nil {
			if err == store.ErrCredentialsChanged || err == store.ErrNotFound {
				fail(http.StatusConflict, "Данные аккаунта изменились. Войдите заново").write(w)
				return
			}
			fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
			return
		}
		// Сессии уже отозваны в транзакции смены пароля; закрываем их живые сокеты.
		a.hub.CloseOtherSessions(user.ID, current)
	}
	if err := a.store.UpdateProfile(user.ID, request.DisplayName, request.AvatarColor, request.Bio, request.BannerColor, request.NameColor); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	fresh, err := a.store.UserByID(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Как notifyProfile в Node: новый профиль уходит друзьям, соседям по каналам и себе
	event := map[string]any{"type": "user:updated", "user": a.publicUser(fresh)}
	if ids, err := a.store.RelatedUserIDs(fresh.ID); err == nil {
		for _, id := range ids {
			a.hub.Send(id, event)
		}
	}
	a.hub.Send(fresh.ID, event)
	self, err := a.self(fresh)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	writeJSON(w, http.StatusOK, self)
}

func (a *server) wsTicket(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	session := r.Context().Value(sessionKey).(*store.Session)
	value := auth.RandomID(24)
	now := time.Now()
	a.mu.Lock()
	for key, item := range a.tickets {
		if item.expires.Before(now) {
			delete(a.tickets, key)
		}
	}
	a.tickets[value] = ticket{userID: user.ID, sid: session.ID, expires: now.Add(30 * time.Second)}
	a.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ticket": value})
}

func (a *server) sessions(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	session := r.Context().Value(sessionKey).(*store.Session)
	list, err := a.store.SessionsOf(user.ID)
	if err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	body := make([]map[string]any, 0, len(list))
	for _, item := range list {
		body = append(body, map[string]any{
			"id":        item.ID,
			"device":    item.Device,
			"createdAt": item.CreatedAt,
			"lastSeen":  item.LastSeen,
			"current":   item.ID == session.ID,
		})
	}
	writeJSON(w, http.StatusOK, body)
}

func (a *server) deleteCurrentSession(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	session, ok := r.Context().Value(sessionKey).(*store.Session)
	if !ok || session == nil || session.UserID != user.ID || session.ID == "" {
		fail(http.StatusUnauthorized, "Войдите заново").write(w)
		return
	}
	a.endSession(w, user.ID, session.ID)
}

func (a *server) deleteSession(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	id := chi.URLParam(r, "id")
	session, err := a.store.SessionByID(id)
	if err != nil || session.UserID != user.ID {
		fail(http.StatusNotFound, "Устройство не найдено").write(w)
		return
	}
	a.endSession(w, user.ID, id)
}

func (a *server) endSession(w http.ResponseWriter, userID int64, id string) {
	if err := a.store.DeleteSession(id); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	// Живое соединение устройства закрываем сразу
	a.hub.CloseSession(userID, id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *server) revokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	session, ok := r.Context().Value(sessionKey).(*store.Session)
	if !ok || session == nil || session.ID == "" || session.CreatedAt <= 0 {
		fail(http.StatusForbidden, "Не удалось проверить время входа на этом устройстве. Обновите список устройств и попробуйте снова.").write(w)
		return
	}
	const minimumAge = 24 * time.Hour
	if time.Since(time.UnixMilli(session.CreatedAt)) < minimumAge {
		fail(http.StatusForbidden, "Нельзя завершить другие сессии в течение 24 часов после входа на этом устройстве. Попробуйте позже.").write(w)
		return
	}
	current := session.ID
	if err := a.store.DeleteOtherSessions(user.ID, current); err != nil {
		fail(http.StatusInternalServerError, "Внутренняя ошибка сервера").write(w)
		return
	}
	a.hub.CloseOtherSessions(user.ID, current)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

var _ = sql.ErrNoRows
