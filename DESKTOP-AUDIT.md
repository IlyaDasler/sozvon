# Desktop UI audit — 2026-11-13

> **Historical baseline:** the initial “Что проверено / Не проверено” section below records the audit state on 2026-11-13. It is retained as history; dated follow-ups later in this file supersede it for current status. See the latest dated entries and the open runtime/deployment limitations there.

## Clean-profile cross-device history runtime — 2026-11-23

- Re-ran `e2e-multidevice` against a disposable Go API bound only to `127.0.0.1`, using a temporary SQLite database, temporary Ed25519 signing key, and isolated Electron profiles. A clean second desktop device restored DM and room history, then sent a reply that appeared on the first device. The full scenario passed.
- The shared E2E helper now accepts `SOZVON_E2E_SERVER`, so the standard runner can target an explicit disposable local API instead of being hard-wired to port 3000. The test API was stopped after the run. No production server, installed app, release, or mobile source was changed.

## Current desktop security gates — 2026-11-23 (repeat)

- Rechecked current `main`: `npm audit --audit-level=low` reports 0 vulnerabilities; desktop Go `go test ./...`, `go vet ./...`, and `govulncheck ./...` pass with no known vulnerabilities. The `govulncheck` executable is not installed, so it was run from the official Go module.
- The full desktop client test suite passes 198/198. These source and integration gates do not cover real WGC/DXGI screen capture, macOS updater runtime, or production edge parity; those remain environment/deployment checks rather than closed audit items.

## Desktop presence and notification E2E — 2026-11-23

- The `e2e-status` scenario initially failed because it expected personal-message notifications in the bell. Current product logic intentionally keeps DM unread counts on the contact row and excludes DMs from the bell center to avoid duplicates. Updated the stale E2E assertions to match that existing contract; no product behavior was changed.
- The complete scenario now passes on a disposable loopback API: online/DND/idle/invisible presentation, auto-idle and return, contact unread count and read clearing, bell separation, back/forward navigation, transient network retry, missed-call handling under DND, and persisted notification settings. The local API was stopped after the run.
- GitHub read-only CI check: at the time of the check, local `main` was 93 commits ahead of `origin/main`, so this unpushed audit head had no hosted status checks. The remote `origin/main` revision had only the scheduled key-transparency witness run associated with it; local client/API test and security gates are the available evidence for this working tree. No push was made.

## Account-wide desktop presence runtime — 2026-11-23

- Extended the clean-profile `e2e-multidevice` run to hold two simultaneous desktop sessions for one account. A manual idle event on one device leaves the account online while the other is active; the account switches to idle only after both are idle; activity on either device restores online. Explicit DND remains visible and is not overwritten by the other device's auto-presence events.
- The full multi-device scenario passed against a fresh loopback API/database, including the pre-existing history restore, cross-device DM/room decryption, and reply checks. The local API was stopped; no mobile source, production data, version, or release was touched.

## Production edge read-only recheck — 2026-11-23 (latest)

- Unauthenticated `/api/health` returned 200 and still reports `latestVersion=3.8.7`. `OPTIONS /api/me` from `https://localhost` returns 204 but omits `X-Device-Key`; health responses contain duplicate `nosniff`/`no-referrer`, and duplicate `X-Frame-Options: SAMEORIGIN, DENY`. The preflight response currently has `SAMEORIGIN` only.
- Desktop Go middleware and the VPS Caddy template in this checkout emit the canonical `X-Device-Key` CORS allowlist and `DENY`/`nosniff`/`no-referrer` headers. This remains a live edge deployment mismatch; no authenticated request, production write, deployment, or release was performed. Desktop's packaged renderer is `file:` and its current direct API path was not shown to depend on the Capacitor preflight allowlist.

## macOS updater signature-failure rollback — 2026-11-23

- Source review found both custom macOS swap paths could mishandle ad-hoc signing failure after moving the old app aside: the regular path ignored the signing result, while the privileged path exited with the old bundle stranded as `.old`. Both now verify the resulting code signature and restore/reopen the previous app if signing or verification fails.
- Corrected `docs/macos-signing.md`: Squirrel.Mac's signature-matched updater is unavailable without an Apple certificate, but Sozvon's custom verified updater still works and re-prompts macOS permissions after replacement. `hardenedRuntime: false` remains deliberate until the Apple signing/notarization secrets are configured; the CI workflow conditionally uses the signed path when present.
- Added regression coverage for both generated swap scripts. `node --test test/mac-update.test.js` passes 9/9; `node --check mac-update.js` and `git diff --check` pass. Real macOS signing, replacement and permission behavior remain unverified on this Windows host; no build, install, release or deployment was performed.

## Desktop gates after updater fix — 2026-11-23

- Full desktop client suite passes 199/199. `npm audit --audit-level=low` reports 0 vulnerabilities; Go `test ./...` and `vet ./...` pass. These checks include the updater rollback regression but do not replace the still-open macOS runtime, Windows native screen-capture, or live production-edge checks above.

## Desktop notification click read-state — 2026-11-23

- A system-tray notification click marked its durable moderation record read on the server, but left the matching desktop notification unread locally; the bell badge could remain stale until the user opened the notification center. The OS notification click now marks the exact local item read before routing, while preserving the server read request.
- Added an isolated renderer regression covering the local badge and durable `/moderation-notifications/read` call. Focused test passes; full client suite passes 200/200; `node --check renderer/notifications.js` and `git diff --check` pass. No desktop window was focused or modified.
- Added an API integration test for the full report lifecycle: app-session login, report creation, moderator inbox delivery, report resolution, reporter feedback, and marking that feedback read. Focused and full Go test suites pass; `go vet ./...` passes. Test data uses a disposable in-memory test server/store.

## Windows native screen-capture input hardening — 2026-11-23

- The trusted renderer forwarded the screen mode into the native addon without validating it. An invalid `fps: 0` reached integer division in the capture loop and could terminate the main process; arbitrary dimensions could also request oversized textures. The main-process bridge now accepts only the three screen modes offered by the UI, and the addon independently enforces safe dimensions/frame-rate bounds before starting its worker.
- Fixed the monitor-name UTF-8 conversion to allocate space for Win32's terminating NUL before resizing the returned string, avoiding a write at the string's logical boundary.
- Added invalid-mode regressions; `screen-size` tests pass 5/5. The Windows native addon rebuilt successfully with MSVC/node-gyp. A real WGC/DXGI capture session remains unverified because the game owns the foreground and prior isolated capture was denied; no UI interaction was performed.

## Noise-suppression E2E hang and console noise — 2026-11-23

- Reproduced `e2e-noise` stalling before any result: its offline Web Audio context was never resumed, so `MediaStreamTrackProcessor.read()` could wait forever. The test now explicitly starts the context, fails with a 15-second frame timeout, and allows autoplay in this isolated Electron test window.
- The standalone test renderer also emitted Electron errors for absent main-process IPC handlers (`app:version`, update status, theme, games, and device key). Added inert E2E-only responses; these do not read or mutate a user profile. The test now forces an isolated per-run workspace profile/cache because this host denies writes to both AppData and OS temp paths.
- A follow-up runner pass exposed a flaky assertion comparing peak amplitudes from separate fake-microphone tracks. The second track remained audible (0.205 peak against a 0.01 silence floor), so the test now checks an absolute audible floor after toggling instead of requiring the virtual device to reproduce the first track's peak. The standard `run-e2e.js e2e-noise` passed three consecutive runs (noise suppression, voice preservation, stereo, live input, and toggle recovery); no missing-handler or cache errors appeared. No production code, installed app, release, or mobile source was changed.

## Electron async safeStorage migration — 2026-11-23

- Replaced all production synchronous `safeStorage` calls and the renderer's synchronous vault/device-key IPC with async Electron IPC. Session bootstrap, token refresh, upload/API device headers, identity/ratchet persistence, and legacy identity loading now await the secure-storage operations.
- Existing ciphertext remains readable through Electron's async API. When Electron reports `shouldReEncrypt`, the decrypted value is re-encrypted and atomically replaces the old ciphertext. Legacy plaintext secrets are removed only after encryption succeeds; on a decrypt/availability error the original record remains intact and login/E2EE setup fails closed.
- Device-key corruption no longer silently creates and persists a replacement key. E2EE startup also propagates unavailable/corrupt local identity errors instead of treating them as a new account, preventing accidental loss of access to existing encrypted history.
- A disposable local Go API and isolated Electron profiles pass `e2e-vault`, `e2e-e2ee`, and `e2e-sessions`. The E2E run exposed an async upload race in encrypted attachments; the encrypted uploader now awaits the device-key header before consuming its upload handle. A malformed saved session now leaves ciphertext intact and returns to sign-in with an explanation rather than an unhandled rejection.
- Device-key read failures now stop API and upload requests before network access instead of silently omitting `X-Device-Key` and masquerading as an unbound/legacy session. A focused regression test asserts that fetch is never called when the OS-backed key cannot be read.
- A further concurrency review found that parallel first requests could race while generating the desktop device key. Initialization is now single-flight; concurrent IPC requests share the same promise, and corruption still preserves the original encrypted file. Added concurrency/corrupt-ciphertext regressions; full client suite passes 195/195.
- Added async storage rotation/failure tests and updated the identity-vault and session migration fixtures. Full suite: 192/192; lint and changed-file syntax checks pass. No build, version bump, release, or deployment was performed.
- Security recheck on the same source: `npm audit --audit-level=low` reports 0 vulnerabilities; Go `test`, `vet`, and `govulncheck` pass with no known vulnerabilities. The standalone `govulncheck` binary was absent, so it was run from the official Go module with `go run ...@latest` and did not change the repository.

## Electron runtime patch update — 2026-11-23

- The app declared `^45.0.0`, but its lockfile installed Electron `45.0.0`. Electron's official release dashboard shows `45.4.1` as the newest 45.x patch and documents support for the latest three stable major lines; the 45.4.1 release includes backported Chromium/ANGLE/FFmpeg/V8 fixes. Updated the declared minimum and lockfile to `^45.4.1` / `45.4.1` for the 3.9 work branch.
- Client tests pass 198/198 and `npm audit --audit-level=low` reports 0 vulnerabilities. Electron's binary downloaded successfully, but launching it directly with `--version` exits `0x80000003` without stderr, matching this host's previously recorded Electron runtime failure; app/E2E runtime validation against the new patch remains unverified. No installer, release, version bump, or production change was made.
- Sources: [Electron release policy](https://www.electronjs.org/docs/latest/tutorial/electron-timelines), [Electron 45.4.1 release](https://github.com/electron/electron/releases/tag/v45.4.1).

## Launcher-pipe EPIPE regression review — 2026-11-19

- Rechecked the main-process logging path against both reported Windows dialogs (`Socket_write`, `Writable.write`, and Electron `console.warn/error`). `main.js` installs guards on stdout/stderr before loading feature modules; synchronous `EPIPE` from console writes is swallowed, while other console exceptions still surface. Asynchronous stream `EPIPE` has an error listener, so it does not become an uncaught exception dialog.
- The focused regression suite exercises a closed stream, Electron-style console `EPIPE`, preservation of non-`EPIPE` failures, and file-based logging without stderr. The full client suite passes 180/180 on current `main`.
- No new code change was justified by this source review. The dialogs cannot be reproduced against the installed 3.8.7 binary because its source is older than the guarded `main` snapshot; verifying the fix in a newly packaged 3.9 candidate is intentionally deferred until the user asks for a build. No release or installed app was changed.

## Device-session runtime check and loopback CSP — 2026-11-19

- A disposable local Go API and isolated Electron profiles now pass `e2e-sessions`: the UI lists both installations, revoking the second terminates that live session, and changing the password preserves the current session. The test had been invalid because it logged in twice with the same device key; it now creates a genuinely separate second device. The E2E runner stores disposable Electron profiles in a workspace-local directory (removed after each run), avoiding Windows `EPERM` writes under `%TEMP%` while keeping them isolated from the user's installed profile.
- The runtime surfaced invalid CSP `http://[::1]:*` / `ws://[::1]:*` sources. Chromium ignores literal IPv6 CSP hosts, so these entries produced console errors and did not permit IPv6 loopback as intended. Development HTTP `http://[::1]` is now normalized to `http://localhost` and the invalid entries were removed; HTTPS/WSS policy and the existing HTTP loopback restrictions remain in force. Unit coverage checks this normalization and that no invalid IPv6 source remains.
- Verification: desktop client tests 180/180, lint passes, focused `e2e-sessions` passes against a new temporary Go database, and `git diff --check` passes. E2E logs still show Electron safeStorage deprecation warnings; these are not EPIPE dialogs and are not suppressed. No installer, version bump, release, or production change was made.

## E2EE backup recovery safety follow-up — 2026-11-19

- Found a state mutation ordering issue in desktop key recovery: decrypting a server backup imported it into the active identity vault before the recovery policy checked that its public key matched the account's server-published key. The policy could correctly block a mismatched backup while the local key had already been replaced.
- Backup decryption now creates a worker-local candidate and returns only its public key plus an opaque candidate token. The renderer accepts and persists the candidate only after the recovery policy chooses it; rejected candidates are discarded. The private key remains inside the identity worker throughout.
- Added regressions proving backup inspection does not replace the active key, rejection leaves the original key intact, and explicit acceptance still restores history. Desktop client suite: 179/179; Go tests and vet pass; `npm audit --audit-level=low` reports zero vulnerabilities; JS syntax and `git diff --check` pass.
- This fixes the source-level unsafe replacement path. The handoff's user-specific “backup found but did not open” report still needs the affected client version and redacted `main.log` to confirm whether the particular account failure has the same cause. No secrets, release, installer, or production data were accessed or changed.

## Super-admin TOTP enforcement in in-app moderation — 2026-11-19

- Found that the separate web admin API required super admins to enroll TOTP, while the app's `/moderation` API only checked the role. A super admin with TOTP disabled could therefore use a normal app session to access the same elevated moderation actions that the web admin correctly blocked.
- The moderation middleware now denies super-admin access until TOTP is enabled and returns actionable guidance; the desktop renderer surfaces that message instead of silently hiding the admin section. Ordinary moderators keep the existing app-session flow.
- Added an API regression that logs in through the regular app session with a super-admin account after disabling TOTP and confirms `/moderation/me` is denied with `needsTotp`. The client also has a regression proving the desktop UI explains why the moderation tab is hidden. Go tests/vet and desktop client tests (180/180) pass. The installed app and production API were not changed; no release was built.

## Session deduplication ordering — 2026-11-19

- Found that migration `030_session_device_dedup.sql` kept `MAX(id)` for each device key even though session IDs are random; that can select an older session and delete the most recently used one during upgrade.
- Added migration 031 to retain the row with greatest `last_seen`, then `created_at`, using the random ID only as a stable tie-breaker. Regression coverage also confirms unkeyed legacy sessions remain untouched. Go tests and vet pass.
- Production already records migration 030 as applied, and the lost rows cannot be reconstructed by a later migration. Migration 031 is only staged in source; no production DB or service was changed.

## Current desktop + mobile security recheck — 2026-11-15

- Rechecked the separate desktop `main` and mobile `mobile-stage3` source trees on 2026-11-15. Desktop client tests pass 100/100; mobile client tests pass 126/126. `npm audit --audit-level=info` reports zero advisories across both dependency trees.
- Both Go backend trees pass `go test ./...`, `go vet ./...`, and `govulncheck ./...` with no known vulnerabilities (latest rerun: 2026-11-15).
- The desktop Electron review covers sandbox/context isolation, navigation and popup restrictions, sender-scoped PiP IPC, permission origin and main-frame validation, HTTPS-only remote API transport, protected session persistence, and CSP. The Android review covers the Capacitor-only native bridge, disabled cleartext/backup, debug-only WebView inspection, and PKCE-bound OAuth code exchange.
- This source and automated-test review does not include a dynamic penetration test, live VPS/proxy/TLS inspection, real provider login, Firebase cloud configuration, or an unlocked-device permission test. See the mobile `SECURITY-AUDIT.md` for the combined findings and remaining risks.

## Phone identity status contract — 2026-11-15

- Desktop previously treated an omitted `/me.hasPhone` field as `false` and offered a new phone link. It now distinguishes confirmed linked, confirmed unlinked, and status unavailable; the unavailable state disables linking until the server reports a reliable value. Legacy phone fields remain recognized without displaying the number.
- Re-run against the current 3.6.7 checkout: `e2e-phone-link` and `e2e-layout` pass against a disposable local Go API; desktop `npm test` 100/100, `npm audit` 0 advisories, `go test ./...`, and `go vet ./...` pass. The local API used a new temporary SQLite directory and has been stopped. No production profile or Telegram contact was used.
- The installed desktop binary remains 3.6.6 while the current source package is 3.6.7; multiple 3.6.6 processes were already running, so no process was stopped or upgraded in this audit. Unsigned installer 3.6.7 was built locally and `app.asar` was checked for the new status contract; the installer was not run or published.

Ветка: `main` в отдельном worktree `sozvon-desktop`. Ветка `mobile-stage3` не изменялась.

## Security follow-up — 2026-11-15

- Gitleaks 8.30.1 scanned all local Git refs/history: findings were the standard Firebase client API key and a historical E2E password literal in shared client files. The test now generates a random password per run and uses localhost by default. The Firebase key is public project identification by Firebase design; cloud-side API restrictions, Rules, and App Check were not verifiable without Firebase project access. The old test value remains in Git history and was not rewritten.
- Shared E2E harness now blocks remote API targets unless `SOZVON_ALLOW_REMOTE_E2E=1`; tests cover localhost, IPv4/IPv6 loopback, malformed/remote targets, and opt-in.
- Mitigated six moderate `minimatch` DoS advisories in the Electron packaging tree with an override to `minimatch@11.0.6`, keeping `electron-builder@26.18.0`. Clean install, full `npm audit` (0 advisories), desktop `npm test` (91/91), and Windows `electron-builder --win --x64 --dir` packaging all pass.
- Desktop main-window navigation previously trusted every `file:` URL. It now permits only the packaged `renderer/index.html`; attempts to navigate to other local files are cancelled. External HTTP(S)/mailto handling remains through the existing explicit allowlist.
- Added unit coverage for the trusted page with query/fragment, other local files, traversal targets, remote/unsupported schemes, and malformed URLs. Desktop `npm test`: 87/87.
- Presence data from the selected server is now normalized against a fixed enum before it is used in profile markup/classes or realtime updates; payload-like unknown values fall back safely. Desktop `npm test`: 88/88.
- Desktop runtime dependency audit (`npm audit --omit=dev`): 0 advisories. The prior full-audit result of six moderate build-time advisories is resolved by the tested override recorded above.
- No packaged desktop build or live OAuth/session flow was exercised in this follow-up; this was a source-level navigation policy fix with unit tests.

## Что проверено

- Auth/landing: 1020×700.
- Основной экран «Друзья»: 1020×700, 900×620, 820×600 (минимальный размер окна).
- Настройки: профиль, оформление, звук/видео; темы light/dark/glass.
- Модалка «Свой цвет»: 1020×700 и 820×600.
- `scripts/e2e-layout.js`: 17/17 проверок геометрии прошли.
- `scripts/e2e-buttons.js`: друзья, личный чат, каналы/комнаты — 0 проблем; настройки упираются в тестовый обход, который сам открывает color-modal и не закрывает его. Вручную проверено: кнопки «Отмена»/«Готово» кликабельны, модалка закрывается.
- `npm test`: 78/78.

## Найдено и исправлено

### P2: контраст подписи в окне «Свой цвет»

Для средних тонов (например `#12A594`) подпись была белой: контраст ≈3.1:1 при требовании 4.5:1.
Исправлено: `readableText()` считает относительную яркость WCAG и выбирает тёмный/светлый текст по контрасту.
Проверка на живом окне:

```text
фон rgb(18, 165, 148)
текст rgb(17, 19, 26)
```

## Наблюдения без правок

- На ширине 820 заголовок «Друзья» переносится на две строки; переполнения и обрезки нет. Это адаптивное поведение, не дефект.
- На 1020 ширина вкладок на 4 px больше контейнера; текст не обрезан, доступна горизонтальная прокрутка. P3.
- e2e-buttons показывает 369 «blocked» после открытия color-modal — это артефакт обхода (он не закрывает вложенную модалку), а не блокировка интерфейса.

## Не проверено

- Звонки/трансляция с реальными устройствами (E2E использует fake media).
- Все 17 разделов настроек вручную, кроме профиля/оформления/звука.
- Полный прогон e2e-наборов, кроме layout и buttons.

Закрытых P0/P1 в проверенной области нет.
# Security follow-up — 2026-11-15

- Renderer `innerHTML`/`insertAdjacentHTML` sinks reviewed: dynamic status markup is driven by the validated status whitelist; popup and call-control SVGs come from fixed local definitions. No untrusted text interpolation was found in the desktop executable renderer templates during this pass.
- Desktop client tests pass 91/91; full and runtime `npm audit` report zero vulnerabilities. The mobile renderer sink finding and fix are documented in the mobile repository's `SECURITY-AUDIT.md`.
- Static review only; no live server, cloud project, or penetration testing was performed.

## Packaged artifact verification — 2026-11-15

- Ran the repository's `npm run dist` Windows x64 release packaging path (`electron-builder --win --x64 --publish never`) after the navigation/permission/presence security changes. The unsigned installer `client/dist/Sozvon-Setup-3.6.5.exe` was built locally; the package integrity gate passed and found all 100 required files, including `app-update.yml` and unpacked native modules.
- No install, publication, or release upload was performed. The standalone `--dir` check is not a valid updater-metadata gate because that target omits installer update metadata; the supported `dist` target is the verified release packaging path.

## Telegram phone-auth hardening in desktop main — 2026-11-15

- Compared the desktop `main` server implementation with the mobile server checkout. Found missing private-chat checks for Telegram `/start` and contact updates, no per-account limit on starting phone-link attempts, and password mutation before Telegram confirmation for OAuth-only accounts.
- Added private-chat and sender/chat identity validation, a 3-per-minute phone-link limit, an IP limit for phone-reset completion, deferred password application until Telegram confirms the link, periodic cleanup of expired/used phone-signup rows, and mutex-protected bot username access.
- Added regressions for group-chat claim attempts, pending password behavior, account rate limit, and phone-reset IP rate limit. The focused regressions pass; full `go test ./...`, `go vet ./...`, and `govulncheck ./...` pass. `git diff --check` is clean (only Git LF/CRLF normalization notices).
- The desktop Windows installer was built with the normal `npm run dist` path and its integrity check found all 100 required files. It was not installed, uploaded, signed, or published. These server-source changes have not been deployed to the VPS.
- Mobile source was not changed in this follow-up. The production unauthenticated health endpoint reports phone authentication enabled, but the authenticated owner profile's phone binding remains unverified; no production account data was accessed or changed.

## API boundary follow-up — 2026-11-15

- Added desktop server regression coverage for its 16 KiB JSON body cap and security response headers (`nosniff`, frame denial, referrer policy, HSTS). Both focused tests pass. The mobile server checkout separately tests the same body cap and additionally rejects arbitrary foreign CORS origins while allowing the Capacitor origin.
- Source review confirmed authenticated upload handling and a 25 MiB cap, HMAC-signed expiring file URLs, and WebSocket frame/rate limits. Current desktop and mobile clients request a one-time `/ws-ticket` and connect with that ticket.
- Both current desktop and mobile clients use `/api/ws-ticket`. The Go WebSocket handlers now reject JWTs passed in the query and accept only short-lived, single-use tickets. Proxy access-log retention still needs deployment-side review.
- These source-level checks do not substitute for a live VPS/proxy configuration review or dynamic penetration test.

## Link-preview SSRF follow-up — 2026-11-15

- Added a per-user limit of 30 link-preview requests/minute to constrain outbound fetch volume. A regression test reproduced the missing limit (31st request was still handled as invalid input) and now passes after the guard.
- The URL validator rejects embedded userinfo to prevent forwarding URL-provided credentials to preview targets. Tests cover userinfo and malformed/unsupported/overlong URLs, local/reserved IPv4 and IPv6 classification, and refusing loopback connections before dialing.
- `linkpreview` tests, full desktop Go tests, and `go vet ./...` pass; desktop `govulncheck` reports no known vulnerabilities. The matching mobile checkout implementation and tests also pass.

## Security scanner recheck — 2026-11-15

- Full `npm audit --json`: 0 vulnerabilities (19 production dependencies; 286 total resolved dependency entries).
- `govulncheck ./...`: no known vulnerabilities found in the desktop Go server source tree.
- The same checks passed in the separate mobile checkout. No VPS or production account was accessed or modified.

## `/me` private cache policy — 2026-11-15

- `/api/me` now sends `Cache-Control: private, no-store`, protecting profile/account-state fields and avoiding stale account status. Regression coverage and full Go tests pass.
- This checkout change is not deployed to production; no VPS or account was accessed.

## Electron navigation parity recheck — 2026-11-15

- Compared the two checkouts. The desktop `main` checkout already rejects all top-level navigation except its exact packaged `renderer/index.html`; the mobile-stage3 checkout had retained a broader `file:` exception. The same exact-file policy is now present in mobile-stage3's Electron host, with 3 regression tests passing and a successful Windows `win-unpacked` package containing the helper module.
- The Android build does not use Electron `main.js`; Android's native/WebView boundary remains separately restricted to the narrow Capacitor `NativeUi` plugin.

## PiP least-privilege bridge — 2026-11-15

- Replaced the shared full preload in the floating PiP window with `preload-pip.js`, limited to close/frame/title subscriptions. PiP can no longer invoke OAuth, clipboard, vault, screen-capture, updater, or main-window methods.
- Main process now verifies IPC sender identity: only the app window opens PiP/sends frames; app and PiP windows may close it. PiP popup/navigation is restricted to the trusted `renderer/pip.html` document.
- Policy tests pass 5/5 and full desktop `npm test` passes 93/93. Windows x64 `win-unpacked` package built successfully; `app.asar` contains the narrow preload and policy module. Package was not installed or published.

## WebSocket origin restriction — 2026-11-15

- Removed unconditional `CheckOrigin: true`. Server now accepts Electron's opaque/absent/`file://` origin, the app's Capacitor localhost origins, or exact same-origin browser requests. Foreign origins and scheme/port mismatches are rejected; authenticated one-use WebSocket tickets remain unchanged. A local Electron E2E caught a 403 for the file origin before that exception was added; the connection and settings confirmation flow now pass.
- Policy regression table and full `go test ./...` pass. `govulncheck ./...` reports no known vulnerabilities. Full desktop Electron client suite passes 93/93 and `npm audit` reports zero vulnerabilities.
- No live VPS/reverse-proxy test, dynamic penetration test, installer install, or deployment was performed.

## Server transport policy — 2026-11-15

- Remote `http://` server URLs are rejected centrally before REST or upload requests; addresses without a scheme now mean HTTPS. Desktop/browser HTTP is allowed only for loopback development. Saved sessions are validated before `/me`, preventing a stale remote-HTTP token from being sent in cleartext.
- Added policy tests for URL parsing and a credential-bearing API request. Desktop client tests pass 97/97; full `npm audit` reports zero vulnerabilities; `go test ./...` and `govulncheck ./...` pass for the server checkout. The self-hosting guide documents the HTTPS requirement. Windows `win-unpacked` rebuilt successfully and `app.asar` contains `renderer/server-url.js`; no installer was released and no production server changed.

## Electron permission origin recheck — 2026-11-15

- The earlier permission policy validated renderer/requester URLs but did not require Electron's `details.isMainFrame`; a trusted page could therefore delegate an allowlisted permission request to an embedded frame. Permission request and permission check handlers now both require trusted packaged renderer pages, a trusted requester, and an explicit main-frame flag. Missing source/frame metadata and unknown capabilities are denied.
- Regression tests cover trusted main-frame access, iframe requests, absent metadata, foreign origins, untrusted top-level pages and unknown permissions. Desktop `npm test` passes 97/97, `npm audit` reports 0 advisories, `go test ./...` passes and `govulncheck ./...` reports no known vulnerabilities. Rebuilt unsigned Windows x64 `win-unpacked` to `dist-permissions-audit` and inspected `app.asar`; its packaged `permissions.js` contains the main-frame checks. It was not installed or published.
- This audit covers desktop source/configuration and automated boundaries. It does not include a live VPS/proxy test, dynamic penetration test, production account action, or a physical microphone/camera/display-capture permission prompt.

## OAuth callback query encoding — 2026-11-15

- Replaced the hand-written callback query escaping in both Go backends with Go's `net/url.QueryEscape`. This ensures provider error text containing percent escapes, plus signs, Unicode, separators, and fragments round-trips as one query value.
- Added a regression test for the callback error query in both server checkouts. `go test ./...` passes in each backend. This is a correctness hardening; it does not alter OAuth state/PKCE checks or deploy either server.

## Main-process EPIPE dialog regression — 2026-11-15

- `console.warn/error` could throw synchronously when Electron outlived the parent shell whose stdout/stderr pipe had closed. The previous stream error listener only covered asynchronous `error` events.
- `main-log.js` now guards synchronous `Writable.write()` and async error events, swallowing only `EPIPE`; other failures continue through the existing main log/error path. A Node `Console.warn` regression test and full client suite pass (desktop 100/100).
- Built a separate unsigned Windows x64 `win-unpacked` package and inspected `app.asar`; it includes `main.js` and `main-log.js` with the guard. Extracted files pass `node --check`.
- After the user approved replacing the running 3.6.4 copy, built and installed unsigned NSIS 3.6.6. The installed `C:/Program Files/Sozvon/resources/app.asar` was extracted and verified to contain the stdout/stderr guards; both files pass `node --check`, and the focused EPIPE suite passes 3/3. Current recheck confirms the installed package version is still 3.6.6 and has the guard; four Sozvon processes are running and were left untouched.
- Dynamic pipe probes: a Node child loaded `main-log.js` extracted read-only from the installed `app.asar`, emitted repeated `console.log`/`console.warn` writes, and its parent deliberately closed stdout and stderr in separate runs. Both children completed 100 write cycles with exit code 0 and no uncaught EPIPE. A separate headless launch of the installed Electron executable used an isolated temporary user-data directory; its parent closed stdout/stderr after startup, and the process remained alive until the harness explicitly stopped it. The focused EPIPE tests pass 3/3. This strengthens the packaged-process check, but does not visually verify a normal interactive error dialog. The isolated run's updater offered 3.6.8 and reached 79% download in the temporary profile; the profile was removed before installation, and no updater was installed. The four existing Sozvon processes and installed app files remain unchanged.

## WebSocket token query removal — 2026-11-15

- Electron and Android clients currently obtain one-time WebSocket tickets. Removed the Go backend's legacy `?token=<session JWT>` acceptance path in both server checkouts; `/ws` now requires a short-lived single-use ticket.
- Regression test reproduced the old behavior with a valid session JWT, then verified 401 after the change; another test proves ticket redemption is one-use. Full `go test ./...` passes in both mobile and desktop server trees.
- Not deployed to the VPS. Any older third-party client using query JWTs must update to the ticket flow; current Sozvon clients already do.

## Production API CORS recheck — 2026-11-15

- Read-only requests to the configured production host returned `/api/health` 200 but no `Access-Control-Allow-Origin` for `https://localhost`; `OPTIONS /api/me` returned 405. Public OAuth providers list Yandex, and `/api/oauth/yandex/web` responds 302 with a state cookie. No callback/account login was attempted.
- The mobile backend already had an exact localhost-origin CORS wrapper; ported the same middleware to this `main` checkout and added regression coverage for health, preflight (including chi's otherwise-405 path), and foreign-origin denial. `go test ./...` passes. Production remains unchanged; the server update still needs an authorized deployment and live recheck.

## Account recovery deadline — 2026-11-15

- The UI timer enforced the 30-day restore window, but the server endpoint did not. Added the same cutoff check used by permanent purge; expired recovery requests return 410 and leave the profile soft-deleted. `go test ./...` passes. The matching mobile server fix is in the separate `mobile-stage3` checkout; neither backend was deployed.
## 2026-11-16 — live security-header normalization follow-up

- A read-only request to the production HTTPS health endpoint confirmed duplicate `X-Frame-Options` (`SAMEORIGIN` and `DENY`), `X-Content-Type-Options` (`nosniff` twice), and `Referrer-Policy` (`no-referrer` twice). The Go middleware still emits the intended single values; the conflict is in the deployed proxy/header chain.
- Updated `deploy/vps/setup.sh` so Caddy explicitly removes inherited copies and sets one canonical value (`DENY`, `nosniff`, `no-referrer`). This changes the setup template only. Production configuration was not accessed or reloaded; deploy/reload is needed to verify live normalization.

## 2026-11-18 — desktop audit resumed

- Fixed a key-history safety issue in desktop E2EE recovery: a local key that differs from the server's published identity is no longer pushed over it merely because the account password was accepted. When the key backup cannot be opened, recovery now stops and asks for the matching backup rather than rotating identity and risking access to old history. An unreadable backup also blocks generating a replacement key when it may be the only copy.
- Added a separately tested recovery policy and regressions for matching backup/local keys, mismatches, unreadable backups, and first-time key generation. Desktop client suite passes 130/130.
- Super-admin access to the web admin now requires TOTP enrollment. Login is refused until the account enables 2FA in Sozvon, and existing admin sessions are revoked if that factor is disabled. Added server regressions for both paths; `go test ./...` and `go vet ./...` pass. Deployment requires super-admins to enroll TOTP before this server change is rolled out; no production server was changed.
- `govulncheck ./...`: no known Go vulnerabilities. `npm audit --omit=dev`: 0 vulnerabilities. Full desktop `npm audit`: one high-severity advisory remains in the build-only chain `electron-builder → @electron/rebuild → node-gyp → tinyglobby → fdir → picomatch`; no upstream patched picomatch release is currently listed, and npm's suggested forced fix downgrades electron-builder across a breaking-version boundary. No force downgrade was applied. The advisory is tracked as GHSA-fc5q-39xc-vjpf.
- `npm run dist` completed for Windows x64, and the package integrity gate found all 118 required files. The current installed `C:\Program Files\Sozvon` archive reports 3.8.7. GitHub returned no status checks or Actions workflow runs for source HEAD `f5e33665ddd3bd87c92220545223c5411282399b`, so CI after the handoff history rewrite is still unverified.
- Reviewed Electron window isolation, navigation, external URL handling, main-frame IPC gating, and permission allowlisting at source level. Existing unit tests cover these boundaries.
- Continued moderation/report review: report decisions and reporter notifications are committed atomically, new-report notices are durable and scoped to active admins with report permission, and client/web admin views escape user-controlled fields. Fixed the report reason length check to count Unicode characters (rather than UTF-8 bytes) and capped category length; the regression check accepts 2,000 Cyrillic characters and rejects over-limit input. `go test ./...` passes.
- Continued message-history review: room messages previously inserted their encrypted envelope, attachments, and preview in later updates whose errors were ignored. A disk/SQL failure between those steps could acknowledge a partial message or store an encrypted message without its envelope. Creation now writes message text, envelope, attachments, and preview in one SQL insert; added a store regression covering the persisted fields. `go test ./...` and `go vet ./...` pass.
- Key-backup API review found that accounts with TOTP enabled could replace their encrypted recovery blob using only the account password. Backup writes now require a fresh TOTP or single-use recovery code; the desktop renderer prompts when the API requests it. Added coverage for missing, valid, and replayed codes. Desktop client tests pass 130/130; the Windows x64 package was rebuilt locally and its 118-file integrity gate passes. This package is unsigned and was not installed or released.
- Continued API boundary review: DM reply references are now constrained to the active peer conversation, room replies to the active room; DM sends enforce the 4,000-character and 10-file limits; malformed DM history cursors return 400, and the store clamps page size. Message/key operations now fail closed on database errors rather than treating a failed key-epoch or room-permission lookup as epoch zero/no timeout. `go test ./...` and `go vet ./...` pass.
- Fixed the desktop moderation-tab startup race behind the handoff's missing-menu report: access was checked on page load before the user session token was restored, then only retried for a few seconds. The app now refreshes moderation access as soon as `enterMain` receives the authenticated user, including login and session restore.
- Follow-up race review found the startup request and post-login request could still finish out of order: a late 401 from the pre-auth request could hide the tab after the authenticated request had granted access. Moderation access refresh now applies only the newest response and cancels retries from superseded requests; a regression test covers the late-401 ordering.
- Closed a 2FA recovery-code race: spending a recovery code now uses a database compare-and-swap against the exact code-list snapshot, so simultaneous requests cannot both consume the same one-time code. Added a stale-snapshot regression; server tests and vet pass.
- Fixed admin-login lockout enforcement: failed admin passwords were counted but the account lock was never checked, and invalid TOTP attempts were not counted. Admin login now applies the existing 15-minute account lock and increments it on failed second-factor checks; added a regression that verifies lockout after the threshold.
- Room-history pagination now rejects malformed, zero, and negative `before` cursors with HTTP 400 instead of silently returning the newest page. This aligns room history with DM history and avoids repeated-page behavior in clients; added an API regression.
- Desktop design-system cleanup: corrected the stale claim that a `glass-lens.js` SVG refractor exists (it does not), and consolidated the glass notification pointer's repeated CSS overrides into one effective `::before`/`::after` rule. This keeps the current material and geometry while making the theme cascade maintainable; visual runtime comparison is still pending because the desktop is in use.
- Rechecked dependency advisories on 2026-11-18: `npm audit` reports zero vulnerabilities, but the installed build-only dependency tree still contains `picomatch@4.0.7`. The upstream [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) lists versions through 4.0.7 as affected and currently has no fixed version, so this remains manually tracked despite npm audit's clean report. No forced dependency downgrade was applied.
- Same-day follow-up: GitHub withdrew GHSA-fc5q-39xc-vjpf on 2026-11-18, so the prior manual picomatch finding is no longer treated as an active advisory. A fresh full `npm audit --json` on the current lockfile reports 0 vulnerabilities across 287 dependency entries. This supersedes the earlier same-day note; no dependency override or downgrade was needed.
- Device-label parity check: the server upgrades a session's stored device label on any authenticated request using `X-Client-Version`; without it, Android WebView is recognized by its `wv` User-Agent marker. The native Android client awaits Capacitor `App.getInfo()` before API requests and includes that header. Existing server unit tests cover Android app vs Chrome labels. The old production row and deployed backend version were not read or changed, so the user's specific stale label remains a live-deployment verification item.
- E2EE reconnect follow-up: conversation-key sharing failures were previously swallowed and stayed cached without retry. Failed shares are now tracked and retried on the next successful WebSocket connection, with retry-state regressions. This recovers missed key distribution after transient offline periods; it does not replace cross-device runtime verification.
- After the reconnect change, `npm test` passed 133/133 and `git diff --check` reported no whitespace errors (Git only warned about LF/CRLF normalization). The server tree was not changed in that follow-up; its `go test ./...` passed in the preceding audit turn.
- Desktop lint cleanup: fixed the existing Biome 2.6 config deprecation and lint/format findings in the files covered by `npm run lint`. `npm run lint` is clean, and `go vet ./...` passes.
- Key-backup fail-closed follow-up: a non-404 error while reading the encrypted key backup was previously converted to `null`, which looked exactly like “no backup” and could allow generating a new identity on an account with no published key. Backup-read errors now block generation unless the local key already matches the server-published identity; the UI displays the read failure, and policy regressions cover both blocked and safe-local cases. Current desktop `npm test` passes 134/134.
- Key-backup write-path follow-up: initial-key setup and phone/email linking previously ignored failed backup writes and could show a success toast while the account had no cross-device recovery copy. They now report the successful link separately from backup status and give the user the explicit Settings → Account → E2EE rebind action when backup storage fails. `git diff --check` is clean; desktop UI was not opened because the user is actively using the PC.
- DM availability error handling: friend checks previously treated database errors as “not a friend” across DM history/send/read-state/pins/reactions and per-contact theme/wallpaper APIs. The shared guard now preserves 404 for self/non-friends or missing users and returns 500 when the database check itself fails, avoiding a false impression that contacts or conversations disappeared. `go vet ./...` passes; runtime behavior was not exercised.
- Room-history access checks now also distinguish a database failure from a missing/non-member room for history, sending, thread reads, and read receipts. This prevents transient storage faults from being surfaced as a missing conversation; errors remain fail-closed. Static vet follows below; no live UI was touched.
- Desktop link-preview SSRF hardening: the preview fetch had a DNS time-of-check/time-of-use gap: it checked public DNS results and then `fetch` resolved the hostname again for the socket. The desktop now resolves and validates all DNS answers as part of the socket lookup and connects to one of those validated addresses, while retaining manual redirect validation, timeouts, and the response-size cap. Also blocked the IPv4 192.88.99.0/24 relay range and URLs embedding credentials. Syntax check and `git diff --check` are the verification evidence; network/runtime tests were not run.
- Link-preview address parity: both desktop and Go server now block IPv4 documentation/relay/reserved ranges and IPv6 documentation, 6to4, Teredo, and NAT64 special-use prefixes before dialing. Desktop IPv6 checks use parsed subnets rather than textual prefix matching, avoiding alternate-form bypasses. `go vet ./...`, `node --check`, and `git diff --check` are the static verification; tests and live requests were not run.
- macOS privileged-updater hardening: the admin path previously executed a swap script and consumed an extracted `.app` from a user-writable temp directory after the elevation prompt, allowing same-user tampering at the privilege boundary. The privileged path now embeds the script in the elevation request, copies the archive into a root-owned 0700 staging directory, rechecks its manifest SHA-512/size there, validates the bundle version, then swaps only that staged bundle. Manifest/download byte limits were added. JS syntax and diff checks pass; the macOS updater invariant/e2e was not run in this Windows-only, in-use session, so the required macOS runtime verification remains open.
- macOS updater trust-chain follow-up: `prepare()` previously fetched `latest-mac.yml` again without checking its Ed25519 signature, even though the UI had verified a separate copy. The archive hash could therefore come from an unsigned replacement manifest. The installer now derives its expected archive hash from the signed production manifest, rejects feed redirects, and caps manifest/signature response sizes while streaming. Unsigned GitHub fallback is disabled for packaged installs; local e2e keeps its fixture path. `node --check` and scoped `git diff --check` pass; macOS e2e remains unrun.
- Windows startup-update bypass: the splash flow previously downloaded an update and called `quitAndInstall()` as soon as Electron emitted `update-downloaded`, before the signed-manifest/hash verification in the normal UI path. Startup now waits for the same signed version + installer SHA-512 checks before returning the install result; if verification fails or times out, it opens the app without installing. The verification callback is single-settlement to avoid stale async completion changing the splash after timeout. `node --check` and scoped `git diff --check` pass; no installer was run.
- History/key-restore race: a history page could finish decrypting before asynchronous E2EE identity restore, be stored afterward as `no-identity`, and miss the restore routine's pass over already-loaded conversations. The shared history loader now retries locked encrypted messages immediately after storing pages when the identity is ready. This covers both latest and older-page loads for DMs and rooms. Static syntax/diff checks follow; runtime race verification remains open.
- Cross-device room-history finding: v4 room message keys were wrapped only to device-specific signed prekeys, which are intentionally omitted from the password-protected account identity backup. A new device therefore could not decrypt those v4 messages. New desktop room messages now carry an additional account-identity-sealed key copy, and the Android client can open it with the restored account private key while retaining the device-specific path. The room-message JSON cap is raised from 16 KiB to 1 MiB to accommodate envelopes for all room members/devices, with the existing authenticated message rate limit still applied. JS syntax/diff checks pass; full history recovery for v4 messages created before this format extension still requires an already-authorized device to re-share their keys and remains open.
- This is not a completed release-readiness signoff: live install/version parity, production deployment/proxy state, cross-device E2EE recovery with disposable accounts, visual QA of all desktop settings/moderation screens, and end-to-end calls remain outstanding. No installer was installed and no release/deployment was performed.

## Room-message envelope compatibility — 2026-11-19

- The new server-side minimum-epoch check rejected the current v4 room envelope because v4 uses a per-message key and intentionally has no `epoch`. That would have prevented encrypted room messages from being sent after this server change.
- Validation now distinguishes v4 from epoch-based envelopes. V4 requires the authenticated sender ID, matching `room:{id}`, an encrypted payload, and key copies; legacy epoch-based envelopes still reject missing/future epochs. Added regression coverage for valid v4, wrong room/sender, missing key copies, and legacy epoch bounds.
- Desktop Go `go test ./...` and `go vet ./...` pass; `git diff --check` is clean apart from Git's LF/CRLF notices. Desktop client tests pass 134/134, and `npm audit --json` reports 0 advisories (287 dependency entries). `govulncheck` is not installed in the current environment, so the Go vulnerability scan needs a later rerun with the scanner available.
- This is source-only verification. No production server, installed app, release package, or account was changed. Cross-device recovery and the previously listed visual/runtime gaps remain open.
- Follow-up checks: desktop client `npm test` passed 134/134, `npm run lint` passed, `npm audit --json` found 0 advisories across 287 dependency entries, Go `go test ./...`, `go vet ./...`, and `govulncheck` passed, and the server built successfully. The first isolated E2EE run fell back to v1 because the local test server had no signing key. A second isolated run used a temporary Ed25519 test key and separate Electron profile, but stalled after registering test users and before any authenticated client API requests; it was stopped without touching the installed app. Therefore encrypted cross-device room-history behavior is not dynamically verified yet.
- Desktop audit continuation — 2026-11-19: current desktop client suite passes 134/134; `npm audit` reports 0 vulnerabilities. Desktop Go `go test ./...`, `go vet ./...`, and `govulncheck ./...` pass. The installed Sozvon 3.8.7 package contains the EPIPE stream/console guards; Windows Application log scan found 0 Sozvon EPIPE/broken-pipe records in the last seven days. A read-only visual pass checked the main Friends screen and Profile settings panel; no visual regression found there. No desktop installer, release, or server deployment was made. Full settings/moderation, calls, and live history recovery are still outstanding.
- Local integration hardening — 2026-11-19: added optional `LISTEN_ADDR` to the desktop and mobile Go server entrypoints so disposable test servers can bind to loopback; default production binding remains unchanged. The mobile room-send/history E2E now passes against a fresh loopback-only database, confirming login identity restore, encrypted send, and history retrieval across the mobile API. No installed app, release, or production service changed. The physical Fold run and desktop visual/call audits remain open.

## Desktop/mobile history parity follow-up — 2026-11-19

- Re-ran desktop and mobile client suites (134/134 and 189/189), Go tests and `go vet ./...` in both checkouts, desktop `npm run lint`, and the desktop main-process EPIPE regression tests (4/4); all passed.
- Added a mobile crypto regression for restoring desktop-compatible v4 room-message account copies on a fresh installation. This verifies the seal/open and payload-authentication primitives, but is not a complete API-to-renderer cross-install E2E.
- The attempted two-renderer migration E2E observed the local server persist the account copy but the simulated old Android renderer still marked the message locked. It remains an unresolved verification gap; the temporary failing harness was removed and must not be cited as a passing test.
- Both clients now serialize legacy room-key backfills below the server's 120/minute limit, retry transient/429/5xx failures, and update the local envelope after success. The desktop worker also verifies that the same account and public identity are still active before saving a copy, preventing a delayed migration from being attached to a newly signed-in account.
- Regression verification after parity fix: desktop client suite 136/136, `npm run lint` clean; mobile client suite 192/192; both renderer files pass `node --check`. No installer or APK was rebuilt/installed because these checks do not establish the unresolved full cross-install runtime path.
- The disposable Go server was stopped after Windows displayed its Firewall permission prompt. No OS permission was granted or denied, and no installed application, release, or production deployment was changed. Remaining desktop release-readiness gaps include full settings/moderation visual QA, call paths, and complete cross-install room-history E2E.

## Desktop audit update — 2026-11-19

- Re-ran the full desktop client suite (136/136) and full `npm audit` (0 vulnerabilities). Mobile client parity suite passed 192/192; its full `npm audit` also reports 0.
- The read-only desktop visual pass is blocked by a Windows Firewall prompt for an unknown local `server` process. No choice was made. No desktop installation, release, or production deployment was changed.

## Desktop API audit follow-up — 2026-11-19

- Session revocation now fails closed when the current session cannot be verified, enforces the 24-hour age rule, deletes other sessions atomically, and only then closes their live sockets. Regression coverage verifies missing-session rejection and isolation across accounts.
- Friend-request creation now surfaces database failures from block/friend/request checks instead of interpreting them as ordinary false results. Mobile checkout has the same fix.
- Desktop Go `go test ./...` and `go vet ./...` pass. The visual runtime pass remains blocked on the Windows Firewall prompt; no system permission, installation, release, or production server was changed.

### Desktop security parity — 2026-11-19

- Password reset by email now commits password-history update and revocation of all prior sessions atomically. The phone-reset path already uses a transaction.
- Desktop conversation-key checks now distinguish database errors from invalid/missing conversations and fail if membership profile reads fail. Friend-request and hub-invite policy checks also fail closed when storage checks fail.
- Current branch passes `go test ./...`, `go vet ./...`, and `git diff --check`. This is source-level verification only; firewall UI still blocks local visual/runtime verification, and no installed app, production service, or release was touched.
- Additional verification on 2026-11-19: desktop client suite 136/136; full `npm audit` reports 0 vulnerabilities (287 dependency entries); `govulncheck ./...` reports no known Go vulnerabilities. Mobile comparison: 192/192 client tests and 0 npm advisories.

### Read-only desktop UI audit — 2026-11-19

- Inspected the running installed Windows client without changing or saving settings. The account panel identifies this device as Windows and shows separate macOS and Android sessions; the phone sign-in method is shown as linked through Telegram. The app reports an active server connection and the friends list is populated.
- The settings overlay and notification preferences fit within the ultrawide desktop window. Account and privacy sections use the current translucent theme surface. Admin opens the Users view with tabs for Channels, Reports, Appeals, Approvals, Roles, and Audit; no moderation action was invoked.
- This was a spot visual/read-only pass on installed version 3.8.7. Other themes, narrow desktop windows, report/appeal workflows, and moderation side effects still require a dedicated safe test account/environment; none were exercised against real user data.
- Source parity audit found the desktop device screen silently converted `/sessions` failures into an empty list and did not block the “sign out on all other devices” action when the current session age was unknown. It now shows a load error, requires confirmation that the current session and timestamp were returned, and keeps the server-side 24-hour rule authoritative. `node --check client/renderer/devices.js` and scoped `git diff --check` pass; the installed 3.8.7 client was not rebuilt or changed.

### Cross-device encrypted room history — 2026-11-19

- Fixed both server checkouts so account-copy migration sends the updated encrypted message envelope over the existing edited-message event to active sessions of that same user only. This lets already-open clients retry decryption without broadcasting the account-wrapped copy to other room members.
- Existing renderer handlers replace the stale envelope, clear stale plaintext, and retry decryption. Targeted Go account-copy/envelope tests pass in mobile and desktop server modules. No release or installed app was changed.
- Current full desktop `npm test`: 136/136; `npm audit`: 0 vulnerabilities. Mobile comparison on the paired checkout: `npm test` 192/192; full and production-only npm audit both report 0 vulnerabilities.
- Backend checks today: full Go test suites and `go vet ./...` pass; `govulncheck` reports no known vulnerabilities.

### EPIPE dialog regression review — 2026-11-19

- Current desktop source installs `stdout`/`stderr` error handlers before loading app modules and wraps Electron console methods. Expected `EPIPE` errors are contained; unexpected stream failures go to `main.log` without writing back to the broken pipe. Regression tests cover sync console writes, stream `error` events, and non-EPIPE propagation. Full desktop client suite passes 136/136.
- This proves the current checkout behavior, not the running installed 3.8.7 binary. No installer was built or installed in this pass, so the user's visible error-dialog resolution still needs a local build/runtime check before claiming fixed on their PC.

### Installed EPIPE guard verification — 2026-11-19

- Read-only inspection of `C:\Program Files\Sozvon\resources\app.asar` confirms installed version 3.8.7 contains `main-log.js` byte-for-byte matching the current guard implementation, and installed `main.js` installs stdout/stderr plus console guards before app modules are loaded. The running Sozvon process started 2026-11-17. This corrects the prior assumption that the installed package lacked the fix.
- The current default profile has no `main.log` EPIPE entries to inspect. Source regression suite remains 136/136. The guard is therefore present in the installed package, but a controlled reproduction of the original closed-launcher pipe has not been run against the live process.

### Moderation renderer output encoding — 2026-11-19

- Audited dynamic HTML construction in `client/renderer/moderation.js`. User-controlled text fields were already escaped; numeric IDs and several data-attribute values were inserted raw. API structs constrain these to integer/enumerated values today, so this was defense-in-depth rather than a confirmed XSS exploit. All dynamic values rendered into the moderation tables and action attributes now pass through the same HTML escaper. Fixed literals and status branches remain static.
- Verification: `node --check renderer/moderation.js`, full desktop client suite 136/136, and scoped `git diff --check` pass. No UI was opened, no user data or installed build was changed.

### Installed UI spot pass and isolated room-history E2E attempt — 2026-11-19

- Read-only check of installed 3.8.7 confirmed a live server connection and a populated contacts list. Profile, notifications, and admin settings were opened and closed without saving settings or invoking moderation. The admin Users and Channels tables loaded; channel content remained metadata-only. The app was returned to the original Friends screen.
- Added no new product behavior. A proposed extension to the cross-device room-history E2E was reverted because the local Electron executable exited before the test harness initialized (`0x80000003`, no stdout/stderr); retrying with GPU disabled had the same outcome. The isolated Go server used a fresh local database, bound only to `127.0.0.1:3217`, and was stopped. The room-history-on-second-device E2E therefore remains unverified; existing Go account-copy websocket integration tests and the client suites remain the available evidence.
- The installed app, user settings/data, production service, and release artifacts were not changed.

### Read-only profile and theme panel check — 2026-11-19

- With the user's authorization to inspect the PC, opened the installed Sozvon settings and viewed Profile and Appearance. The installed client remained connected and showed the existing contacts. The theme picker rendered its classic/new theme grid inside the settings scroll area with the footer actions visible; no theme, profile value, or setting was changed.
- Closed Settings and returned the app to the original Friends view. This is a single ultrawide-window spot check, not coverage of narrow sizes, other themes, or interaction/save flows. No firewall/security prompt was accepted or dismissed.
- Production comparison exposed a related backend mismatch: the desktop Go `mobileCORS` handler did not allow `X-Device-Key`, although Android WebView `fetch` paths (file upload and push-token removal) require it; Capacitor HTTP JSON requests bypass browser CORS. Added the header to the allowlist and strengthened the preflight regression to assert it is present. `go test ./...` in `server-go` passes; production has not been deployed and still fails the live preflight until a normal release is applied.
- Aligned the desktop Caddy installer template with mobile edge policy by normalizing HSTS, frame, MIME-sniffing, and referrer headers after upstream. `git diff --check` passes. Bash and Caddy are unavailable locally, so parser validation and live deployment checks remain open.
- Security parity review found that password-protected E2EE backup reads were limited only by source IP in desktop, unlike mobile's additional per-account limit. Added the same 10-reads-per-minute account limit while preserving the IP limit, with a regression that distributes guesses across distinct IPs. Desktop server `go test ./...`, `go vet ./...`, and scoped `git diff --check` pass. Production 3.8.7 remains unchanged until release.

### Key-transparency integrity review — 2026-11-19

- Desktop E2EE key publication previously updated `users.public_key` first, then wrote the signed append-only key-history row and account security event as separate best-effort operations. A storage failure could therefore publish a key without its verifiable history. Key publication now commits all three records in one SQLite transaction and returns an error without changing the key if any insert fails. Reads of the previous history head now distinguish an empty log from an actual database error instead of silently creating a new chain root.
- The endpoint now fails closed if the current account/key cannot be read or the TOTP replay-state lookup fails. Session revocation still occurs after a confirmed key replacement.
- Added store regressions for normal atomic publication and rollback when the security-event write fails. Desktop Go `go test ./...` and `go vet ./...` pass; scoped `git diff --check` has no whitespace errors.
- Parity gap recorded for the later mobile pass: the desktop backend exposes authenticated `/me/security-events` and public key-history/transparency routes, while the current mobile backend has no corresponding routes/client flows. The E2EE history route is actively used by the desktop renderer; the security-event endpoint is not called by the renderer currently, so its missing UI is not yet an active desktop workflow. No mobile code was changed in this desktop audit slice.
- Follow-up found session revocation after key replacement was also best-effort. The same transaction now removes other sessions on an actual key rotation and returns their IDs; live sockets are closed only after commit. A regression checks that the current device and unrelated account sessions remain intact.
- Added an expected-key compare inside the same transaction. This closes a stale-request race where a request that had skipped password confirmation for an unchanged key could otherwise overwrite a key rotated concurrently from another device. Stale confirmation now returns HTTP 409 and leaves the key/history/sessions unchanged; a regression covers the transaction-level guard.

### Link-preview SSRF review — 2026-11-19

- The server already pins DNS results at dial time, rejects any private/reserved result, revalidates redirects, caps redirects, response bytes, content types, and execution time. The address classifier missed deprecated IPv4-compatible IPv6 addresses (`::/96`) and IPv6 site-local (`fec0::/10`): Go's `IsGlobalUnicast` alone does not reject all reserved/special ranges. Both ranges are now denied before dialing, with tests including an IPv4-compatible private address and site-local IPv6. The IANA registry documents the deprecated `::/96` prefix and the status of the special-purpose ranges: https://www.iana.org/assignments/ipv6-address-space/ and https://www.iana.org/assignments/iana-ipv6-special-registry.
- Desktop Go `go test ./...`, `go vet ./...`, and scoped whitespace checks pass after the SSRF hardening. No production service or release was changed.

### Key-history signing availability — 2026-11-19

- `loadKeySigningKey` previously failed silently and server startup continued; `signKeyHistory` then returned an empty signature. The account-key endpoint only checked the signature when present, allowing successful key updates with unsigned history. Key-history backfill now explicitly warns and skips while no signing key is loaded. Atomic key publication rejects missing/empty signatures and returns HTTP 503, without changing the key, history, or sessions. Added a regression that verifies missing signer leaves the account key untouched. Tests use an explicit test signer; production secret material was not read.
- Desktop Go tests and vet pass after the fail-closed change. Server remains deployable for ordinary app traffic while E2EE key publication is unavailable until `UPDATE_SIGNING_KEY` is configured.

### Renderer preview destination policy — 2026-11-19

- The desktop renderer accepted arbitrary HTTP(S) URLs in sender-controlled preview image/video fields. A remote page could therefore advertise a loopback/private-network image or video, causing every recipient's desktop app to request that local address. Renderer URL policy now rejects local hostnames and private/reserved IPv4/IPv6 literals (including IPv4-mapped and deprecated IPv4-compatible forms) before assigning resource or link URLs. Added regression coverage, including public IPv6 acceptance. The server fetch path independently keeps DNS pinning and redirect checks.
- Remaining limitation: the renderer cannot resolve DNS itself through this policy, and browser media redirects are not DNS-pinned; a hostile public hostname that changes or redirects to a private IP remains a residual client-side network risk. Fully removing that class requires serving media through a server-side safe proxy or an equivalent main-process fetch boundary. The desktop link-preview regression tests and full client suite pass: `npm test` 137/137; `npm run lint` clean.
- A cross-path parity pass found the Electron main-process preview fetcher still omitted IPv6 site-local `fec0::/10` and local suffixes `.internal`, `.lan`, and `.home.arpa`, even though the Go fetcher and renderer policy rejected them. Aligned the desktop main-process denylist and added URL regressions. The focused preview/renderer suites pass 10/10 and the complete client suite remains 137/137.

### Desktop preview media isolation — 2026-11-19

- Moved renderer-loaded link-preview images, video posters, and direct video playback to an internal `sozvon-preview://` Electron protocol. The main process revalidates HTTP(S), DNS-resolves each hop, pins the socket to public addresses, checks redirects, accepts only raster image and supported video MIME types, rejects SVG and HLS playlists, limits response bytes, and streams bounded single-range video requests.
- Removed generic `http:`/`https:` from renderer `img-src` and `media-src`; external embeds remain on their separate allowlisted iframe path. Existing attachments and app-owned blob media keep their dedicated local paths.
- Added tests for private redirects, MIME filtering, bounded Range parsing/forwarding, and renderer URL generation. Focused tests pass 14/14; full desktop client `npm test` passes 141/141. No installer, running app, production server, or release was changed. Packaged Electron visual/playback smoke test remains outstanding.
- Fresh dependency scan on 2026-11-19: `npm audit` reports 0 advisories across 287 desktop client dependency entries (this supersedes earlier historical notes about a build-chain advisory). `go run golang.org/x/vuln/cmd/govulncheck@latest ./...` reports no known Go vulnerabilities; the scanner was fetched ephemerally because it was not installed. No repository dependency versions or lockfiles were changed by these scans.

### Desktop E2EE file replacement durability — 2026-11-19

- Found four secret-state writers (legacy identity vault, device key, identity vault, and ratchet state) that deleted the previous file before renaming the new encrypted temp file. A crash in that gap could permanently remove the last recoverable identity/ratchet copy. Verified on this Windows host that same-directory `renameSync(temp, existingFile)` replaces the target directly.
- Added `atomicReplaceFile`, using a unique same-directory temporary file and direct replacement without unlinking the prior copy. Applied it to all four writers; a failed replacement now leaves the previous destination in place and removes its temp file. Added Windows-host regressions for successful replacement and preservation on failure.
- Focused storage and preview regressions pass 16/16; full desktop client suite passes 143/143; changed JS files pass syntax checks and scoped `git diff --check`. No installed profile, release, or production data was touched.

### Installed account, settings, and admin spot check — 2026-11-19

- Repeated a read-only pass in installed 3.8.7 after the source audit. The app returned to Friends with the server connected and contacts present. Account UI labels the running session as Windows and lists macOS/Android separately; phone linking is shown as Telegram-linked. Settings and notification surfaces rendered; Admin exposed Users, Channels, Reports, Appeals, Approvals, Roles, and Audit. No account changes, moderation actions, or report details were opened.
- This verifies only the visible installed 3.8.7 path at the current ultrawide desktop size. It does not validate unreleased source behavior, other themes/window sizes, full moderation workflows, calling, or the unresolved cross-install room-history runtime path.
- Work continues on branch `main` as unreleased 3.9 source changes. No version bump, installer, deployment, or release was made.
- Reverification after the latest audit edits: desktop client tests 143/143, client lint clean, Go `go test ./...` and `go vet ./...` pass, and `git diff --check` is clean. Git printed only line-ending normalization warnings for existing working-tree files.

### Open-thread key-copy refresh — 2026-11-19

- Followed the account-wrapped room-key migration into the realtime renderer. The main room history replaced its encrypted envelope on `room:message:edited`, but the open thread keeps a separate `rowCache`; thread-only replies are not present in the room history at all. This left an already-open thread displaying stale locked content after a second device received the migrated key copy.
- Added a thread-cache update path for room-message edit/key-copy events. It replaces the stale envelope, retries decryption for a row in the open thread, and ignores late decrypt completions after the user switches threads. The existing event path still updates the normal room history independently.
- Added renderer regressions for refreshing a locked thread row after account-key migration and preventing a late decryption from repainting a different open thread. Verification: full desktop client tests 145/145, JS syntax checks for both affected renderer modules, and scoped `git diff --check` pass. The installed client is still 3.8.7, so this source fix has not been runtime-verified on a second device; cross-install history E2E remains open.
- Added an isolated HTTP-handler regression using a temporary SQLite database: an authorized room member can persist an account-wrapped key on a thread reply; retry is idempotent; a non-member receives 404 and cannot change the encrypted envelope. Full desktop Go tests and `go vet ./...` pass. No TCP listener or production database was used.
- Extended the handler regression to fetch that thread through the actual history handler and assert the returned reply carries its account-wrapped key copy. This verifies server persistence and history serialization together, beyond the isolated store check.
- Added a clean-worker recovery integration test using the actual desktop identity worker: it creates the Argon2id-protected backup, restores it into a separate worker, rejects a different account ID, opens the account-wrapped v4 message key, and decrypts the room payload. The full desktop client suite now passes 146/146. This closes the cryptographic backup-to-room-payload gap at worker level; it is still not a two-running-client/API/websocket runtime E2E, so that broader end-to-end check remains open.

### E2EE local-state durability — 2026-11-19

- Found that identity generation/import, signed-prekey creation, backup restore, and all Double Ratchet mutations could return success even if the updated encrypted local file could not be written. Ratchet handshake also was not persisted. A later restart could therefore lose advanced send/receive keys, blocking access to message history.
- Identity generation/import, signed-prekey creation, backup restore, and ratchet state changes now snapshot the prior worker state, apply the operation, atomically persist the encrypted result, and report success only after persistence. On write failure, the in-memory state is rolled back and the caller receives an error. Mutations are serialized; the worker also processes IPC in order so rollback cannot race a timed-out mutation. Ratchet restore rejects malformed state instead of silently skipping it.
- Initialization now shares one promise across concurrent callers, reloads files after the worker restarts, and fails closed on unavailable secure storage or malformed encrypted state instead of silently initializing empty maps that could overwrite recoverable keys. Added regressions for queue ordering and rollback on persistence failure.
- Added a vault integration harness with mocked Electron IPC/safeStorage and the real identity worker: it simulates a disk-write failure, confirms the operation rejects without changing the last persisted identity, then confirms prekey persistence and key reload after worker restart.
- Verification: `node --check` for the two worker modules and mutation helper; worker-level test confirms concurrent ratchet requests preserve order and decrypt correctly; persistence helper tests confirm serialization and rollback; full client `npm test` passes 151/151; Go `go test ./...` passes including key-copy write plus thread-history retrieval; `git diff --check` reports no whitespace errors (Git emits only existing CRLF normalization warnings). This remains a local harness, not a full packaged Electron two-client E2E. No installed app, user profile, production service, or release was modified.
- Isolated the existing Electron E2E harness from the normal user profile. The runner now creates per-scenario `userData` and `sessionData` folders before Electron starts, passes both explicitly, and removes its unique temporary root on completion. A local Go test server with temporary database and generated signing key started and shut down cleanly. The first direct launch accidentally inherited an empty `ELECTRON_RUN_AS_NODE`, so it ran in Node mode; after removing that variable and pre-creating both profile directories, Electron exited with `0x80000003` before test output. Even the standalone `electron.exe --version` exits with the same status and no stderr, so this host cannot currently validate Electron runtime. No Application Error/Windows Error Reporting event for Electron was returned in the recent event-log query. The temporary server directory remains at `%TEMP%\sozvon-cross-device-audit-b51a4eba863e46198ec5faa9f2196579`; automatic approval review rejected recursive cleanup, and it contains only generated test DB/signing-key artifacts plus an isolated E2E profile.

### Password-change session revocation — 2026-11-19

- Found a fail-open path in profile password change: it updated the password, then attempted to enumerate and delete other sessions while ignoring either database failure. A successful password change could therefore leave old devices authenticated.
- Password update, password-history maintenance, and deletion of all other sessions now commit in one transaction. The authenticated session is required and retained; its realtime socket remains connected, while other sockets are closed only after commit. Added regression coverage for retained current session, revoked sibling sessions, account isolation, and missing-session rejection.
- Desktop Go `go test ./...`, `go vet ./...`, and `git diff --check` pass. No installed app, production database, or release was changed.

### Suspension and live WebSocket revocation — 2026-11-19

- A moderator suspension removed database sessions best-effort but left already-open WebSocket connections alive. The WebSocket upgrade path also trusted a previously issued short-lived ticket without rechecking that its session still existed or that the account had since been suspended/banned/deleted.
- Suspension now updates account state and deletes ordinary/admin sessions in one transaction; a failure rolls the whole operation back. After commit, all live sockets for the user are closed. Ban/purge now also closes the user's live sockets. WebSocket upgrade revalidates the ticket's session ownership and current account state before upgrading.
- Added regressions for atomic suspension/session revocation and rejection of stale or suspended-account WebSocket tickets. Desktop Go `go test ./...`, `go vet ./...`, and `git diff --check` pass. No production moderation action was run.

### Legacy session device-key binding — 2026-11-19

- Found that first-time binding of a legacy session's device key ignored persistence errors and overwrote the hash without a compare-and-set. Concurrent requests carrying different device keys could both pass and race to replace the binding.
- Binding is now first-writer-wins inside a transaction. The request must match the committed hash; storage errors fail closed with a retryable service error, while a losing device gets the existing “session belongs to another device” rejection. Added a concurrent regression proving exactly one candidate key wins and missing sessions cannot bind.
- Desktop Go `go test ./...`, `go vet ./...`, and `git diff --check` pass. No sessions or production accounts were changed.
- The concurrent binding regression also passed 50 repeated runs. The race detector could not be enabled in this Windows Go environment because CGO is disabled; no compiler/toolchain setting was changed to work around that host limitation.
- The current Go server builds successfully with the verified Go 1.27.4 toolchain. Latest `govulncheck` reports no known vulnerabilities; current desktop client `npm audit --audit-level=low` reports 0 vulnerabilities. These are dependency/source checks, not a live penetration test or packaged Electron runtime check.

### Moderator audit-chain concurrency — 2026-11-19

- The HMAC audit writer previously read the chain head and inserted a record in separate operations. Concurrent moderation actions could fork the chain; database errors were ignored, making a missing or broken audit entry silent.
- Audit insertion now verifies the expected previous hash inside its write transaction and rejects stale heads. The caller rereads/recomputes and retries concurrent-head conflicts; other storage failures are logged explicitly. Added a regression proving stale writes cannot fork the chain and valid writes remain ordered.
- Desktop Go `go test ./...`, `go vet ./...`, and `git diff --check` pass. This protects future writes; it does not inspect or repair any existing production audit history.
- Related access-control check: the ban-request handler previously treated a failed lookup of the target's moderator role as “not an admin” and could create a ban approval. It now returns an internal error on storage failure; the handler regression drops the role table in a disposable database and confirms no approval is created.

### Empty-history cache reconciliation — 2026-11-19

- Found that a successful latest-history fetch returning zero messages preserved the full in-memory conversation cache. After the last message was deleted on another device, reconnecting could therefore keep displaying a message that no longer exists on the server.
- Latest-page reconciliation now treats an empty page as authoritative and removes stale cached entries, while preserving realtime messages that arrived during the in-flight fetch. The logic is isolated in a pure helper and covered for empty history, the realtime race, and a short authoritative page.
- Client `npm test` passes 154/154. This is a source-level fix; packaged Electron runtime verification remains unavailable on this host as documented above.

### Direct-message cross-device decryption parity — 2026-11-19 (source path confirmed)

- Corrected an initial audit hypothesis after inspecting both clients: desktop v3 DMs include `enc.self`, encrypted with the conversation epoch key distributed through `/keys/{conv}` to participant account identities. Desktop and mobile both try this copy before requiring a device-specific ratchet copy (`decryptV2` desktop; `decryptV3` mobile). A later device can therefore decrypt these DMs if it restores the same account identity and can open the saved conversation epoch key. The earlier claim that DM v3 lacked an account recovery path was incorrect and is withdrawn.
- Evidence: desktop `encryptV2Outgoing` creates `self` after `sendKey`; both client decrypt paths branch on `m.enc.self`. The desktop E2E scenario verifies that a clean second desktop installation restores the account identity from the password backup and reads prior DM history. Mobile source has the same `self` fallback, but an actual desktop-to-mobile later-device runtime scenario remains unverified because Electron runtime fails to launch on this host.
- No wire-format change is indicated by this source review. Add a cross-client runtime scenario when the E2E environment is available; until then treat runtime parity as unverified, not as a confirmed protocol gap.
- History refresh requests are now generation-gated per conversation. If an older request resolves after a newer reconnect/open refresh, its response and error are ignored instead of overwriting the newer authoritative state. Regression coverage checks stale request suppression per conversation.
- Verification after this race fix: desktop client `npm test` 155/155, lint clean, and `node --check` passes for the history modules.

### Ordered legacy ratchet decryption — 2026-11-19

- Source comparison showed mobile serializes legacy v3 ratchet decrypt operations per conversation and sorts by message id, while desktop launched them concurrently via `Promise.all`. Concurrent page and realtime decrypts could advance the same persisted ratchet out of order.
- Desktop now sorts the v2/v3 batch and feeds decrypt operations through a per-conversation queue. Independent conversations still proceed concurrently; a failed message does not poison the queue. Added regressions for ordering, parallel conversations, and recovery after a rejected decrypt.
- Verification: client `npm test` 157/157, lint clean, `node --check` passes for the affected modules. Electron runtime E2E remains unavailable on this host.

### Follow-up desktop runtime and regression pass — 2026-11-19

- Read-only inspection of the installed 3.8.7 desktop client: server connection was healthy, the Friends screen showed the existing 10 contacts, and Settings opened as an overlay with Profile controls and footer actions visible. Returned the app to its original Friends screen without saving or changing account settings. This is limited to the installed build and the current ultrawide window; it does not validate unreleased source or other window sizes/themes.
- Re-ran the current local source checks: client tests 157/157, client lint clean, Go tests and `go vet ./...` pass, and `git diff --check` is clean. The initial Go invocation from the repository root was invalid because the Go module is under `server-go`; rerunning from that module passed.
- Local `main` is six audit commits ahead of the shared handoff base; `origin/main` has two later key-transparency witness commits only. No source changes were fetched into the working tree, and no commits were pushed. The existing untracked `_e2ee-cross-device-audit` artifacts remain untouched.
- No new reproducible source defect was found in this follow-up slice. Packaged Electron E2E, cross-install room-history runtime verification, and broader theme/window-size visual checks remain open. No version bump, installer, deployment, or release was made.

### Desktop audit continuation — 2026-11-19

- Early Electron EPIPE logging now resolves `app.getPath('userData')` when writing. This keeps startup diagnostics inside the active `--profile`/beta profile instead of the default profile directory. It does not change the EPIPE suppression behavior or show dialogs.
- Merged the two `origin/main` key-history witness commits into local `main`, preserving the signed transparency updates alongside the audit fixes. No push was made.
- Verification: `node --check client/main.js`, client `npm test` 157/157, and repository `git diff --check` pass.
- No release, installer, deployment, or version bump was made. Packaged Electron runtime, cross-install room-history verification, and broad visual checks remain open.
- Verified the merged transparency snapshot against the client-pinned Ed25519 key: all 14 published entry signatures are valid. This verifies file contents/signatures, not GitHub branch protection or the provenance of repository access.

### E2EE desktop runtime verification attempt — 2026-11-19

- Started the Go API on loopback with a newly created temporary database and ran the actual `e2e-e2ee` Electron scenario in isolated profiles. The scenario could register test accounts, but device-key creation failed before history verification: `safeStorage.isEncryptionAvailable()` was true, while Electron `fs.writeFileSync` to the test profile returned `EPERM`. A minimal Electron safeStorage/file-write probe reproduced the same failure in separate temporary and new Roaming profiles. Windows Defender Controlled Folder Access is disabled and no matching Defender block event was found; the host-level reason remains unknown.
- E2E is therefore **inconclusive**, not a confirmed product storage defect. The installed Sozvon profile was not used or modified; its existing processes were left running. The isolated API was stopped. The generated temporary test database and key remain under `%TEMP%\sozvon-desktop-audit-runtime-20261119` because automatic review rejected cleanup commands.
- The test runner also logs missing `system:theme`/`games:running` IPC handlers in its custom E2E host. The production main process registers both handlers; these messages are a harness gap, not evidence of a missing production handler.
- Electron 45 emits deprecation warnings for the sync `safeStorage` APIs. Migration to the async APIs is a forward-compatibility follow-up; no storage-format change was made in this audit slice.
- A second empty probe profile was also left at `%APPDATA%\Sozvon-AuditProbe-a68a892fa2784280b28c5c257774e9c5`; no real account data was used. Automatic review rejected removal of both isolated probe directories, so they remain for manual cleanup if desired.

### Profile argument path confinement — 2026-11-19

- The `--profile=` command-line value was interpolated directly into the Electron `userData` path. A crafted name containing path separators could select a directory outside the intended `Sozvon-*` profile namespace.
- Profile names are now restricted to 1–40 ASCII letters, digits, `_` and `-`; invalid values are ignored and leave the normal profile in use. Existing documented names such as `friend` and `e2e-tray` remain valid. Added traversal and malformed-input regression coverage.
- Verification: client `npm test` 159/159, `node --check` on `main.js` and `profile-path.js`, and `git diff --check` pass. This is a local source fix; no installation or release was made.

### Installed desktop visual spot check — 2026-11-19

- Read-only inspection of installed Sozvon 3.8.7 at 3440×1040: app remained connected and showed 10 friends. Notifications and Account settings opened and closed; no settings were changed. The phone login method displayed “linked through Telegram”, and device rows identified Windows, macOS, and Android correctly. Returned the app to Friends.
- This validates only the installed build at this size and current theme; other themes/window sizes and the unreleased `main` source remain unverified.

### Desktop dependency and backend recheck — 2026-11-19

- Current client lockfile: `npm audit --audit-level=low` reports zero advisories.
- Current Go backend: `go test ./...` and `go vet ./...` pass.
- `govulncheck` is not installed or available on PATH in this environment, so no fresh Go vulnerability database scan was completed in this slice. No tool was installed and no dependency files changed.
- Follow-up on 2026-11-19: ran `go run golang.org/x/vuln/cmd/govulncheck@latest ./...` without changing `go.mod`/`go.sum`; it reports no vulnerabilities. This closes the missing fresh Go vulnerability scan noted above for the current checkout.

### E2E IPC harness false errors — 2026-11-19

- The custom E2E host loaded the renderer without production `main.js`, but did not implement the `system:theme` and `games:running` IPC handlers that renderer initialization calls. This caused noisy missing-handler errors unrelated to production code.
- Added deterministic E2E responses (`{ accent: '', dark: false }` and `[]`). Verification: E2E host syntax check, client tests 159/159, and `git diff --check` pass. Full Electron E2E remains blocked by the isolated profile `EPERM` described above.

### Atomic room creation — 2026-11-19

- Found that room creation reported success even when saving a selected group or invited members failed. The API ignored those persistence errors, leaving a room that did not match the user's requested membership/settings.
- Room, optional channel group, and invited members are now written in a single store transaction. Invalid group ownership or member persistence errors roll the new room back; legacy room creation uses the same atomic path. Legacy invite validation now occurs before auto-creating a default channel, so rejected requests leave no empty channel behind. Database read failures during legacy channel lookup/friend validation and hub deletion now stop the operation instead of silently continuing with incomplete data.
- Added store regressions for rollback on an invalid invite and successful persistence of a group and deduplicated invited members; an API regression verifies a rejected legacy invite leaves no default channel. Verification: Go `go test ./...`, `go vet ./...`, client `npm test` (159/159), and `git diff --check` pass. No production database or release was changed.

### Atomic hub settings updates — 2026-11-19

- Found that the hub settings endpoint accepted names longer than the 40-character creation/UI limit and wrote privacy, reaction visibility, color, and name in separate statements. A later database error could leave only part of one settings form applied. The create and patch endpoints also accepted arbitrary color strings even though the client treats the value as a CSS color.
- Hub patch now validates name length and six-digit hex colors before any writes; hub creation uses the same color validation. The selected settings are updated in one SQL statement. Added API coverage proving invalid combined patches leave the original hub untouched and store coverage for all-field/idempotent updates.
- Verification: Go `go test ./...`, `go vet ./...`, and `git diff --check` pass. No production data or release was changed.

### Renderer HTML sink hardening — 2026-11-19

- Reviewed renderer `innerHTML`/`insertAdjacentHTML` uses and traced interpolated values. Most are fixed SVG/UI templates, while message/member/channel content is assigned through `textContent` or escaped in the moderation renderer.
- Two unnecessary interpolations in `glass-controls.js` were avoidable: unit text and collapsible section headings were inserted into HTML strings. Replaced these with DOM node construction and `textContent`, preserving the control structure while preventing text from being parsed as markup.
- Security boundary spot-check: primary window disables Node integration, enables context isolation and sandboxing; application IPC handlers are wrapped to accept only the trusted top-level local renderer; external navigation is denied in-app and constrained to HTTP(S)/mailto; OS permissions are allowlisted and restricted to trusted main-frame renderer requests. PiP IPC has separate sender checks.
- Electron packaged runtime testing is still inconclusive on this host because isolated profile writes fail with `EPERM`; this source review does not substitute for runtime verification.

### Cross-device automatic presence — 2026-11-19

- Found an account-wide presence race: each WebSocket client independently wrote `online`/`idle` to the shared user row. An idle event from one device could mark the account inactive while another device remained active; a late active event could also override the last device becoming idle.
- Realtime connections now track activity independently, and the shared status changes to idle only when all connected devices report idle; it returns to online when any connection reports activity. Explicit Do Not Disturb and Invisible statuses remain untouched by auto-presence. Auto and manual status writes are serialized to avoid stale concurrent updates.
- Verification: Go tests and `go vet ./...` pass; no schema migration is required. Live multi-device validation remains open until the desktop runtime can be exercised against a reachable test account.

### Packaged runtime ignores local E2E security overrides — 2026-11-19

- Found that inherited `SOZVON_UPDATE_TEST=1` bypassed signed-update checks and `LINK_PREVIEW_ALLOW_PRIVATE=1` allowed link previews to access private network addresses. These are intended only for local E2E runs, but were honored by packaged clients if present in their launch environment.
- Packaged startup now removes both test-only switches before loading updater and preview modules; unpackaged test runs preserve them. Added focused regression tests.
- Verification: client `npm test` 161/161, `node --check` for `main.js` and the policy module, and `git diff --check` pass. No update or release was built or published.

### Renderer CSP transport restrictions — 2026-11-19

- The main renderer CSP allowed any `http:` and `ws:` destination, although remote server configuration requires HTTPS and the only intentional cleartext use is loopback development.
- Narrowed `connect-src` to HTTPS/WSS plus localhost, IPv4 loopback and IPv6 loopback HTTP/WS. This retains self-hosted TLS endpoints while reducing accidental cleartext exfiltration surface.
- Verification: client tests 162/162, including a CSP policy regression, and `git diff --check` pass. Electron runtime CSP enforcement remains unverified on this host because packaged Electron could not launch against an isolated profile.

### API origin and response-header review — 2026-11-19

- Reviewed Go API CORS and WebSocket origin checks. Mobile CORS reflects only the three exact Capacitor localhost origins and rejects foreign origins at the browser policy layer; API auth remains bearer-based rather than ambient cookies. WebSocket accepts opaque/missing origins needed by native Electron but validates browser origins against the request host/scheme. Tickets are short-lived, single-use, and session-bound; JWT query parameters are rejected.
- API responses set `nosniff`, frame denial and `no-referrer`; media responses additionally disable content execution. HSTS is intentionally supplied by the TLS reverse proxy, and tests assert the Go app does not emit a conflicting policy.
- No new reproducible defect found in this slice. Evidence is source plus existing regression tests; production proxy headers and live Electron/API CORS behavior were not changed or runtime-verified here.
- Latest local checks: desktop client `npm test` 162/162; `npm audit --audit-level=low` 0 vulnerabilities; Go `go test ./...`, `go vet ./...`, and `git diff --check` pass.

### Link-preview test override on the Go server — 2026-11-19

- The Electron-side packaged-process guard did not affect the separately running Go API. Its `LINK_PREVIEW_ALLOW_PRIVATE=1` switch could allow preview fetches to private addresses if accidentally inherited by a production service.
- Go now requires both `SOZVON_E2E=1` and `LINK_PREVIEW_ALLOW_PRIVATE=1`; the CI E2E server sets both explicitly. Updated developer docs and added coverage for the gate.

### Moderation report notification flow review — 2026-11-19

- Traced report creation through the desktop client, Go API, storage transaction, realtime event, push notification, notification panel, and moderator resolution UI.
- Report and moderator notices commit atomically; resolution and reporter feedback commit atomically. Push payload excludes report reason and resolution text. The client escapes moderation table values and renders notification title/body with `textContent`; moderator notifications open the corresponding report and briefly highlight its row.
- Existing store, push-payload, and Go API suite coverage passed in the latest `go test ./...` run. No new defect found in this source/test review; a live push-provider/moderator multi-device check remains outside this slice.

### Moderator suspension permissions — 2026-11-19

- A regression test reproduced that a moderator could remove a suspension imposed by a super admin and could thereby reactivate a suspended moderator account; the endpoint returned 200 without checking the target's current role or who imposed the suspension.
- The API now allows super admins to lift any suspension and moderators to lift only their own suspension of a non-admin account. The store update enforces those conditions atomically, checks that the suspension still exists, and cannot clear a role that became active during the request.
- Regression coverage confirms the moderator is denied without changing state, the super admin can still lift the suspension, and the moderator can clear their own suspension of an ordinary account. The pre-fix test failed with the reproduced 200; after the fix, Go tests, `go vet ./...`, and `git diff --check` pass.

### Atomic ban and identifier blacklist — 2026-11-19

- Found that the ban handler discarded every `AddBlacklist` error and still purged the account. A failed write could therefore leave a banned and erased account with some identifiers still reusable.
- Replaced the split writes with `BanAndPurgeUser`: all identifier HMACs and account purge now share one SQLite transaction. A failed blacklist write or purge rolls back the entire ban. Added a database-trigger regression that forces blacklist insertion to fail and verifies the user's profile and password remain intact and no blacklist row persists.
- Verification: Go `go test ./...`, `go vet ./...`, `go build ./...`, and `git diff --check` pass. No production data or release was changed.

### Atomic account restoration and blacklist release — 2026-11-19

- Found that unban restored the account first and ignored errors from clearing its blacklist. A storage failure could leave a restored account unable to reuse its username or other identifiers.
- Account restoration and release of that user's active blacklist rows now happen in one transaction. Storage failures return 500 and roll back the account restoration; missing/already restored accounts retain the 404 response. Added a trigger-based regression for rollback.
- Verification: Go `go test ./...` passes. No production data or release was changed.

### Atomic moderation approval execution — 2026-11-19

- Found that approval-backed bans and channel deletions were executed before the approval row was marked resolved. A failed status write or concurrent approval could leave a pending request after its destructive action had already run.
- Approval status is now claimed inside the same SQLite transaction as the approved ban/blacklist/purge or channel deletion. If the action fails, the claim rolls back; if another approver already claimed it, the action cannot be repeated. Added a regression proving a failed approved ban leaves both the account and approval pending unchanged.
- Verification: Go `go test ./...` passes. No production data or release was changed.

### TOTP setup-code replay — 2026-11-19

- Found that TOTP activation committed the secret and recovery codes, then ignored the result of recording the setup code's time step. The same code could therefore authenticate once more in the same time window.
- TOTP activation now consumes the verified step in the same conditional update that activates the pending secret. Stale pending setup values fail closed. A store regression confirms the setup step is rejected immediately after activation while the next step remains usable.
- Verification: Go `go test ./...` passes. No production data or release was changed.

### Device-session replacement on login — 2026-11-19

- Found that login deleted previous sessions for the same device key before inserting the new session, and ignored deletion errors. If session insertion failed, the user could lose the working session without receiving a new one.
- New session creation and replacement of stale sessions for the same install now run in one transaction. Added coverage for failed insertion rollback and the successful replacement path.
- Verification: Go `go test ./...` passes. No production data or release was changed.

### OAuth account and identity persistence — 2026-11-19

- Found OAuth paths that ignored identity lookup errors and could treat a database failure as a new user, plus callback paths that ignored session creation errors. Separately, `AddIdentity` could transfer an existing provider identity to another user under a concurrent link/signup race, and OAuth user creation was split across two writes.
- OAuth lookup errors now fail closed, browser callbacks return a visible error when no session/profile can be created, and linked provider identities cannot be reassigned to another account. New OAuth user plus identity creation is transactional. The shared generated-username allocator now propagates database errors and stops after a bounded collision search instead of retrying indefinitely.
- Added store regressions for identity ownership and rollback of a partial OAuth account. Verification: Go `go test ./...` passes. No production data or release was changed.

### Password reset, TOTP replay, and session revocation — 2026-11-19

- Found that Telegram password reset changed the password, revoked each ordinary session, and deleted the verified reset request in separate best-effort writes. Admin sessions were not revoked. The email reset path also ignored storage errors while marking a TOTP step used.
- Telegram reset now atomically consumes the verified one-time request, records password history, changes the password, and revokes ordinary plus admin sessions. Email reset with TOTP commits step consumption and reset together; replay is rejected and storage failures fail closed. Both paths close active user WebSockets after commit.
- Added API and store regressions for session revocation, one-time request consumption, TOTP replay, and rollback when admin-session revocation fails. Verification: Go `go test ./...`, `go vet ./...`, `go build ./...`, and `git diff --check` pass.

### Key-backup KDF input validation — 2026-11-19

- Found that desktop key restore trusted Argon2id memory/iteration/parallelism values embedded in a server-provided salt string and passed them directly to the worker. The legacy PBKDF2 path likewise accepted an unbounded iteration count. A malformed or poisoned backup could make restore consume excessive resources.
- Restore now accepts only the exact Argon2id profile emitted by the writer, bounds legacy PBKDF2 iterations to the server's supported range, and validates Base64, salt/IV sizes, and ciphertext size before running crypto.
- Added a worker-level regression proving oversized Argon2 and PBKDF2 parameters fail before derivation. Client `npm test` passes 163/163. No release or installer was built.

### E2EE ratchet message-gap bound — 2026-11-19

- Found that the live v3 DH-ratchet decryptor used the untrusted message counter to advance the receive chain in an unbounded loop. A malformed/poisoned envelope with a very high counter could monopolize the identity worker and stall E2EE operations.
- The decryptor now rejects non-integer, negative, unsafe, and over-2000 skipped-key gaps before mutating ratchet state. The 2,000-key bound still permits ordinary reordering and lets history sync recover missing messages in order.
- Regression tests confirm malformed/oversized counters fail without changing ratchet state. Full client `npm test` passes 164/164; JS syntax and `git diff --check` pass. No release or installer was built.
- Corrected the ratchet module header: it described this live message path as an unused 3.9 prototype, which obscured its role during review.

### E2EE persisted-ratchet validation — 2026-11-19

- Found that startup deserialized the encrypted ratchet snapshot without file-size, entry-count, or per-state validation. A corrupted local snapshot could allocate excessive memory, import mismatched public/private keys, or restore an oversized skipped-key map that permanently rejects decryptions.
- Added pre-read limits for identity and ratchet state files, bounds on ratchet count and aggregate skipped keys, and validation of P-256 key-pair consistency, chain/key lengths, counters, and skipped-key indices before import. The whole snapshot is still imported transactionally into the worker map: invalid input does not partially replace the active states.
- Added regressions for malformed persisted ratchet snapshots and atomic preservation of existing worker state. Client tests pass 166/166; `npm audit` reports zero vulnerabilities; lint, JS syntax, and `git diff --check` pass. No release or installer was built.

### E2EE identity snapshot import — 2026-11-19

- Found that worker startup silently caught and ignored errors per identity record. A damaged entry could be treated as an absent local key, while valid records before it were already imported; this hid corruption and left partially restored state.
- Identity imports now validate P-256 public/private key consistency and account context, build the complete replacement map first, then swap it atomically. Invalid snapshots fail explicitly and do not import a valid prefix or replace the active map.
- Added a worker regression for a valid identity followed by a mismatched-key identity. Full client suite passes 167/167, lint passes, and `npm audit --audit-level=low` reports zero vulnerabilities. JS syntax and `git diff --check` pass. No release or installer was built.

### Installed desktop visual follow-up — 2026-11-19

- Read-only inspection of installed Sozvon 3.8.7 at the current 3440×1040 display size: the app reported a live server connection, showed the existing 10 friends, and opened the Profile settings panel with its navigation, form, and fixed footer visible. Closed the panel and returned the app to Friends without saving or changing account data.
- No new reproducible defect was observed in this narrow pass. This does not verify unreleased `main`, other themes or window sizes, moderation flows, calls, or the outstanding cross-device history runtime path. No installer or release was built.

### Message-history persistence and pagination review — 2026-11-19

- Traced desktop DM, room, and thread history from renderer loaders through the authenticated Go endpoints into SQLite queries. DM and room history are server-backed and fetched in ID-cursor pages; room history checks membership, thread reads verify the root belongs to the room, and the latest-page merge retains realtime messages arriving during refresh while dropping stale cached rows when the server returns an empty authoritative page.
- No new data-loss or authorization defect was reproduced in this source pass. Client `mergeLatestHistory` regressions and Go API/store coverage exist; Go tests, vet, build and vulnerability scan pass on this checkout. Runtime verification across two live installations remains open because isolated Electron profile writes previously failed with `EPERM`.

### YouTube oEmbed response bound — 2026-11-19

- Found that general link-preview HTML was bounded, but the YouTube oEmbed fallback used `response.json()` and could buffer an unbounded third-party response before parsing.
- Added a bounded stream reader, capped oEmbed JSON at 64 KiB before parsing, and used the same exact-size reader for HTML (512 KiB). Added coverage that verifies oversized response cancellation and that normal oEmbed metadata still works.
- Verification: client tests 168/168, focused link-preview tests 10/10, lint, JS syntax checks, `npm audit --audit-level=low` (0 vulnerabilities), and `git diff --check` pass. No release or installer was built.

### E2EE key-history signature enforcement — 2026-11-19

- Found that desktop treated missing entry hashes and signatures as acceptable in parts of key-history verification. When integrity verification failed, the old path could still return the untrusted entries to callers.
- Added a strict validator for the server's newest-first page (up to 100 records), rejecting oversized responses before doing signature work. Every non-empty record must have a well-formed hash, previous-hash link, timestamp, and signature; the entry hash and signature are checked before the records can reach UI callers. Integrity failures now fail closed and show a warning. Empty legacy histories remain valid without a signature-verifier call.
- Matched the validator's script load order directly before `e2ee.js` and added regressions for valid chains, missing/invalid signatures, broken links, changed hashes, missing verifier, and empty legacy history.
- Verification: client tests 174/174, lint, JavaScript syntax checks, `npm audit --audit-level=low` (0 vulnerabilities), and `git diff --check` pass. A local checkpoint is accepted only if it appears in the page or directly precedes its oldest entry, otherwise the client refuses to show that history and asks the user to verify the key manually. No release or installer was built.

### Installed desktop UI spot check — 2026-11-19

- Read-only inspection of installed Sozvon 3.8.7 at 3422×1044: the Friends screen showed 10 contacts and an active server indicator. Settings opened to Profile with the side navigation, form, and save/cancel footer visible; it was closed without saving. The notification panel opened on a follow-up click, displayed its saved items, and closed back to Friends.
- This verifies only the installed 3.8.7 build and the currently selected theme/ultrawide window. It does not verify the unreleased `main` build, other themes, or runtime flows such as opening notification targets. No profile settings or notification contents were modified, and no release or installer was built.

### Notification message navigation — 2026-11-19

- Found that desktop notifications for room messages and thread replies carried only the room/root target, so clicking them could not open the exact message or apply the existing brief themed highlight. Direct-message desktop toast clicks had the same missing message ID.
- Notification targets now retain the message ID. Clicking waits for the contact/room to open, loads the latest room history if needed, seeks older pages when the target is not loaded, and uses the existing two-second message flash. Thread notifications open the root thread and flash the specific reply. IDs are required to be positive safe integers before they reach a message selector.
- Added four navigation regressions for DM, room history, thread replies, and malformed IDs. Verification: client tests 178/178, desktop lint passes, `npm audit --audit-level=low` reports 0 vulnerabilities; Go tests and vet pass; JS syntax checks and `git diff --check` pass. Packaged Electron runtime navigation remains unverified on this host; no installer, version bump, deployment, or release was made.

### Desktop E2E and renderer policy follow-up — 2026-11-19

- Extended renderer CSP coverage to external HTTPS preview images and loopback HTTP images used by local development; remote HTTP remains disallowed. Network connections remain limited to HTTPS/WSS plus loopback development endpoints.
- The chat E2E used a loopback preview link while renderer policy correctly rejects local/private preview destinations. Replaced that test input with a deterministic public-looking fixture handled only in the E2E IPC harness; production SSRF protections were not weakened.
- `npm test` passes 180/180, `npm run lint` passes, and the complete `e2e-chat` scenario passes against the disposable local API, including links, media, preview removal, profiles, scrolling/history and GIFs. Electron reports safeStorage synchronous API deprecation warnings; these are non-fatal and remain a follow-up for migration to async APIs.
- No installer was built, no release was published, and no production data was changed. Cross-device live-history behavior, full moderation/call matrix and broader installed-app visual/runtime coverage remain open audit items.

### Clean-device encrypted history runtime — 2026-11-19

- Expanded the disposable Electron E2E from same-session messaging to a genuinely clean second profile with a different device key. It now creates DM and room history before that device publishes its prekey, restores the account identity from the password-protected server backup, verifies signed prekeys, checks the room v4 account-level key copy, reads both histories, and replies from the restored device.
- Runtime result: `e2e-multidevice` passes against a fresh loopback Go API/database. During setup, a test-key environment mistake was found: the `.pub` file already contains base64 DER, so base64-encoding its file bytes a second time made prekey signatures fail validation and silently selected the legacy E2EE message envelope. Correcting the E2E environment to use the public key text enabled the intended signed v3/v4 path; production key verification was not changed.
- Full client tests pass 180/180; lint and E2E JavaScript syntax check pass. Synchronous Electron safeStorage API deprecation warnings still appear in the test runtime. No installer, release, production data or production server was changed.

### Legacy room-key backfill runtime — 2026-11-19

- Extended the clean-device E2E to simulate a legacy v4 room message without an account-level sealed key copy. The test confirms the stored envelope initially lacks `accountCopies`, an existing device decrypts the message and backfills its account copy, and a clean second-device profile restores the account identity and decrypts the old room history.
- The new device then replies and the first device receives the reply. `e2e-multidevice` passes end to end against the disposable local Go API/database. No product-code change was required; the harness delays backfill through its API request boundary to observe both states.
- No installer, version bump, deployment, production data, or release was changed. Synchronous Electron `safeStorage` deprecation warnings remain non-fatal.

### Desktop call-flow runtime matrix — 2026-11-19

- Ran `e2e-call`, `e2e-call-in-room`, and `e2e-group-call` against the disposable local Go API with Electron fake media devices. All three passed.
- The personal call verified two-way audio, noise suppression toggle, camera start/stop, mute state, connection quality, and hangup propagation. The room case verified incoming call behavior while in a voice room, confirmation, leaving the room on acceptance, and call teardown. The group case verified three-way connection, shared E2EE verification code, audio in both directions, and that one participant leaving does not end the remaining call.
- Electron printed the known synchronous `safeStorage` deprecation warnings; no uncaught error or EPIPE dialog appeared during these runs. No source product changes, release, installer, or production data changes were made. SFU/TURN relay and screen-share call paths still need separate runtime coverage.

### Moderation notification navigation race — 2026-11-19

- Source trace found that clicking a new-report notification opened Settings and started the default Users tab request, then started the Reports request without waiting for Settings. A slower Users response could overwrite the report list after the target row was opened/highlighted.
- Settings navigation now has an explicit option to suppress the default admin-tab load. The notification route waits until the Settings surface is ready, suppresses that competing Users request, then awaits opening the report. Added regression coverage for async ordering and malformed report IDs.
- Initial verification: client tests 182/182, lint, JS syntax checks and `git diff --check` pass. The full moderator-account Electron E2E was still pending at that point; the Windows app-inventory helper timeout was unrelated to the source regression.

### Moderation notification full-flow runtime — 2026-11-19

- Added an explicit `skipE2EE` option to the disposable Electron E2E helper for scenarios that do not exercise encryption. This avoids opening the interactive key-recovery/2FA prompt during moderation-only UI tests; normal E2E behavior remains unchanged unless a scenario opts out.
- Ran `e2e-moderation-notifications` against an isolated local Go API and disposable SQLite database with a test super-admin protected by TOTP. A new report generated the moderator notification; clicking it opened the exact report and remained on Reports after the async window, with zero competing Users-tab loads. Resolving the report persisted the response, delivered the reporter notification, and clicking it displayed the decision.
- Verification: full client suite 182/182, desktop lint, Biome on the new scenario, JavaScript syntax checks, and `git diff --check` pass. Electron emitted only known synchronous `safeStorage` deprecation warnings; no EPIPE dialog appeared. The local API was stopped. No installed application, release, production data, or production server was changed.

### Room screen-share runtime attempt — 2026-11-19

- Ran the existing `e2e-static-screen` against a fresh local API and isolated Electron profiles. The call and room setup completed, but Windows WebRTC capture returned access denied for both window (WGC) and monitor (DXGI) sources; no first screen frame was produced and the scenario timed out at “показ начался”.
- This is an environment-limited runtime result, not evidence of a product regression: capture never became available to the Electron test window. The local API was stopped; no installed app, release, or production data was touched. Screen sharing remains open for a session where Windows permits capture.

### Atomic eligibility check for moderator-role grants — 2026-11-19

- Found a time-of-check/time-of-use gap: the API checked whether the target was active, then granted the role in a separate operation. A concurrent ban, suspension, or account deletion could race between those steps; granting to a deleting account was not rejected at all.
- Role eligibility, role replacement, and revocation of the target's existing web-admin sessions now happen in one store transaction. A blocked, suspended, deleted, or missing target cannot receive a new role; failures during session revocation roll the role change back.
- Added store coverage for banned/suspended/deleted targets, successful grants, and rollback on session-revocation failure, plus API coverage for rejecting a suspended target. Go `go test ./...` and `go vet ./...` pass. No deployment or release was made.

### Desktop audit continuation — 2026-11-23

- Re-ran the client suite (182/182), Go `go test ./...`, desktop lint, `npm audit --audit-level=low` (0 advisories), and `govulncheck ./...` (no known vulnerabilities); all passed.
- Reviewed screen-share selection, permission policy, native-capture fallback, trusted IPC boundary, and call/room signaling authorization. No new source defect was confirmed. Runtime capture remains unverified because Windows WGC/DXGI denied the isolated E2E capture request. No local LiveKit, Docker, Podman, or TURN service is available here, so SFU and relay runtime scenarios remain open.
- Historical snapshot from before the async safeStorage migration below: the sync calls were still in use at that point. Superseded by **Electron async safeStorage migration — 2026-11-23** at the top of this file.
- Fresh Windows app inventory timed out after the documented retry and helper reset, so no installed-app UI inspection was possible. No installer, release, deployment, or production data was changed.

### Native screen-capture cleanup — 2026-11-23

- Fixed a capture-lifetime defect in the native monitor path: if the user cancelled the second Chromium picker used to capture system audio, or native video-track setup failed, the started native capture could remain alive. The path now releases the native capture and temporary tracks on any setup failure, releases the picker video after successful audio acquisition, and stops unused extra audio tracks.
- Added regression coverage for cancelled audio selection, video-track construction failure, and successful audio acquisition with temporary/extra tracks. Client tests pass 185/185; desktop lint, JavaScript syntax checks, and `git diff --check` pass. Native capture runtime remains unverified here because Windows denied WGC/DXGI in the isolated E2E environment.
- No installer, release, version bump, deployment, or production data change was made.

### Native screen-capture failure recovery — 2026-11-23

- A follow-up review found two additional failure paths: partially initialized captures could leak already-created shared DXGI handles when later setup failed, and a failed `DuplicateOutput` retry after `DXGI_ERROR_ACCESS_LOST` could leave the worker loop dereferencing an empty duplication interface. Shutdown now cleans up partially initialized objects exactly once, retries duplication without dereferencing a missing interface, and treats failure to create the frame-completion query as setup failure.
- `npm run native` compiles the Windows addon successfully and the full desktop client suite passes 195/195. Runtime capture still needs a host/session where Windows grants WGC/DXGI capture; compilation and unit tests do not validate real monitor capture. No installer, release, version bump, deployment, or production data change was made.

### Renderer HTML sink review — 2026-11-23

- Re-scanned renderer JavaScript for `innerHTML`, `insertAdjacentHTML`, `outerHTML`, and `document.write` sinks. Reviewed the data-bearing hotspots in profile cards, room/hub rails, mentions, notifications, and moderation tables. User names, room names, notification text, and mention labels are inserted with `textContent`; status classes use normalized enums; hub/profile image paths are constrained to API media routes and the Go media handlers accept only generated media IDs/extensions and send `nosniff` plus sandbox CSP. Moderation table values use the shared HTML escaper.
- No exploitable user-controlled HTML sink was confirmed in this pass. This remains a source review; it does not replace an adversarial Electron/WebView runtime test. No product code or user data was changed.

### Production edge parity recheck — 2026-11-23

- Read-only HTTPS check of `/api/health` returned 200 and `latestVersion=3.8.7`. The live response still carries duplicate `X-Frame-Options` (`SAMEORIGIN, DENY`), `X-Content-Type-Options`, and `Referrer-Policy` values. The current desktop Go CORS middleware and VPS installer template already set the canonical values, so this points to production still running an older server/edge configuration.
- Preflight `OPTIONS /api/me` from `https://localhost` returned 204 but omitted `X-Device-Key` from `Access-Control-Allow-Headers`; current desktop source already includes it. This can break Android WebView `fetch` fallback and file/push requests, though the normal Android Capacitor HTTP JSON path is separate. No production configuration or data was changed; this remains open until the user's release/deploy process updates the server and the public check is repeated.

### macOS updater temp-directory hardening — 2026-11-23

- Source review found the updater reused a predictable shared temp directory and ignored `chmod` failures. Concurrent updater attempts or another local process could interfere with staged files before archive verification. Each preparation now uses an atomically-created unique 0700 directory, fails closed if permissions cannot be applied, and removes partial staging on preparation errors. Apply refuses to start without the in-memory verified archive metadata and stores the swap script/log beside that staged update.
- The verified ZIP hash is now computed as a stream instead of loading as much as 1 GiB into RAM. After the archive has been consumed by the nonprivileged swap or copied into root-owned staging, its temporary ZIP is removed.
- Added tests for unique private staging directories, streaming SHA-512, archive cleanup in the swap script, and rejecting unverified install requests. Focused updater tests pass 8/8; full desktop client suite passes 188/188. macOS swap E2E is still not run because this host is Windows; no build, installer, release, deployment, or version bump was made.

### Electron IPC trust-boundary recheck — 2026-11-23

- Re-traced the desktop preload bridge into main-process IPC. The main window uses context isolation, sandboxing, and disabled Node integration; registered handlers are wrapped to accept only the trusted top-level renderer file. PiP has a separate, explicit sender policy for frame forwarding/closing, and its own navigation is pinned to the local PiP entry. Permission requests require both a trusted local top-level document and an allowlisted capability.
- No new privilege-boundary defect was confirmed in this source pass. Existing IPC, navigation, PiP bridge, and permission-origin regression tests cover the reviewed policies. Electron packaged/runtime adversarial validation remains unavailable on this host; no build or release was made.

### External link launch failure handling — 2026-11-23

- The main window and OAuth popup passed external links to Electron `shell.openExternal` without handling its Promise. If Windows/macOS could not launch the browser or mail client, the rejection could become an unhandled main-process error. Centralized external launching now validates HTTP(S)/mailto schemes (HTTPS only for OAuth), rejects embedded web credentials, and catches both synchronous throws and asynchronous OS failures with a bounded warning path.
- Added tests for allowed/blocked schemes, credential-bearing URLs, and both failure modes. Focused tests pass 3/3; syntax checks and `git diff --check` pass. No installer, release, version bump, deployment, or production data change was made.

### Production API edge recheck — 2026-11-23 (latest)

- Read-only probe: `/api/health` reports `latestVersion=3.8.7` and `phoneAuth=true`. Preflight `OPTIONS /api/me` from `https://localhost` returns 204 but `Access-Control-Allow-Headers` omits `X-Device-Key`; it returns `X-Frame-Options: SAMEORIGIN`, while source and the current VPS Caddy template specify `DENY`. `nosniff` and `no-referrer` are present.
- This confirms a live server/edge parity gap, but the repository already has the expected CORS and security-header configuration. No production files, settings, or data were changed; correction requires the normal server deployment, which remains outside this audit's authority.

### Production response headers rechecked — 2026-11-23

- Repeated the unauthenticated HTTPS health request and CORS preflight. Production still reports 3.8.7; response headers still contain duplicate `Referrer-Policy` and `X-Content-Type-Options`, conflicting `X-Frame-Options: SAMEORIGIN` and `DENY`, and the preflight still excludes `X-Device-Key`. The desktop client uses the packaged `file:` origin, so this CORS omission is not a blocker for its current request path; the conflicting edge headers remain a server deployment issue.
- The source Caddy template uses its documented delete-then-deferred-set operations, and Go middleware emits the intended canonical values. No source defect was found that would justify a desktop code change. No production configuration was changed.
- Current-source security gate recheck: `npm audit --audit-level=low` reports 0 vulnerabilities, desktop Go `go test ./...` and `go vet ./...` pass, and `govulncheck` (run through its official Go module because the standalone binary is absent) reports no known vulnerabilities.

### Desktop dependency and Go security rescan — 2026-11-23

- Re-ran `npm audit --audit-level=low`, `go test ./...`, `go vet ./...`, and `govulncheck ./...` on the desktop checkout. All passed; npm reports zero vulnerabilities and govulncheck reports no known Go vulnerabilities. These checks cover known dependency/advisory and static test findings, not dynamic penetration testing or the macOS/Electron runtime gaps recorded above.

### Production edge parity recheck — 2026-11-23 (repeat)

- Repeated the read-only checks against the current public server: `/api/health` is 200 and still reports 3.8.7. Response headers still duplicate `X-Frame-Options` (`SAMEORIGIN, DENY`), `X-Content-Type-Options`, and `Referrer-Policy`. Preflight for `/api/me` from `https://localhost` still returns 204 but omits `X-Device-Key` from `Access-Control-Allow-Headers`; the desktop source's CORS allowlist already contains it.
- This confirms the edge deployment gap persists; no production update is authorized or performed here. The user's release/deploy remains a separate prerequisite before the live response can match source.

### Production edge parity recheck — 2026-11-23 (latest read-only probe)

- Rechecked the live API after the desktop async-storage work: `/api/health` remains 200 with `latestVersion=3.8.7`. `OPTIONS /api/me` from `https://localhost` still returns 204 but allows only `Authorization, Content-Type, X-Client-Version`; it omits the desktop/mobile `X-Device-Key` header required by current source flows. The preflight response's `X-Frame-Options` is `SAMEORIGIN` while the repository Caddy template and Go middleware set `DENY`.
- Current source still contains the correct CORS allowlist and canonical security headers. This remains a production deployment/configuration gap, not a source branch fix. Only unauthenticated read-only requests were made; no production writes or deployment occurred.

### Electron safeStorage removal-readiness audit — 2026-11-23 (superseded)

- Historical findings and recommendations before the migration. The source changes, failure handling, ciphertext preservation, key initialization serialization, and verification are recorded in **Electron async safeStorage migration — 2026-11-23** at the top of this file. This is no longer an open compatibility item.

### Remove the remaining synchronous preload IPC — 2026-11-23

- The safeStorage migration had removed its synchronous IPC callers, but preload still used `ipcRenderer.sendSync('app:version')` during initialization. This blocks renderer startup and leaves one avoidable sync IPC dependency before the Electron 46 compatibility boundary.
- A sandboxed preload cannot load local files, so the version is now passed from the main process through `webPreferences.additionalArguments` and read from the restricted `process.argv` field. Updated the shared E2E windows and standalone noise/OAuth scenarios to use the same contract; removed the obsolete main-process handler.
- Added a regression that loads the preload bridge with `sendSync` instrumented to fail and verifies the argument-backed version. Full client suite passes 202/202, lint and `git diff --check` pass; the hidden Electron `e2e-noise` runtime passes. No build, install, version bump, release, or deployment was performed.
