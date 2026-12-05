# Desktop UI audit — 2026-11-13

## Regression pass — 2026-11-28

- Backup audit found the VPS ran API and backup jobs under the same UID. The setup now creates a dedicated `sozvon-backup` user, grants it only read/traverse access to database and media through `sozvon-backup-read`, keeps `secret.key` owner-only, and gives the backup unit only the three required environment values. The backup unit has no network, devices, or Linux capabilities. Setup pauses the API during a validated ownership/mode migration and rejects links/special files/hardlinks. `check.sh` now verifies the service boundary and modes. Full Go tests and vet pass; Git Bash syntax and setup contract pass. Linux systemd runtime validation remains pending; no deployment was performed.
- Follow-up path audit now rejects DATA_DIR/BACKUP_DIR aliases, nested paths, and symlinked path components in the VPS installer; Go store startup rejects a symlinked data root as well. Setup stops both API and any active backup timer/service during permission migration. Go tests, vet, trimmed build, and Git Bash setup-contract pass. WSL is present but has no installed Linux distro, so systemd/Unix permission runtime behavior is still an explicit verification gap.
- Backup media copy now opens Linux sources relative to a pinned directory descriptor with `O_NOFOLLOW|O_NONBLOCK`, checks the opened inode is a regular file, and rejects symlink directories. Non-Linux fallback compares pre-open/open/post-open file identities. Added symlink/FIFO regressions; Windows Go suite, vet, and trimmed build pass, and Linux backup tests cross-compile successfully but cannot run without a Linux distro. gosec v2.30.0 fell from 57 to 55 findings (path categories from 36 to 34); remaining findings are still under review, not declared clean.
- Installer trust review: this machine has no Authenticode private key and no SignPath credentials. The existing approved SignPath release flow is the safe signing path. No SmartScreen, Mark-of-the-Web, UAC, or trust-store bypass was applied; a valid signature can identify the publisher but cannot guarantee that SmartScreen reputation is immediate.
- Installed the current 3.9.0 candidate into `%TEMP%/sozvon-desktop-audit-installed-3.9.0` after the user approved a test install, and confirmed the app launched from that path. The captured app window rendered its Friends empty state without an installer/error dialog. `%APPDATA%/Sozvon/main.log` was not created during this startup; `update.log` reached the normal `latest` state. This is a startup smoke check only: no interactive account/message flow was exercised, and it does not prove the EPIPE regression under the original launcher-close condition. Installer SHA-256: `639708DE6BF8F1B02D74C1434ED2C456EB1E980C2082153DDE091B507C3019C7`.
- Reconfirmed the installer is `NotSigned`. I did not suppress SmartScreen/UAC or alter Windows security. A non-bypass route requires the existing SignPath release signing flow to be configured and approved; even then, SmartScreen reputation is not guaranteed immediately. The temporary install is still present for follow-up runtime checks.
- Closed the SQLite WAL-reset corruption check: the server pins `modernc.org/sqlite v1.63.0`, whose checked-in platform table reports SQLite 3.54.1; the dependency changelog records the WAL reset fix from SQLite 3.51.3. The later SQLite 3.53.3 multi-database rollback issue is explicitly patched in this dependency's vendored engine. The current server code does not use `ATTACH`; its backup uses `VACUUM INTO`. No dependency change was needed.

- Followed up the earlier Windows Firewall pop-up from E2E: both disposable Go API launchers explicitly bind to `127.0.0.1`, hide the helper console, and send logs to files. Added a regression that enforces these conditions (7/7 E2E-safety-policy tests pass). Stopped the stale local test server left on port 3000; verified no audit listeners remain on 3000/3001. No firewall rule or Windows setting was changed. This addresses the test-server network prompt, not the unsigned installer publisher/reputation warning.
- Re-ran the 20 primary Electron E2E scenarios against an isolated localhost Go server with a temporary Ed25519 signing key matching the test client's pinned key and test-only higher request limits. All 20 passed, including E2EE, multi-device history/backfill and status, friends, chats, rooms, threads, themes, layout, calls, phone-link UI, and window persistence. The first run's E2EE timeouts were caused by the test server lacking its signing key; the initial later 429s were caused by default test-server rate limits. Those were harness configuration failures, not product regressions.
- `e2e-look` still prints out-of-window diagnostics for content inside fixed overlays and scrollable areas; its scenario passes. Treat these diagnostics as an imprecise clipping heuristic, not as evidence that those elements are visibly clipped. A more accurate overflow check remains useful test-maintenance work.
- Rechecked the local 3.9.0 installer: Authenticode is `NotSigned`; neither Windows certificate store has a code-signing cert with a private key. The repository's SignPath signing flow has no credentials configured in this environment. Per-user NSIS installation is already enabled. I did not suppress Windows reputation/UAC warnings, remove Mark-of-the-Web, add a local trust root, or disable security controls. A valid publisher signature is the legitimate next step, and SmartScreen may still need reputation even after signing.
- Fresh broad regression after the latest local changes: client tests 303 total / 300 passed / 0 failed / 3 platform skips; `npm audit --audit-level=low` reports 0 vulnerabilities; Go `test -count=1 ./...` and `go vet ./...` both pass. Re-reviewed Electron safeStorage key-rotation behavior: the app stores a newly encrypted ciphertext when rotation is requested and refuses new secret writes on Linux's `basic_text` fallback; no regression found. The local Electron docs' wording about calling decrypt again is inconsistent with its returned plaintext contract, so no speculative code change was made.
- No release, push, or deployment was performed. The separately approved temporary install is documented above; it only passed startup smoke, so deeper installed-runtime validation remains open. Production parity, hosted Linux/macOS gates, and moderator super-admin UI E2E also remain release blockers.

## Windows installer trust and current verification — 2026-11-27

- Rebuilt the current 3.9.0 Windows x64 package into a new isolated `%TEMP%` directory so existing `client/dist` artifacts were preserved. The checker confirms 141 required files, critical ASAR/source parity, Electron fuses, and `latest.yml` version/size/SHA-512. The candidate remains `NotSigned`; it was not launched or installed.
- Fresh read-only production check: `/api/version` still reports 3.8.7. `/api/me` preflight from the actual Electron `file://` origin returns 405 with no CORS grant; the allowed `https://localhost` preflight returns 204 but omits `X-Device-Key` from `Access-Control-Allow-Headers`. Production also returns `X-Frame-Options: SAMEORIGIN` instead of source policy `DENY`; `/api/health` still has duplicate frame/content/referrer headers. This means production has not adopted the checked-in Go/Caddy changes and would block 3.9 desktop renderer API calls that require device-key CORS. No production data or config was changed.
- The Bash VPS contract test could not run on this Windows host because Bash is not installed. Ran six equivalent PowerShell assertions against the exact setup/check scripts; Caddy header removal/replacement, single `DENY` policy, and `X-Device-Key` deployment check all pass. This verifies the checked-in template, not the live server.
- Moderation regression checks pass: 3 API integration cases cover app-session authorization, super-admin 2FA enforcement, and report → moderator notification → resolution → reporter feedback; 6 renderer policy/navigation tests pass. The full two-window UI E2E requires a dedicated super-admin login and TOTP secret, which are absent from this environment, so the complete UI workflow remains unverified.
- Updater metadata now rejects release versions outside a path-safe `major.minor.patch[-prerelease][+build]` form before accepting a signed candidate. The macOS archive-name constructor enforces the same rule, so malformed metadata cannot inject path separators into the download destination. Focused updater/macOS tests pass 16/16; full client suite passes 294 with 0 failures and 3 platform skips; syntax and diff checks pass.
- Checked the local 3.9.0 installer with Windows Authenticode: `NotSigned`. No code-signing certificate with a private key is installed in the current-user or machine certificate stores, no SignPath credentials are present in the local environment, and GitHub CLI is not authenticated. The repository's trusted signing path is SignPath on a version-tag workflow and requires manual approval; this audit is not authorized to publish a release.
- There is no safe local setting or packaging trick that makes this unsigned executable trusted by Windows. I did not disable SmartScreen, alter Mark-of-the-Web, install a self-signed root, or retry the setup. Authenticode is the legitimate way to identify the publisher, but Microsoft's current guidance says a newly signed binary may still show SmartScreen until its reputation builds; a signature cannot honestly guarantee that every warning disappears ([Microsoft guidance](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).
- Fresh desktop verification on this worktree: client tests 296 total / 293 pass / 0 fail / 3 platform skips; lint exits 0 (18 warnings, 5 informational diagnostics); `go test -count=1 ./...`, `go vet ./...`, and `go build -trimpath ./...` pass; `npm audit --audit-level=low` reports 0 vulnerabilities.
- No source edits were needed for this verification. No install, release, push, deployment, or Windows security-setting change was performed.

## Audit checkpoint — 2026-11-27 evening

- Updater audit found that both the launch splash and the in-app updater could start a download based on Electron's parsed feed before comparing its version, artifact name/URL, SHA-512, and size with the signed manifest. Added a fail-closed candidate check before `downloadUpdate()` and generation guards so a late verification cannot start a stale download. Targeted startup/signature checks pass 23/23; full client suite passes 293/293 with 3 skips; syntax and diff checks pass.
- Rechecked the EPIPE reports against current 3.9 source: the exact Electron console-write stack is contained at the console wrapper/uncaught-process boundary, repeated console EPIPE diagnostics are rate-limited, and `main.log` is written without stderr. Existing focused regressions cover those cases; the actual newly packaged installer still has no installed-runtime reproduction because it is unsigned and the running app uses the regular user profile.
- Rebuilt the local Windows x64 3.9.0 candidate after the updater hardening; package checker confirms all 141 required files, byte parity for critical ASAR sources, `latest.yml` size/hash agreement, and Electron fuses. Installer size: 130,366,976 bytes. Authenticode remains `NotSigned`; no install, upload, release, or deployment occurred.
- The user asked to suppress Windows installer warnings. The local 3.9.0 artifact is unsigned; repository policy only issues Authenticode through the release-tag SignPath workflow with manual approval. I will not disable SmartScreen, remove security marks, or bypass Windows warnings. No signing credential or release workflow was used; signing remains an external release gate.
- Renderer-injection pass: moderation rows escape server-provided values before HTML insertion; message/channel/user names in the reviewed room and hub views use `textContent` or fixed SVG fragments. Electron main, PiP, and OAuth windows retain sandbox/context isolation and navigation/open-window guards. No new exploitable renderer injection was confirmed in this pass.
- Revisited the approved 3.9.0 installer check. The current temporary Sozvon candidate is already running against the normal `%APPDATA%\Sozvon` profile; the installer launch timed out without presenting Setup, and no installer process or new install directory appeared. I did not retry blindly or touch the running profile. Fresh installed-runtime verification remains open until the setup UI can be directed to a separate folder and its auto-launch safely controlled.
- Electron was behind the official stable patch: upgraded the 3.9 line from 45.4.1 to 45.5.0 (Chromium 156.0.8078.109). After upgrade, client tests pass 289/289 with 3 platform skips; lint exits 0 with existing diagnostics, and npm reports 0 advisories. Rebuilt the local 3.9.0 Windows x64 package without publishing; package integrity/fuses/ASAR checks pass. [Official Electron 45.5.0 notes](https://releases.electronjs.org/release/v45.5.0).
- Read-only production GETs to `/api/health` and `/api/version` still report latest 3.8.7. Raw response headers duplicate `Referrer-Policy`, `X-Content-Type-Options`, and conflicting `X-Frame-Options` (`SAMEORIGIN` + `DENY`). The checked-in `deploy/vps/check.sh` rejects duplicates, and its contract test passes, but live production does not match the audited source yet. No VPS change was made; deployment parity stays open.
- Revalidated renderer media sinks against the current CSP: capture thumbnails are Electron-generated data URLs, voice previews are server-accepted JPEG data URLs capped at 40 KB, profile/hub/emoji assets resolve against the user-selected API, and link-preview media goes through the internal proxy. `https:` sources remain needed for configurable self-hosted API and SFU endpoints; narrowing them safely requires server/SFU-aware policy generation rather than hardcoding the public production host.
- Fresh Go vulnerability scan reports no known vulnerabilities. Current gosec path-only scan reports G703=28 and G304=10; review found no user-controlled traversal beyond hex IDs/fixed directories/validated directory basenames. Same-UID filesystem replacement races and Linux-only permission semantics remain environment-specific residual checks.
- Profile, hub, and room role colors are now constrained to `#RRGGBB` at write boundaries; optional profile colors can be cleared. Public serializers sanitize or omit malformed legacy values so they cannot become CSS/URL injection in the renderer. Regression tests cover rejected mutations and legacy rows. Full Go suite, vet, and trimmed build pass; client tests pass 289/289.
- Rebuilt the local 3.9.0 Windows x64 package with publication disabled after those changes. Package validation passes: all 141 required files are present, expanded critical ASAR sources match, installer manifest/hash agree, and Electron fuses are enabled. No release, upload, or deployment occurred. A repeat temporary install did not create its target and stalled at a Windows open-file warning; this warning was not bypassed, so installed-runtime verification remains open.
- Fresh client suite: 292 tests, 289 passed, 0 failed, 3 platform skips. Go suite and vet pass; `go build -trimpath ./...` succeeds. `npm audit --audit-level=low` reports 0 advisories. Lint exits 0 with the known 18 warnings and 5 informational diagnostics.
- Re-ran gosec v2.30.0: 59 findings across G124 (3), G202 (13), G304 (10), G505 (2), G703 (28), G704 (1), and G710 (2). Manual review confirms the dynamic SQL findings use fixed identifier fragments/placeholders, the OAuth provider URL is built from a fixed endpoint, and the redirect URI is a fixed local path. File-path findings in upload/media/backup flows still need individual boundary and race review; this scan is not clean and is not treated as release clearance.
- Follow-up path review: upload IDs/media names are constrained to hexadecimal IDs or fixed suffixes; backup source subdirectories are constants and file names come from `ReadDir`, with symlink sources skipped. The VPS setup creates `DATA_DIR` and `BACKUP_DIR` as owner-only (`0700`) and runs both app and backup jobs under the dedicated `sozvon` UID. No path escape to another OS user's files was confirmed. A same-UID symlink replacement race remains outside this isolation boundary, so the findings are classified as deployment-context-limited rather than silently suppressed.
- Remaining scanner categories were checked too: SHA-1 is used by the RFC-compatible TOTP profile and TURN REST credential construction; `Secure` cookie flags depend on direct TLS or the configured reverse proxy's `X-Forwarded-Proto`. These are compatibility/configuration choices, not a reason to disable or blanket-suppress the rules. Backup package tests and `go vet ./cmd/backup` pass.
- The user-approved temporary installer run did not produce a visible setup window or create its target directory. The installed candidate remains unverified; the current Sozvon window is minimized, and screen capture cannot inspect it without restoring/activating the window. No UI input or elevation prompt was bypassed.
- The custom-origin experiment was removed after discovering it would isolate localStorage containing the session, theme, settings, and some E2EE state. Existing file-origin loading and the user's profile remain unchanged.
- Audit continues. Open release gates include installation/runtime and updater flow, Authenticode signing, hosted CI for local `main`, macOS notarized runtime, real display-capture hardware, production parity, and review of remaining G304/G703 file boundaries.

## Native Windows capture review — 2026-11-27

- SQLite durability review found the Go server used WAL with `synchronous=NORMAL`, under which a committed transaction may roll back after an OS crash or power loss. Switched to `synchronous=FULL`, which syncs the WAL on every commit, and added a test that asserts both WAL and FULL are active. Fresh `go test -count=1 ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. This trades write latency for durability of acknowledged messages/history. Go's race detector could not run on this Windows environment because CGO is disabled and no C compiler is available.
- Permission review found the PiP window shared the main renderer's system permission allowlist. PiP only receives frames/title/close controls, so `permissions.js` now restricts system permission requests to `renderer/index.html`; a regression covers media requests and permission checks from `renderer/pip.html`.
- Hardened the DXGI capture addon against malformed JavaScript arguments and invalid cursor-shape metadata. The previous cursor conversion trusted driver-provided dimensions, pitch, and buffer length, and used a potentially unaligned `uint32_t` dereference; it now bounds allocations and row reads, validates the shape type and size, uses `memcpy`, and handles Direct2D bitmap creation failure. Worker-thread exceptions are contained so they cannot call `std::terminate` and close Electron.
- DXGI adapter/output enumeration now stops on any failed HRESULT instead of continuing indefinitely on errors other than `DXGI_ERROR_NOT_FOUND`.
- Validation: permission regressions pass 2/2. `npx node-gyp rebuild` succeeds cleanly with the installed MSVC toolchain; the native addon loads, enumerates the attached monitor, and rejects malformed capture arguments in a smoke check. The complete client test suite passes 276/276, and `npm audit --audit-level=low` reports zero vulnerabilities. `npm run lint` exits 0 and reports 18 warnings plus 5 informational diagnostics.
- Physical capture on a multi-monitor system and actual screen-share runtime remain unverified. No release or install was performed.

## Current checkpoint — 2026-11-27

The desktop audit remains active on local `main` for the 3.9 line; mobile work is still paused and no release/push/deploy was performed. A reliability issue was found in the key-transparency witness feed: it included the current wall-clock time and iterated user hashes from a Go map, so the scheduled witness job could create commits without any key-history change. The export now uses the latest actual `ChangedAt` and sorts user hashes. `go test ./...` and `go vet ./...` pass, including a regression asserting an unchanged export is byte-identical. Release readiness remains unconfirmed: unsigned Windows installer runtime, hosted CI for the local changes, signed macOS runtime, native capture/media, and production parity are still open gates.

## Desktop audit continuation — updater verification and regression gates — 2026-11-23

- Re-reviewed the full Windows/macOS update path from signed manifest fetch through downloaded-file SHA-512 comparison, stale-candidate rejection, ready-state gating, final byte rehash, and install. The reviewed path fails closed when signature/hash verification fails; no updater bypass was confirmed in this source pass.
- Re-ran current client tests (223/223), lint, `node --check` for `main.js` and `startup.js`, and `git diff --check`; all pass. `npm audit --audit-level=low` reports zero known vulnerabilities. Go `test -count=1 ./...` and `go vet ./...` pass.
- The update/install lifecycle still needs packaged Windows runtime validation and macOS runtime validation; neither is claimed by these unit/source checks. No app build, install, release, version bump, deployment, or production access was performed.

## Updater duplicate-check race — 2026-11-23

- The desktop updater allowed another check while the current check was still in `checking` (including the signed-manifest verification window). Concurrent timer, focus, or manual requests could cause overlapping updater events and stale status transitions. `canCheckForUpdates` now blocks `checking` as well as `downloading` and `ready`; retries remain allowed after an error and checks resume after `latest`.
- The state regression covers all blocked/allowed states; focused tests pass 4/4, and the full client suite passes 223/223. Syntax plus `git diff --check` pass.

## CI token least privilege — 2026-11-23

- Workflow review found the desktop build workflow granted `contents: write` globally, including PR jobs that execute client code and E2Es. Restricted the workflow default to `contents: read`; GitHub release uploads now run in separate tag-only jobs with `contents: write`. Build jobs no longer need a write token, and the macOS builder no longer receives an unused write-capable `GH_TOKEN`.
- Windows release artifact upload now carries `latest.yml` and `.blockmap` into the isolated tag-release job along with the installer/checksum. Parsed the workflow with `js-yaml`; verified only the three tag-release jobs request write access. Full CI execution remains pending; no release was triggered.

## Message-feed interruption E2E after runner hardening — 2026-11-23

- Re-ran the previously inconclusive `e2e-feed` against a disposable Go API bound to loopback with file-backed logs and hidden Electron profiles. All checks passed: full history/older-message navigation, keeping the reader's scroll position during incoming messages, reaction rendering, reconnect catch-up for edits/deletes, and both open/closed-chat history recovery. Exit 0 in 22s; no visible window, production endpoint, capture device, or clipboard was used.

## Windows signed-installer manifest consistency — 2026-11-23

- Packaging review found the SignPath handoff selected the first `.exe` in its output directory, regardless of the filename referenced by `latest.yml`. It now requires the manifest's canonical `Sozvon-Setup-*.exe` basename and copies only that exact signed artifact; malformed/traversing names fail closed.
- Also requires the manifest's `files[].url` and top-level `path` to be the same basename, preventing a package whose listed artifact and fallback path disagree. Regressions cover exact filename selection, traversal, and mismatched manifest names. Signed-installer tests pass 7/7, syntax and `git diff --check` pass. A real signed Windows artifact still needs CI/runtime verification.

## Legacy-install cleanup elevation boundary — 2026-11-23

- Security review found a user-writable `HKCU` install path could reach a `powershell -Verb RunAs` recursive delete after a confirmation dialog. This was a confused-deputy/UAC risk: the path could be replaced independently of the installed app. HKCU legacy folders are now recognized only as real, non-symlink directories under Program Files and are removed without elevation; if access is denied, the existing manual-removal warning is shown. Only the machine-wide path sourced from HKLM can request UAC, and unknown cleanup kinds fail closed.
- Added path-boundary, junction/symlink, no-elevation, and unknown-kind regressions; focused tests pass 4/4, JS syntax and `git diff --check` pass. No elevated process or deletion of user/installed files was performed.

## Updater retry/watchdog and display-capture permission boundary — 2026-11-23

- Follow-up state review found a transient updater error during download left `updateStatus.state` at `downloading`; the scheduled retry then exited at the downloader's own active-state guard. Errors now transition to `error` before the single retry, and a successful candidate resets the retry counter. A missing release clears the candidate/verified payload state.
- Startup's renderer watchdog could expire while `isLoading()` remained true, then attach another `did-finish-load` wait instead of revealing the app. It now has bounded load/failure/destroy handling and switches to a small local retry page after timeout or main-frame load failure; listeners are removed and late completion cannot reveal twice. A failure reported before updater checks finish is latched too.
- The session display-capture handler ignored Electron's requesting frame/origin and could hand the selected display source to an unrelated requester. It now grants only the trusted main renderer frame with a local-file origin, a selected source, and a requested video stream; loopback audio is returned only when requested. Focused regressions cover retry transitions, watchdog timeout/failure/destroyed/late-load behavior, and requester/source boundaries.
- Targeted updater/watchdog/display-policy tests pass 22/22; full client tests pass 221/221, lint and syntax checks pass, `git diff --check` passes, and Go `test -count=1 ./...` plus `go vet ./...` pass. The updater's real packaged download/install lifecycle and native screen capture remain unrun here because that would require a build/install or visible capture; no visible E2E, installer, build, version change, release, deployment, or installed-app interaction was performed.

## Signed updater verification concurrency — 2026-11-23

- Found that startup and the updater UI each verified `update-downloaded` independently. A transient manifest failure in one listener could delete the installer while another listener accepted it; late verification could also finish after a newer version had become current, and the install button trusted a boolean without rechecking the bytes.
- Both listeners now share a single verification promise keyed by release version, resolved temp path, and SHA-512 digest. Concurrent callers see the same validation result; a later retry is possible after a transient failure. Replaced bytes or a different version get a distinct key. Cleanup only unlinks a file if it still has the failed attempt's digest, and the install gate rechecks current version and file digest before `quitAndInstall`.
- Startup now rejects a downloaded version that differs from its latest `update-available` version and rechecks after the asynchronous verifier. A generation token prevents stale manifest checks or stale download failures from changing/clearing the current candidate. Regression tests cover concurrent manifest failure, same-instance retry, same-path replacement, version changes, stale startup results, failed verification never installing, and delete-versus-install gating. Targeted updater tests pass 14/14; full client tests pass 213/213, lint and JS syntax checks pass, `git diff --check` passes, and Go `test -count=1 ./...` plus `go vet ./...` pass. No build, version change, installer, release, or deployment was performed.

## Attachment retention and failed-send cleanup — 2026-11-23

- Found that uploads with `used=1` could remain forever even after a failed message insert or deletion; orphan-file cleanup only removed blobs after their database rows disappeared. `resolveAttachments` now validates the complete batch without side effects, then DM/room send paths mark the full set in one SQLite transaction before message insert. A missing upload rolls back the whole mark batch, so the message insert is skipped.
- Added `uploads.orphaned_at` (migration 032). Hourly GC scans DM and room attachment metadata, clears orphan markers for referenced uploads, marks unreferenced uploads, and deletes them plus their files only after 48 hours without a message reference. This exceeds the 24-hour signed URL lifetime. Failed inserts become collectible after the same grace period; referenced history remains available.
- Regression coverage includes later-invalid attachment IDs, batch rollback, insert failure followed by orphan collection, retained message-referenced file delivery, and valid-signature 404 after an orphan is collected. `go test ./...`, `go vet ./...`, `npm test` (209/209), `npm run lint`, `node --check scripts/e2e-lib.js`, and `git diff --check` pass. No build, version change, install, release, or deployment was performed.
- Re-ran hidden `e2e-e2ee` on a fresh disposable loopback API after the upload lifecycle change: DM/room key access, cross-device recovery, ciphertext-at-rest privacy, attachment decryption, and access removal all passed (exit 0, 9s); no screen/media capture was used.

## Room E2E startup diagnosis — 2026-11-23

- Added opt-in `E2E_TRACE=1` startup stage traces and bounded async steps, plus `E2E_ROOM_STARTUP_ONLY=1` to stop after three clients authenticate/connect and finish E2EE setup. This mode does not navigate into a room or invoke camera, screen capture, fullscreen, or screenshots.
- Ran against the disposable loopback API with `E2E_SHOW` unset, 60s per step and 240s scenario timeout. All three clients passed load → session seed/reload → connection → E2EE setup; startup-only exited successfully in 3s (exit 0). The earlier hang was not reproduced, so its exact original cause remains unknown. The full `e2e-room` was not run because its later flow performs media and screen capture.
- Two artifacts from the earlier interrupted run remain: `client/.e2e-profile-19856` and `%TEMP%/sozvon-room-backfill-o9pSlR`; `%TEMP%/sozvon-e2e-19856` was absent on the latest check. Automatic safety review rejected deletion of the two confirmed paths; no alternate removal path was attempted. The successful startup-only run cleaned its own roots.

## Theme, draft, and vault persistence — 2026-11-23

- Ran `e2e-themes`, `e2e-drafts`, and `e2e-vault` sequentially with isolated profiles on a disposable loopback API; all passed. The scenarios cover theme persistence, per-chat drafts and attachment/reply isolation, draft restoration after restart and clearing on send/logout, secret token/key encryption and legacy migration, and returning to sign-in when a protected record cannot be opened.
- Chromium emitted two `GPU state invalid after WaitForGetOffsetInRange` stderr diagnostics during the theme scenario, but it exited 0; no renderer error or modal dialog was observed. No code defect was confirmed from these lines.

## Desktop E2EE end-to-end and test-harness follow-up — 2026-11-23

- Ran the complete `e2e-e2ee` flow against a clean disposable Go API on loopback with an ephemeral Ed25519 signing key and isolated Electron profiles. Verified first-login identity creation, v3 DM ciphertext at rest, readable history after reload, matching peer key fingerprints, attachment ciphertext/name privacy and decryption, room-history access rules, key recovery on a second device, and loss of access to new room messages after removal. All steps passed.
- The run exposed a stale test-only attachment fetch that ignored the configured E2E API URL and always used port 3000. It now uses the same validated `SERVER` target as the rest of the scenario; its failure message also reports only envelope version/copy count/placeholder metadata. Separate `e2e-key-backup` and `e2e-vault` runs passed; `e2e-contrast` and `e2e-menu` passed on the same isolated API.
- Initial failed attempts were harness configuration issues: the E2EE server's generated signing key did not match the renderer's test public key, and later requests reused a rate-limited disposable database. The final run used a matching key and a fresh database. No production account, installed app, package version, release, or deployment was changed.
- Remaining desktop audit work is still open: manual review of all settings sections, real-device call/screen-capture runtime where Windows allows capture, macOS updater execution on macOS, and repeating the public edge-header check after the normal server deployment. The last clause in this historical note is superseded by the background room-history backfill and clean-device E2E recorded in “Background recovery for legacy room history” and the 2026-11-27 continuation below: keys recoverable by an authorized device are now promoted in the background; messages for which no authorized device retains a decryptable key remain unrecoverable.

## Moderation report notification E2E — 2026-11-23

- Ran `e2e-moderation-notifications` against a disposable Go API bound only to `127.0.0.1`, with a generated super-admin account, TOTP enabled, and a temporary SQLite database. The full flow passed: report submission, moderator notification, navigation to the report, resolution, and reporter feedback notification/read state. No real account or production state was used.
- The test API was stopped after the run. Host policy rejected cleanup of the disposable test database at `_tools/sozvon-moderation-e2e-3245649e01234a4cb75e4ed8cb8c5f6e`; the four generated SQLite/key files remain there. No app version, release, or deployment was changed.

## Desktop audit resumed — 2026-11-23

- Confirmed the active checkout is `main`; the audit tree already contains local edits, which were preserved. No release, version bump, installer, or production change was made.
- Re-ran current security gates: desktop client tests 202/202, Go `go test -count=1 ./...`, `go vet ./...`, `npm audit --audit-level=low` (0 vulnerabilities), and `govulncheck ./...` (no known vulnerabilities).
- Reconciled a stale risk note from 2026-11-19: the renderer DNS-rebinding concern for link-preview media is superseded by the `sozvon-preview://` main-process media proxy recorded below. `fetchPreviewAsset` pins DNS to validated public IPs and rechecks each redirect; `fetchPreview` uses the same pinned transport for page metadata. This does not close the broader CSP risk: `img-src https:` still permits HTTPS images from any origin so configurable self-hosted API origins can serve avatars, banners, room backgrounds, and emoji. `connect-src https: wss:` likewise remains broad for configurable API/SFU endpoints. Origin-scoped policies need a design that follows a user's selected server and its SFU configuration; packaged Electron network/runtime smoke testing also remains open.
- Open environment-dependent items remain: real WGC/DXGI capture in a Windows session granting capture, macOS updater execution on macOS, and live server-edge parity after the normal deployment. No current source defect was confirmed in this pass.

> **Audit status:** the initial “Что проверено” section is the 2026-11-13 baseline. The “Не проверено” list below is maintained as current open scope; dated follow-ups retain the detailed history and exact results.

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

## Account-wide desktop presence runtime retest — 2026-11-24

- Re-ran the full `e2e-multidevice` scenario with its disposable API bound to `127.0.0.1`, temporary database/signing key, and isolated Electron profiles. Exit 0 (70s).
- Confirmed that `idle` on one client does not hide the account while its second desktop client is active; both idle clients produce account-level idle; activity restores online; a manual DND status remains intact despite automatic idle events from the other client.
- The same run also passed clean-profile E2EE/history recovery, legacy room-key backfill, DM and room replies, and logout/session invalidation assertions. No production API, installed profile, real capture device, release, or mobile source was used.

## Desktop call and notification runtime retest — 2026-11-24

- The disposable loopback E2E passed for two-party P2P calls (bidirectional mock audio, camera, mute/camera controls, call end), entering a call from a voice room, and ringing/answer cancellation across two devices.
- The separate status/notification E2E passed online/DND/idle/invisible, auto-idle recovery, unread/read behavior, notification settings persistence, navigation, and retry after a transient network failure.
- A five-person SFU E2E was attempted, but this host has neither `livekit-server` available nor a listener on `127.0.0.1:7880`; the scenario explicitly requires LiveKit. Its timeout is therefore environment-inconclusive and is not recorded as a product defect or a pass. Real device capture remains outside this mock-media run.
- The hidden `e2e-room` scenario passed (32s): room messaging/unread, voice calls, role restrictions, call flow, screen-share UI/stop/watch, room settings, and ban behavior. Its native WGC capturer did not find a capturable display and the E2E fallback was used; this does not close real WGC/DXGI capture verification.

## Desktop core runtime retest — 2026-11-24

- Passed on the disposable loopback API: `e2e-chat`, `e2e-unread`, `e2e-typing`, `e2e-x3dh`, `e2e-vault`, `e2e-update`, `e2e-e2ee`, `e2e-key-backup`, `e2e-feed`, `e2e-two-factor`, `e2e-phone-link`, `e2e-sessions`, `e2e-oauth`, `e2e-groups`, and `e2e-hubs`.
- Coverage includes message editing/deletion/reactions/attachments, unread state across devices, typing indicators, X3DH and Double Ratchet, E2EE key backup/recovery, encrypted DM/room history, reconnect catch-up, protected local vault recovery, updater UI, 2FA, phone linking, session invalidation, OAuth, and hub/room flows.
- The admin-report UI E2E was not run because it requires a dedicated test super-admin account plus TOTP credentials. Go tests cover report notification creation, resolution feedback, and read-state APIs; client unit tests cover report-notification navigation. No production admin credentials were used.

## Go dependency security retest — 2026-11-24

- `govulncheck -show verbose ./...` found that the current WebSocket dependency's `newMaskKey` used `math/rand` on code paths used by realtime and upload handling. Updated `github.com/gorilla/websocket` to the upstream `crypto/rand` fix commit (`v1.5.4-0.20240701034025-d67f41855da4`). Also updated `golang.org/x/net` from `v0.60.0` to fixed `v0.62.0` to clear two module-level HTML parser findings.
- Re-ran `go test -count=1 ./...`, `go vet ./...`, and `govulncheck -show verbose ./...`: all pass; govulncheck reports no vulnerable symbols or modules. Re-ran `e2e-multidevice` and `e2e-status` against a disposable loopback API after the dependency updates; both pass.
- The WebSocket advisory record is marked unreviewed by the Go vuln database and its version bounds conflict with the source; the scan was corroborated directly against the pinned module source (`conn.go` used `math/rand`) and the upstream fixing commit. Dependency update is retained as defense in depth.

## Isolated Windows 3.9.0 package candidate — 2026-11-24

- Built an unsigned x64 NSIS candidate into `%TEMP%\sozvon-desktop-audit-3.9.0` using Electron Builder's version override. It did not overwrite the existing `client/dist`, change `package.json`, install over the user's app, or publish artifacts.
- Package integrity check passed for all 138 files derived from the repository's `scripts/check-package.js`; `app-update.yml`, the x64 `uiohook-napi` binary, and native `sozvon_capture.node` are present. The installer is 130,150,404 bytes; `latest.yml` names that exact file and its SHA-512 and size match. The package metadata and updater manifest both report 3.9.0.
- The installer is unsigned, as expected for this local artifact. It has not been installed or launched; packaged startup/update runtime and installation behavior remain open.

## Desktop call and notification runtime retest — 2026-11-24

- The disposable loopback E2E passed for two-party P2P calls (bidirectional mock audio, camera, mute/camera controls, call end), entering a call from a voice room, and ringing/answer cancellation across two devices.
- The separate status/notification E2E passed online/DND/idle/invisible, auto-idle recovery, unread/read behavior, notification settings persistence, navigation, and retry after a transient network failure.
- A five-person SFU E2E was attempted, but this host has neither `livekit-server` available nor a listener on `127.0.0.1:7880`; the scenario explicitly requires LiveKit. Its timeout is therefore environment-inconclusive and is not recorded as a product defect or a pass. Real device capture remains outside this mock-media run.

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

- Native Windows WGC/DXGI screen capture and real camera/microphone behavior in a user-granted device session. Hidden E2Es use fake media; visible capture scenarios are not run without explicit takeover approval.
- macOS updater installation/runtime, Windows installer behavior, and packaged-artifact smoke beyond the recorded packaging checks; this pass does not create or install builds.
- Live VPS/production edge parity after deployment, production auth/session behavior, and cloud/server configuration. All recent runtime E2Es use disposable loopback APIs.
- Visual inspection of all settings/moderation screens across sizes and themes. Hidden E2Es cover selected flows but cannot establish pixel-level behavior in a shown window.
- Remaining hidden E2E gaps are tracked against the scripts in `client/scripts`; targeted typing, unread, X3DH, auth, legacy recovery, the 130-message feed, and account-wide desktop presence scenarios have passing results after the loopback/file-log runner correction. The full call/media flow remains unverified because its later stages request real media/capture behavior; no failure is inferred from that missing environment coverage.

These are explicit environment/runtime coverage limits, not confirmed open P0/P1 source defects.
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
- Cross-device room-history finding: v4 room message keys were initially wrapped only to device-specific signed prekeys, which are omitted from the password-protected account identity backup. New desktop room messages now carry an additional account-identity-sealed key copy, and the Android client can open it with the restored account private key while retaining the device-specific path. The room-message JSON cap is raised from 16 KiB to 1 MiB to accommodate envelopes for all room members/devices, with the existing authenticated message rate limit still applied. Later background recovery now scans legacy v4 history and promotes keys still decryptable on an authorized device; clean-device E2E verified 51-message backfill, old-history decryption, and replies. Only messages for which no authorized device retains a decryptable key remain unrecoverable. This historical item is superseded by “Background recovery for legacy room history” and the 2026-11-27 continuation.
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
- Historical limitation, superseded by “Desktop preview media isolation” below: renderer URL syntax validation alone could not resolve/pin DNS or validate browser-followed redirects. Link-preview images, posters, and direct video were subsequently routed through `sozvon-preview://` to the main-process fetcher, which validates/pins DNS and rechecks every redirect. Do not treat the old browser-media risk as current; broader CSP origin scoping remains a separate open item.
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

### OAuth email-link key-backup sequencing — 2026-11-23

- Desktop OAuth-only signup can reach email linking while the login-time E2EE setup is still loading its local identity. Email linking now waits for that setup, reruns E2EE with the newly established password, and reports whether the protected key backup was actually saved. `setupE2EE` returns that result so the flow avoids a duplicate Argon2 backup write.
- Rebuilt the stale OAuth E2E harness around the current Go server instead of the removed Node server. It uses an ephemeral loopback port, isolated database/profile, mock Yandex provider, generated Ed25519 test signer, and asserts that email linking creates a readable encrypted key backup. OAuth/email/reset E2E passes; clean desktop multi-device history restore and session-management E2E also pass against a signed disposable Go API. Client tests pass 202/202, lint and syntax checks pass.
- The broader E2EE scenario was not completed in this slice. The privacy E2E was stopped before proceeding because that script calls `win.show()` and would surface a window while the desktop is in use. No user-facing app window, installation, release, version bump, deployment, or production data was changed.

### Desktop E2E regression sweep — 2026-11-23

- Continued hidden Electron E2E coverage for chat, groups, calls (direct, in-room, and group), friends, hubs, rooms, drafts, unread state, and vault. All listed scenarios passed. OAuth/email-link, session management, and clean multi-device history restore had also passed in the preceding audit slice.
- Re-ran the full client test suite: 202/202 pass; `npm run lint` and `git diff --check` pass. The room E2E now models unavailable native PiP explicitly and passes without a false missing-IPC-handler error. Windows still denies WGC capture in this isolated session; the in-app fallback flow passes, so real monitor capture remains unverified here.
- The moderation-notification E2E was attempted but did not start because its required disposable super-admin/TOTP credentials were not configured. This is a test-environment setup gap, not a product failure; the same end-to-end moderation flow was previously recorded as passing on 2026-11-19 against an isolated API. No production data or account was used, and no installer, release, version bump, or deployment was made.

### Background recovery for legacy room history — 2026-11-23

> Initial finding; runtime gap closed by the follow-ups below.

- Source review found legacy v4 room keys were promoted to the account-level recovery copy only when an already-authorized device decrypted a message. Normal history loading fetches the latest 50 messages; older pages were untouched until manual scrolling, so a user could leave recoverable history dependent on the last device copy.
- Added a throttled background page scan after E2EE identity and room state become ready. It visits room history in batches of 50, promotes readable v4 device copies to account-wrapped copies, persists per-server/account/room cursors, retries a page if a queued promotion fails, and stops queued work across logout/account changes. It skips messages that this device cannot decrypt and does not upload plaintext or expose keys to the server.
- Initial validation covered renderer syntax, `npm test` 202/202, lint, and diff-check. The >50-message runtime E2E was added and passed in the `Legacy room-history background scanner E2E` follow-up below; interruption/resume was then covered in the next follow-up. No build, version bump, installer, release, deployment, or production write was made.

### Legacy room-history background scanner E2E — 2026-11-23 follow-up

- Closed the runtime gap above with an isolated loopback Go API, temporary SQLite database/signing key, and clean Electron profiles. The test creates 51 v4 room envelopes with account-wrapped copies removed and suppresses ordinary live-message decryption on the existing device so only the background scanner can migrate them.
- Result: B1 stayed outside the room; the scanner promoted all 51 messages; a clean B2 restored the account key and decrypted the oldest message beyond the normal newest-50 page; DM and room history restore/reply passed. A logout while the first queued account-copy request was held stopped subsequent queued writes (one already-entered request was allowed to finish).
- Added `e2e-room-backfill-runner.js` to create/clean the disposable API and test data. Validation: E2E passed (46 seconds), full client tests 202/202, lint, JS syntax checks, and `git diff --check` passed. No installed app, production data, version number, release, or deployment was touched.

### Legacy room scanner interrupted-page resume — 2026-11-23 follow-up

- Changed the backfill cursor from a per-page checkpoint to a per-room boundary persisted only after a complete pass reaches history start or the previously completed boundary. A network error, account-copy failure, or session change now leaves the last complete boundary untouched; completed promotions are safe to retry because the server copy is idempotent.
- The >50-message E2E now lets 50 promotions finish, injects a one-time 503 on the second `before=` history GET, asserts no partial cursor was stored, reruns the scanner in the same profile, and verifies all 51 legacy messages including the oldest are promoted. It also retains a separate logout-during-queued-write check and confirms a clean profile decrypts the oldest message.
- Verification: disposable Electron multi-device E2E passes (49 seconds); client tests 202/202, lint, syntax checks, and `git diff --check` pass. No install, build, release, version bump, deployment, or production data change was made.

### Legacy room scanner high-watermark and logout cancellation — 2026-11-23 follow-up

- Review found the completed-scan cursor stored the oldest message ID. Since room history is paged newest-first, every subsequent startup then had to walk back through the entire room to reach that low boundary, even when there were no new messages. Cursors now use a versioned v2 key and store the newest ID from a fully completed pass. A new run handles IDs above the prior high-watermark and stops at the old boundary; old low-watermark keys are ignored and upgraded by one idempotent pass.
- Extended the disposable >50-message Electron E2E: the no-change pass must issue exactly one history GET and no account-copy writes; one newly added legacy v4 message above the watermark must migrate with one GET/one write and advance the cursor; the following no-change pass must again use exactly one GET and no writes. The clean second profile still restores the oldest legacy message and replies.
- The same runtime check exposed a logout race: `logout()` awaited the vault session deletion before calling `resetE2EE()`, so a queued migration could start during that first asynchronous gap. Logout and server-change now invalidate E2EE identity/session epoch before awaiting vault IO. The isolated cancellation regression confirms exactly one already-entered write can finish and the next queued write is not sent; server state is checked before and after.
- Final disposable `e2e-multidevice` run passes in 62 seconds, including interruption/resume, both cursor bounds, and logout cancellation. Test fixtures deliberately suppress ordinary message decrypt where scanner ownership is under test; the cancellation fixture gates a disposable renderer response only for two test IDs and verifies the persisted server copies. No installed app, build, release, version bump, deployment, or production data was touched.
- Final gates after the fix: desktop client tests 209/209; `npm run lint`; JavaScript syntax checks for the changed renderer and E2E files; `git diff --check`. The E2E runner summary records `e2e-multidevice OK`.

### Moderation UI permission parity — 2026-11-23

- Source review found the desktop moderation panel showed all standard tabs and actions to every moderator, even when the server correctly denied that moderator's missing permission bits. The UI therefore produced avoidable 403 error states and exposed controls that could not succeed.
- Added one shared client capability map matching the server `AdminPerm*` bit values. Tabs now follow their server capabilities; user ban/suspend actions and channel privacy/delete controls only render when their matching edit permission is present. Super-admin approvals and role management remain exclusive to super admins. Server authorization remains authoritative and unchanged.
- Added a role matrix regression for regular users, partial/full moderators, and super admins, plus an integration check that a zero-permission role and an expired session cannot trigger a fallback API tab load. Client suite passes 207/207; moderation source syntax checks, `npm run lint`, and `git diff --check` pass. No build, install, version bump, release, deployment, or production data change was made.

### Moderation audit permission enforcement — 2026-11-23

- The follow-up server route review found `/moderation/audit` filtered moderators to their own rows but never checked `AdminPermAuditOwn`; any role with any active permissions (including a role intended only for viewing users) could read its own audit history despite lacking the audit permission. The handler now returns 403 unless a non-super moderator has `AdminPermAuditOwn`; super admins retain full audit visibility.
- Regression test verifies no-audit-permission denial without exposing audit-row metadata in the error, audit-own moderator sees only their own row, and super admin sees both actors. Rechecked every moderation list/detail and mutation handler: users/channels/reports/appeals use their respective bits; roles and approvals are super-only; suspend/ban and channel changes use their edit bits; the audit gap above was the only missing backend permission check in these handlers. Focused and full Go tests pass; `go vet ./...` passes. No server deployment or production write was performed.

### Startup updater download watchdog — 2026-11-23

- Update-path review found `runStartup` cleared its startup timer on `update-available` and relied only on updater events from there. If `downloadUpdate()` resolved but Electron emitted no progress/downloaded/error event, the startup promise stayed pending and the splash could remain indefinitely.
- Added a separate 60-second download-stall watchdog, reset by download progress. A stalled download now releases the splash and starts the app; successful progress can continue beyond the initial timeout. Regression tests cover no-event timeout and progress-reset completion. Focused startup tests pass 10/10; the full desktop client suite passes 209/209, lint, syntax, and `git diff --check` pass. No build/install/release/deployment was made.

### Settings and session runtime follow-up — 2026-11-23

- Ran `e2e-two-factor` and `e2e-sessions` sequentially through the disposable loopback API runner. Both used a new temporary database; `run-e2e.js` created separate fresh Electron profile/session directories for each scenario. The two-factor settings flow passed enable, invalid/valid TOTP, recovery-code login, and disable. Device settings passed ticket-based second-device linking, immediate revoked-device logout, and password change preserving the current device session.
- The runner built only its ephemeral test API binary in the unique temp directory; it did not package or build the desktop app. Temporary API/database/profile files were cleaned by the runner. These are focused runtime regressions, not a full security certification. No installed app, production endpoint/data, app version, release, or deployment was touched.

### Call flow runtime follow-up — 2026-11-23

- Ran direct-call, call-while-in-voice-room, and multi-device incoming-call Electron E2Es sequentially against a disposable API with fresh profiles. Verified both-way media, noise-suppression toggle, camera on/off, call-quality stats, hangup, leaving voice room on accepted direct call, and stopping the other device's incoming ring after answer. All passed (`e2e-call` 16s, `e2e-call-in-room` 4s, `e2e-call-multi-device` 4s).
- These validate app-level fake-device WebRTC paths only. Native Windows screen-capture/WGC remains environment-limited; the visible full-screen capture benchmark was not run during an active desktop session. No installed app, release, or production state was touched.
- Separately ran the hidden web-mode `e2e-screen-web-stop`; it passed the fallback contract that clicking screen-share again stops the existing web capture instead of starting another. This does not validate native desktop capture.

### Hidden settings and context-menu runtime follow-up — 2026-11-23

- Ran the hidden `e2e-contrast` and `e2e-menu` scenarios sequentially on a disposable API with fresh profiles. Theme contrast passed; context-menu coverage passed for friend/profile actions, own vs. other-user messages, room and member actions, and input selection. Both ran without showing a window or taking over the desktop.
- Together with the settings/account and session scenarios above, this covers selected hidden settings and authorization UI flows; it is not a visual audit of every settings subsection or theme at every window size. No production or installed-app state was touched.

### Hidden auth, key, vault, and updater runtime follow-up — 2026-11-23

- Ran `e2e-oauth`, `e2e-phone-link`, `e2e-key-backup`, `e2e-vault`, and `e2e-update` sequentially through the disposable loopback Go API runner. All five passed with isolated fresh Electron profiles: OAuth/password reset/email linking; phone-link form and server-reported link states; password-login recovery of the same encrypted E2EE identity on a second profile; encrypted local vault persistence/corruption handling; and update-notice flows.
- The first batch exposed a harness-only setup error in `e2e-key-backup`: its direct registration request omitted the disposable server's required invite code and returned 403 before the tested flow began. The fixture now sends `E2E_INVITE`; the rerun passed. No product defect was inferred from the initial fixture failure.
- A mistaken scenario selection of `e2e-target-policy` was identified as a pure helper module, not an Electron E2E. Record this as a test-selection error / not-run scenario, not a product failure. The disposable runner now validates that each named file is a runnable E2E before starting Electron; the pre-validation check rejects that helper immediately. The subsequent real batch wrote a clean `_summary.txt` with all five scenarios OK.
- Visibility review: OAuth only calls `show()` when `E2E_SHOW=1` (unset); phone-link, key-backup, vault, and updater use hidden `openClient` windows, and update screenshots use `capturePage` without showing the window. The privacy E2E was excluded because it explicitly shows a window. These hidden scenarios do not constitute a complete visual or security audit. No installed app, production endpoint/data, app version, build, release, or deployment was touched.

### Hidden presence, notification, and custom-sound runtime follow-up — 2026-11-23

- Ran `e2e-status` and `e2e-custom-sounds` sequentially against the disposable Go API with fresh profiles and hidden Electron windows. Presence checks covered online, DND, idle, offline visibility, automatic idle/return, notification unread behavior, clear-on-open, back/forward navigation, retry after a dropped request, and notification preferences. Custom sounds covered playback routing, persistence after reload, rejecting oversized files, and restoring the default sound.
- Both scenarios passed (`e2e-status` 6s; `e2e-custom-sounds` 2s). This verifies the tested runtime paths and does not establish full production-edge parity. No installed app, release, version bump, deployment, or production data was touched.

### Desktop bearer reset and login regression — 2026-11-23

- The multidevice E2E now checks that logout clears the in-memory `Api.token`, cancels the locally queued account-copy write while allowing the already-sent request to finish, and that a normal subsequent login restores the bearer token and same account profile. The first relogin attempt was a harness error: after logout, the auth form correctly reset its server field to the configured default, while the disposable credentials existed only on loopback. The test now explicitly restores its disposable server URL before submitting the normal login form; it does not contact production.
- Fresh hidden `e2e-multidevice` passed (exit 0, 62s), including scanner retry after a failed page, >50 legacy messages migrated without opening the room, high-water no-op/new-message boundary checks, clean-profile history/key recovery, and logout/relogin assertions.
- Final client gates pass: `npm test` 209/209, `npm run lint`, `node --check` for `app.js`, `e2ee.js`, and the multidevice E2E, plus `git diff --check`. This is targeted desktop coverage, not a complete audit certification. No installed app, build, version, release, deployment, or production data was touched.

### Expired saved bearer on startup — 2026-11-23

- Session/auth review found that the startup `/me` 401 path deleted the saved session but left `Api.token` in renderer memory while returning to the sign-in screen. The bearer is now cleared and E2EE state invalidated before the asynchronous vault delete, so a vault write failure cannot keep the expired credential active in memory.
- Extended hidden `e2e-multidevice` to install a revoked disposable session, reload through the normal startup path, assert both in-memory and persisted credentials are cleared after 401, and then log back into the same account through the normal form. Full E2E passes (exit 0, 63s).

### Revoked device bearer cleanup — 2026-11-23

- Extended the disposable session-management E2E to assert that when a server-revoked device receives the WebSocket 401 and auto-logs out, both its in-memory `Api.token` and persisted session secret are cleared. The hidden `e2e-sessions` scenario passes (ticket-based connection, immediate remote revocation, bearer cleanup, and password change retaining the current device).

### Vault failure during login — 2026-11-23

- Follow-up auth review found `finishLogin()` set `Api.token` before persisting the session in the OS-backed vault. If the vault write failed, the login UI could report failure while the renderer already held an active bearer. Login now persists the session first and only activates the token after that succeeds.
- The hidden multidevice E2E now injects a one-shot vault write failure during `finishLogin()` and verifies the bearer stays empty and the user remains unauthenticated. Combined scenario passes (exit 0, 63s); `e2e-sessions` also passes with remote revoke clearing both the saved session and memory token.

### Rotated-session persistence failure and password-change UI — 2026-11-23

- Tightened the device-session token rotation path: it now writes the returned bearer to the protected session store before activating it. If persistence fails after the server may have rotated/revoked the old bearer, the client runs the normal logout cleanup and presents sign-in instead of leaving the old profile onscreen with a blank or stale credential. Logout now still clears the in-memory profile and routes to sign-in if the vault cannot delete the saved session, with an explicit recovery message.
- Updated `e2e-sessions` to change the password through the real account settings form (including E2EE key-backup rewrap), then inject a vault failure for a rotated token. It asserts token/profile/session are cleared, sign-in is visible, and a normal login with the new password restores the account. The hidden scenario passes without vault IPC errors.

### EPIPE dialog guard recheck — 2026-11-23

- Reconfirmed main-process stdout/stderr and console guards by source review and the focused `test/main-log.test.js` suite (4/4). Sync write EPIPE and async stream EPIPE are suppressed; non-EPIPE console failures still surface, and unexpected stream failures log to `main.log` without writing back to the broken stream.
- Re-ran hidden auth E2Es after the login persistence changes: `e2e-oauth`, `e2e-phone-link`, `e2e-key-backup`, and `e2e-two-factor` all passed sequentially. Process inspection after the prior hidden session E2Es found no runner/device-child processes; installed Sozvon processes were not queried for termination or changed.

### Chat attachments and stalled room-E2E follow-up — 2026-11-23

- Re-ran hidden `e2e-chat`: encrypted image/file transfer, image viewer, and file download passed along with the broader text/link/history flows (exit 0, 45s). Static upload review confirmed the Go API caps uploads at 25 MiB, sanitizes name/MIME, uses random 128-bit IDs and short-lived signed URLs, and validates attachment ownership before associating files with messages. No new attachment vulnerability was confirmed in this pass.
- A sequential `e2e-room` run stalled before its first script checkpoint (“three clients logged in”). The disposable DB shows the three test users and their friendship setup completed, but no hub/room was created; the stall is in hidden client startup/connection/E2EE setup, before call/media assertions. This is an inconclusive harness/runtime result, not a product failure. The runner and its child Electron/server processes were stopped; installed Sozvon was untouched. The runner used separate E2E profile directories but shared its disposable API database across the two sequential scenarios; generated users are scenario-specific.
- Automatic safety review rejected deletion of the exact leftover disposable test profile/temp directories after the interrupted run. No alternate deletion path was attempted; cleanup is still pending in the parent context.

### Legacy encrypted thread-history recovery — 2026-11-23

- Source review found the account-key recovery scanner fetched `/rooms/:id/messages`, whose store query intentionally returns only root messages. Legacy v4 replies in threads therefore never received account-wrapped message keys unless a user manually opened each thread.
- Added opt-in `includeThreads=1` history pagination: the authenticated room-member route returns root messages and replies together in the same bounded ID cursor; the normal room feed remains root-only. Background recovery now opts in and uses cursor key v3 so an existing v2 root-only high-water mark cannot skip old replies.
- Added store regression proving ordinary feed remains root-only while recovery feed includes the reply in ID order. A separate hidden `e2e-multidevice` recovery-only run passed (exit 0, 60s): >50 old root messages migrated, a failed second page did not advance the cursor, resumed scanning reached the old page, and 51 thread replies with the legacy reply beyond the first 50-page boundary were recovered after a 503 retry without opening the thread. Cursor high-water/no-op/new-message assertions also passed.
- The full multi-device run later did not complete its unrelated presence phase: the idle assertion timed out after both disposable renderers sent `status:auto`; diagnostic state showed the second renderer had `socket retry=0`, `Api.online=false`, `state.me.status=online`. The subsequent disposable `/contacts`/health request stopped responding, so effective server presence could not be read. Only the exact disposable API process was stopped; the runner cleaned its current profile. This is recorded as an inconclusive harness/runtime result, not a confirmed presence product bug. One older temporary `.e2e-md-IXt0ds` directory from an earlier run remains untouched.
- Identity recovery review confirmed the client only republishes an identity when the server has no key; mismatched local/server identities fail closed, backups are accepted only when their public identity matches the server, and published-key replacement requires account password and (when configured) TOTP, appends signed key history, and revokes other sessions transactionally. If all copies of the old private identity and password-encrypted backup are lost, legacy ciphertext cannot be recovered without changing the trust model; no plaintext/server escrow was introduced.
- Validation: `go test ./internal/store -run TestMessagesAndThread -count=1` passed; `node --check` passed for `e2ee.js` and `e2e-multidevice.js`. Full Go/client gates remain to be rerun after this slice. No app build, version change, installation, release, deployment, or production access was performed.

### Hidden desktop E2E inventory — 2026-11-23

- Statically screened the selected hidden scenarios for window-show calls, screenshots, camera/microphone capture, and screen capture. Ran `e2e-typing`, `e2e-unread`, and `e2e-x3dh` sequentially through the disposable loopback runner with `E2E_SHOW`, `E2E_SHOTS`, and `E2E_REAL_DEVICES` unset. Results: typing exit 0 (10s), unread exit 0 (9s), X3DH exit 0 (2s). They covered DM/channel/group typing lifecycle and isolation, unread/read persistence and cross-device read state, plus signed-prekey/X3DH/Double Ratchet and v2 envelope flow.
- `e2e-feed` was also selected after the same static screen/capture review. Its send sequence stalls when the disposable API stops responding during an authenticated request, not inside X3DH/ratchet encryption: stage tracing shows prekeys fetch start without a response, and with extra request tracing the same stall moved to a message POST. A direct loopback probe of `/api/health` also timed out during the stall. Root cause was in the test runner: it held the Go API stdout/stderr as pipes while synchronously blocking its Node event loop in `spawnSync(run-e2e)`, preventing pipe-drain callbacks; API slog writes could block handlers once the pipe filled. The runner now binds explicitly to `127.0.0.1`, redirects server logs to a file, labels renderer steps, and saves bounded/redacted client trace output on failures. This diagnosis is strongly supported by the stall moving earlier with added log volume, but the feed scenario has not yet been rerun after the harness fix; its product-level coverage remains pending, not a confirmed product defect.
- Excluded screen/layout/theme/media scenarios whose source calls `win.show()`, screenshots, screen/camera APIs, or otherwise requires visible capture. In particular, no capture device or visible window was opened. After the feed timeout, process inspection found no `e2e-feed`, room-backfill runner, or associated disposable API process; an older temp directory `sozvon-room-backfill-o9pSlR` remains untouched because ownership by the latest run could not be established.
- This inventory supplements the current `Не проверено` scope above; it does not claim a full hidden-E2E sweep. The final loopback/file-log runner changes and conditional E2E-only HTTP trace instrumentation were syntax/diff checked but intentionally not rerun after the Windows Firewall prompt was observed; no UI automation or firewall rule change was performed. No app build, installed-app interaction, version change, release, deployment, or production access was performed.

### IPC capability minimization — 2026-11-23

- Static renderer/preload call-site review found two unused privileged entry points: `desktop.paste()` exposed a `clipboard:read` IPC that returned arbitrary system clipboard text, and `desktop.vault.saveIdentity()` exposed a raw legacy identity-save handler. Current paste UI already uses the renderer's native edit command (`webContents.paste()`); legacy E2EE migration still reads `identity:load`, so that read path remains.
- Removed only the dead clipboard-read and identity-save bridge/handlers. This reduces what renderer script (including a future injection) can ask main to do without changing current paste or identity migration paths. `node --check` and `git diff --check` are used for static validation; no Electron, E2E, API server, GUI, build, or installer was run under the current audit restriction.

### Renderer sinks and navigation boundary recheck — 2026-11-23

- Rechecked executable renderer `innerHTML`/`insertAdjacentHTML` sinks in moderation, profile/status, room lists, composer, forwarding, and theme-picker code. Moderation values and IDs are escaped before template insertion; the other interpolated values in this slice are fixed enums/markup. User message markdown builds DOM nodes and text nodes, and its link parser permits only HTTP(S)/mailto schemes. No new exploitable HTML injection was confirmed.
- Rechecked Electron main-window navigation and external-link handling: top-level navigation is restricted to the exact local renderer/startup-error documents; popups are denied and routed through the HTTP(S)-only external opener; untrusted IPC is rejected unless it comes from the expected top-level local renderer. Permission requests require an allowed permission and trusted main-frame app document. No new source defect was confirmed in these paths.
- Rechecked link-preview media fetch: HTTP(S) only, userinfo rejected, DNS answers checked and the socket pinned to the validated public address, redirects revalidated, bounded time/range/body sizes, and MIME allowlist enforced. No SSRF bypass was found in this static pass.
- Validation was source inspection plus `rg` call-site checks and `node --check`/`git diff --check` on the IPC capability removal. This does not validate Electron runtime behavior or a live production edge. Feed E2E remains pending until an explicit parent instruction permits a rerun; no Electron/E2E process or Go API server was launched for this slice.

### E2E API firewall and pipe-deadlock hardening — 2026-11-23

- The feed diagnostic established a harness defect: the disposable Go API was launched with its default `:PORT` listener (all interfaces) and piped stdout/stderr while the parent Node runner blocked in `spawnSync`. Windows Firewall displayed an inbound-access prompt, and API log writes could block handlers when the pipe filled. This was a test-runner issue, not a confirmed product API or message-encryption defect.
- Both runners that launch a Go API (`e2e-room-backfill-runner.js` and `e2e-oauth.js`) now explicitly bind `LISTEN_ADDR` to `127.0.0.1`, write server output directly to a temporary log file, and hide the server process window. No Firewall rule was added or allowed. The desktop user was unable to use the PC while the prompt was visible; no Windows Security UI automation was performed.
- `node --check` on both runner scripts and `git diff --check` pass. The feed scenario remains pending a later safe hidden rerun; no Electron/E2E or API process was started after this correction, and no build, version change, install, release, or deployment was performed.

### Desktop audit gates after runner hardening — 2026-11-23

- Re-ran the full client suite: 221/221 pass. `go test -count=1 ./...` and `go vet ./...` pass. `npm audit --audit-level=low` reports zero known vulnerabilities.
- `npm run lint` initially found one formatting issue in the redacted E2E failure-log writer; formatted that call and reran lint successfully. `git diff --check` passes. This is a maintenance-only correction.
- No Electron window, E2E scenario, local API server, Windows Firewall prompt, build/install, or production environment was touched in this pass. The feed scenario remains an open runtime check; native Windows capture and packaged/runtime checks listed above remain environment-limited.
- Follow-up dependency scan: `govulncheck ./...` (run via `go run golang.org/x/vuln/cmd/govulncheck@latest`) found no Go vulnerabilities. Go's race detector could not run because this Windows host has no C compiler/CGO toolchain; ordinary Go tests and vet remain clean. This is dependency/source-tooling evidence, not a penetration test or production certification.

### PiP frame IPC payload bounds — 2026-11-23

- The PiP IPC was already restricted to the trusted main renderer, but it forwarded any string payload to the PiP renderer without checking its scheme, encoding, or size. It now accepts only base64 PNG/JPEG data URLs up to 8 MiB. The current voice preview sends JPEG frames and remains within the intended contract.
- Added policy regressions for PNG/JPEG acceptance, external/HTML/malformed payload rejection, non-string input, and oversize frames. Focused IPC tests pass 4/4; the full client suite passes 222/222, `node --check main.js`, and `git diff --check` pass. No visible window, server, or capture device was used.

### Login cache misses and additional hidden E2Es — 2026-11-23

- The full email-registration journey exposed a benign but noisy `identity-vault:cache-open` rejection after logout/relogin: a local plaintext cache encrypted under the prior identity key was retried under the current identity. AES-GCM authentication failure is now returned as a cache miss; the renderer drops the stale value and decrypts the message again. The identity-vault durability regression covers valid cache round-trip and tampered-cache miss. The full journey passes after that fix and emits no cache-open IPC errors.
- Corrected the disposable runner and journey fixture: the runner now provides an isolated empty mail-code file and the journey supplies its configured invite code; the scenario now treats an empty outbox as no code sent. `e2e-journey` passes end-to-end.
- Additional hidden E2Es passed: feed history/interruption (130 messages), vault persistence, phone-link form, key-backup restore, sessions/revocation/password change, groups, hubs, drafts, friends, chat, privacy, contrast, and updater UI state.
- `e2e-moderation-notifications` did not run because it requires an explicitly provisioned disposable super-admin username/password/TOTP secret; no production/admin credentials were read. `e2e-compat` requires an old-version install path. `e2e-image-menu` stopped before clipboard interaction because Windows denied creating its nested temp download directory. These are test-environment gaps, not recorded product failures.
- Caution: `e2e-static-screen` itself forces `E2E_REAL_DEVICES=1` and was mistakenly included despite the outer environment flag being cleared. WGC emitted repeated `CreateForWindow failed` errors and the scenario recorded one outbound frame to its second disposable local E2E client. No screenshot/recording was saved; the runner and both clients exited. Do not rerun this or other real-screen/device capture scenarios without explicit approval. This pass corrects the earlier audit wording: native WGC behavior is still not validated.
- Added a runner preflight that detects scenarios enabling real devices/screen capture, showing windows, or accessing the system clipboard. It rejects those scenarios unless the operator explicitly sets `E2E_ALLOW_UNSAFE_DESKTOP_TESTS=1`; unit coverage verifies all three hazard classes. The status and 2FA E2Es also pass with the loopback runner.
- The mocked OAuth/email E2E passes: Yandex login/registration, invite gating, profile avatar flow, email linking, password reset, and password login. The image-menu E2E download directory now uses its isolated profile when available; the scenario remains unrun because it reads/writes the shared OS clipboard and is blocked by the safety preflight unless explicitly enabled.
- Final client gates for this pass: 223/223 tests, lint, syntax checks, and `git diff --check` pass. Go tests/vet and npm/Go dependency vulnerability scans remain clean from the immediately preceding audit gate. No version change, build, install, release, or deployment was made.

### Release tag and package version guard — 2026-11-24

- Workflow review found release tags could run a 3.9 tag against stale `client/package.json` metadata (still 3.8.7), yielding an incorrectly versioned installer. Added a fail-closed version check to the Windows and macOS builder jobs. Branch and PR builds remain unaffected; a tag such as `v3.9.0` now requires package version `3.9.0` before packaging starts.
- Added three regressions for branch refs, matching tags, and stale/malformed tags. Full client suite passes 233/233; lint and `git diff --check` pass. Workflow structure was parsed and inspected: only tag-gated release jobs have `contents: write`; no CI run or release was triggered.
- Source package version remains 3.8.7 until the 3.9 candidate is ready. No release was published.

### Final regression and dependency gate — 2026-11-24

- After the release guard landed, re-ran `npm test` (233/233), `npm run lint`, `npm audit --audit-level=low` (0 vulnerabilities), Go `test -count=1 ./...`, `go vet ./...`, and `govulncheck ./...` (no vulnerabilities). `git diff --check` is clean.
- These checks keep the desktop candidate locally auditable; Windows install/startup smoke, macOS runtime, real Windows capture, local LiveKit SFU, and a CI run still need their respective environments. No production, user installation, or release was touched.

### Packaged Windows startup probe — 2026-11-24

- Started the isolated 3.9.0 `win-unpacked\Sozvon.exe` with a fresh `--profile=Audit39`, temporary APPDATA/LOCALAPPDATA, hidden window, and headless flags. The process remained alive after 25 seconds but created no `main.log`; that file is only written for main-process errors, so this result does not establish renderer readiness or successful UI startup. The exact candidate process tree was terminated after the probe. No installed profile or production account was opened.
- The packaged Windows install/startup smoke remains open and requires a controlled visible/interactive run. Do not count the headless probe as a pass.

### Real closed-pipe EPIPE integration probe — 2026-11-24

- In addition to the four focused unit regressions, ran a disposable Node main-process surrogate with 200 large console warnings, then closed both parent stdout/stderr readers while writes were active. The child exited 0 with no uncaught exception or modal path. This directly exercises asynchronous EPIPE delivery over OS pipes; it does not by itself certify every Electron launcher/runtime.

### Visible Windows 3.9 packaged runtime smoke — 2026-11-24

- Launched the unpacked Windows x64 candidate in a new named `--profile=CodexAudit3_9_20261124`; its window visibly loaded the packaged renderer and displayed version 3.9.0. The first-run legacy-copy prompt was dismissed with “Не сейчас”; no old or installed copy was removed.
- Verified login → phone-registration help modal → registration form. Typing only a synthetic phone-format value (`+1 555 555 0100`, not submitted) correctly removed the email-code field. No credentials were entered, no authentication or account creation request was sent, and no production account was used.
- Closing the window hid the candidate in the tray, so I terminated only its verified temporary-path process tree. The five processes under `C:\Program Files\Sozvon\Sozvon.exe` remained present. The candidate was not installed or released.
- The isolated test profile remains at `%APPDATA%\Sozvon-CodexAudit3_9_20261124` (112 generated files). Automatic review rejected the requested recursive cleanup; no alternate deletion method was attempted. The profile contains no credentials and the synthetic phone was not submitted.
- This closes unpacked startup/login/phone-registration visual smoke only. Installer install/update behavior remains open.

### Reproducible moderation-notification E2E fixture — 2026-11-24

- The moderation-notification UI E2E previously depended on manually supplied `E2E_ADMIN_*` TOTP credentials. The disposable API runner now provisions a unique test admin using its normal registration and 2FA endpoints, restarts only its own loopback API so the normal `SUPER_ADMIN_USER_IDS` bootstrap promotes that account, and injects the temporary fixture credentials only into that E2E process.
- Verified the full path twice after the runner change and once again after formatting: report submission → moderator notification → exact report navigation (without competing Users-tab load) → resolution → reporter feedback notification. Latest run exits 0. No production account, secret, API, or database was used.
- On the first attempt the harness misread Windows child termination (`signalCode` vs `exitCode`) and stopped before launching Electron. Corrected the Windows termination-state check; repeat runs pass. `node --check`, Biome check, full client suite (233/233), and `git diff --check` pass.

### GitHub Actions workflow static validation — 2026-11-24

- Validated `.github/workflows/build.yml` with `actionlint` v1.7.7. It reports no workflow errors. This is static validation only; the updated workflow has not yet run on GitHub CI.

### Additional desktop regression coverage and E2E preflight corrections — 2026-11-24

- On the isolated loopback API, chat, drafts, friends, groups, hubs, sessions/revocation, 2FA, status, typing, unread state, E2EE, multi-device history/key recovery, vault durability, OAuth/email auth, phone-link UI, feed reconnect/history, updater state, contrast, custom notification sounds, rail geometry, and cross-chat/thread scenarios passed.
- The sound-quality E2E itself had a stack overflow because it spread a long audio sample array into `Math.max`. Replaced spread-based peak/tail measurement with reductions; `e2e-sounds` then passed across every generated sound.
- E2E safety preflight previously missed `new BrowserWindow({ show: true })` and accepted the helper `e2e-device-child` as a standalone scenario. It now identifies visible BrowserWindow construction and rejects helper-only scripts before launching them. Unit coverage, syntax checks, and lint pass for the changed safety policy/runner/sound script.
- One early mistaken helper launch created `client/undefined.tmp`; system review rejected deleting it, so it remains as a local generated artifact. The test only touched its isolated disposable account and profile; no installed app, user data, clipboard, production API, or credentials were used.
- `e2e-window` was not rerun after the preflight correction because it explicitly opens a visible window. Installer install/update, macOS runtime/updater, GitHub CI execution, and real-device Windows capture/media remain open release gates. No release was published.

### Restored-session E2EE password prompt and call regressions — 2026-11-24

- Static/runtime tracing of the SFU smoke found that token-restored sessions call `setupE2EE()` without the login password. If the local identity and server-published key are both absent, the client generated a key and attempted `/me/key` without the required account password; the API correctly rejected it, but the user saw the misleading toast “Шифрование: Неверный пароль”. The flow now opens the existing key/password unlock prompt before generating or publishing the first identity. A policy regression covers restored session, supplied password, already-published key, local key, and passwordless-account cases.
- `e2e-e2ee` and `e2e-sessions` passed after this correction. P2P call, voice-room call handoff, and call on multiple devices also passed with fake media. The previous `e2e-sfu` run did not test SFU: the local runner had no `LIVEKIT_URL`/credentials, so the server selected P2P and the SFU assertion timed out. The runner and direct SFU script now fail fast with the missing prerequisites; a test covers this gate. SFU remains unverified until local LiveKit is configured.
- Client unit suite passed 233/233 before the new E2EE regression was added; focused E2EE/safety tests currently pass 8/8. Full suite/lint/Go gates are being rerun against this final desktop audit delta.
- Push-to-talk E2E uncovered a duplicate `ptt:names` IPC handler: the shared harness installed a stub and the scenario installed its functional handler, which made Electron abort during module load. The test now replaces the stub explicitly; full mocked PTT call E2E passes. The real global-key test uses OS-level synthetic input and is classified by preflight as unsafe, so it remains unrun without an explicit isolated session.

### Rebuilt Windows 3.9.0 release candidate — 2026-11-24

- Built unsigned x64 unpacked app and NSIS setup from the current worktree into `%TEMP%\sozvon-desktop-audit-3.9.0-current`, using Electron Builder's version override; source package stays at 3.8.7. No installed copy, production data, release tag, or GitHub publishing was touched.
- `app.asar` reports package 3.9.0, contains 643 files including the E2EE restored-session password fix, and has no missing required renderer/main-process files. `app-update.yml`, `uiohook-napi.node`, and `sozvon_capture.node` are present.
- `latest.yml` and the setup agree on 3.9.0, exact installer size (130,150,359 bytes), and SHA-512. This validates packaging integrity, not installation, Windows SmartScreen/signature, or runtime upgrade behavior; those remain open.

### Desktop UI audit continuation — 2026-11-24

- E2E button-sweep review found its own reliability defects: it counted controls inside collapsed settings blocks, left camera/color/theme/E2EE dialogs open between clicks, lost dynamic controls when labels changed after successful actions, and always printed “Все проверки пройдены” even when the report contained blocked/gone controls. The sweep now restores those transient states, uses stable keys for password-eye and message-pin controls, skips only explicitly mutually exclusive/destructive actions, and fails if any non-skipped control is actually blocked, gone, dead, off-screen, or errors.
- Safety preflight now blocks the desktop OS display picker/screen-capture controls (including voice-room controls) and only permits a named safe subset when that subset excludes them. Unit regression covers full rejection, safe subset, screen-picker subset, and voice-room detection. This addresses the discovered case where an ordinary “канал:” filter still clicked a voice-room screen-share control.
- Isolated visual/button sweeps passed for Friends (online/all/incoming/sent/blocked/add), personal chat, text-room controls, settings (profile/appearance/sound/notifications/account), and moderation channel members. No new product UI defect was confirmed in those focused runs. The dedicated “open chat without voice” control is covered by `e2e-room.js`; its complete scenario is safety-blocked because later steps deliberately perform real desktop capture.
- A broad pre-fix voice-channel sweep emitted WGC/DXGI “not capturable” errors. No successful capture/frame, screenshot recording, or external recipient was confirmed. The safety gate is now in place; screen-share runtime remains unverified and was not retried.
- Current local gates after these harness fixes: desktop `npm test` 236/236, `npm run lint` clean, `npm audit --audit-level=low` 0 vulnerabilities, Go `go test -count=1 ./...` and `go vet ./...` pass, and JavaScript syntax plus `git diff --check` pass (Git reports existing LF/CRLF normalization notices only).
- The 3.9.0 Windows installer remains unsigned and has not been installed or released. Outstanding release evidence includes installer install/update, GitHub Actions run, macOS runtime/updater, real Windows screen capture/media, configured LiveKit SFU, and external production-edge deployment/header parity. Desktop audit remains in progress; mobile audit remains paused; no release or production change was made.

### Installer process-scope safety and feed E2E retest — 2026-11-24

- Installer audit found `free-files.ps1` matched every process named `Sozvon.exe` even when it ran outside the target install directory; the fallback also issued global `taskkill /IM`. Both paths could close another copy of the application. Process selection now requires the executable path to equal the selected install path plus `Sozvon.exe`; this also prevents a broad selected folder from matching unrelated processes. If PowerShell cannot safely inspect it, installation stops with an explanation rather than killing processes globally.
- Added installer regression tests for path-scoped process matching and rejection of global taskkill. `npm test` passes 238/238; PowerShell parser accepts `free-files.ps1`; `git diff --check` reports only existing line-ending normalization notices.
- Re-ran the previously stalled feed E2E after loopback/file-log runner hardening. It now passes end-to-end: 130-message pagination and anchor preservation, jump to the oldest message, image transfer/reaction without DOM replacement, no scroll jump on new messages, recovery of missed edit/delete/new messages after disconnect, and room-history catch-up.
- Desktop audit remains in progress. Installer install/update still needs an isolated interactive runtime check; GitHub CI history is currently unreadable from this host (`gh` has no auth and anonymous GitHub API returned rate limit 403). macOS runtime, real capture/device grants, configured SFU, and production edge deployment remain environment-dependent gates. No install, release, production call, or deployment was made.

### Windows package rebuild, call E2E, and branch audit — 2026-11-24

- Rebuilt the unsigned Windows x64 3.9.0 candidate after the installer safety change. NSIS compilation succeeds. Revalidated the package: 643 ASAR entries, required main/renderer assets, native screen-capture module, and `latest.yml` version/size/SHA-512 match (installer 130,150,824 bytes). This remains a package-only check; installer was not executed.
- Safe desktop call E2E passes on the disposable loopback API: incoming/outgoing call establishment, bidirectional fake-media audio, noise suppression toggle, camera video, mute state, quality stats, and clean hangup. `e2e-themes` was deliberately not launched because its preflight correctly identifies a visible application window.
- Repeated release gates pass: client tests 238/238, lint, npm audit (0 advisories), Go tests, and Go vet.
- Read-only Git comparison found `main` and `origin/main` diverged from common commit `d31e430`: local `main` is 103 commits ahead, remote `main` has five commits that only update `transparency/key-history.json`. This is not a source deletion on the remote; the remote has not received the local audit commits. No merge, cherry-pick, push, or rewrite was performed. The witness file change must be reconciled before eventual publishing.
- GitHub CI status remains unavailable: local `gh` is unauthenticated and anonymous API returned 403 rate limit. This is not treated as a green CI run.
- `govulncheck ./...` rerun: no known Go vulnerabilities. Further runtime checks: `e2e-call` passes with fake media; `e2e-multidevice` passes (70s), including history recovery, 51 old thread replies, 503 retry/cursor behavior, clean-profile history restore and reply, cross-device status, session revocation and vault-failure login safety. The hidden run emitted an AudioContext device warning; all assertions passed.

### LiveKit SFU runtime safety probe — 2026-11-24

- Downloaded the official LiveKit Windows v1.13.11 binary into a dedicated temp directory and verified its SHA-256 against the checksum published with the official release. Its documented dev mode uses only disposable test credentials; no production address/key was used.
- The first server launch exposed UDP 7882 on a global IPv6 interface despite `--bind 127.0.0.1`; a TCP-only attempt still exposed TCP 7881 on `::` and UDP 7882 on IPv6/LAN. Both temporary processes were stopped immediately before starting any SFU E2E or opening a room. No firewall rule was changed, no screen capture ran, and no external peer was connected. LiveKit process/port runtime remains unverified under the current host network behavior.
- Added a guarded `E2E_SFU_SKIP_SCREEN=1` mode that excludes only the marked real-screen-capture block; the safety preflight rejects the ordinary scenario and permits the mode only when both guard markers exist. Its regression test verifies that removing a guard marker blocks the run. Full client suite now passes 239/239; lint and `git diff --check` pass.

### Desktop audit — E2E launch guard follow-up (2026-11-24)

- Found that the dedicated audit runner enforced E2E safety preflight, but the shared `scripts/run-e2e.js` entry point bypassed it. The shared runner now validates scenario names/files, rejects helper-only scripts, checks SFU prerequisites, and blocks real screen capture, visible windows, clipboard use, and synthetic system input before launching Electron. Hazardous scenarios require an explicit `E2E_ALLOW_UNSAFE_DESKTOP_TESTS=1` opt-in.
- Added regression coverage and put the preflight module/test into the standard Biome lint/format commands. The harmless sound E2E passes through the shared runner; the screen-picker and helper scenarios are rejected before Electron starts.
- Current client suite: 240/240; lint, Go tests/vet, `npm audit` (0 advisories), `govulncheck` (no known Go vulnerabilities), and `git diff --check` pass. The audit remains active; installer runtime, current GitHub CI, macOS runtime, real Windows capture/media grants, LiveKit SFU, and production edge deployment remain open.

- Follow-up audit of all `scripts/e2e-*.js` found an environment-driven bypass: `E2E_SHOW=1` and `E2E_REAL_DEVICES=1` were consumed by shared helpers, so source-only checks could miss visible windows or real media. The preflight now checks those inherited env flags when the selected scenario uses the helper/media path. Verified both flags are rejected by `run-e2e.js` before Electron launch; added unit regressions. Fresh full client suite is 240/240; lint, Go tests/vet, npm audit, govulncheck, and diff check pass.

### Desktop/server upload security audit — 2026-11-24

- Source review found uploads were buffered fully in memory (up to 25 MiB per concurrent request), stored with mode 0644, and written with truncating `WriteFile`. Upload handling now streams through `MaxBytesReader`, uses exclusive file creation, syncs and closes before metadata commit, applies 0700 to the upload directory and 0600 to new files, and removes partial/rejected files. `CreateUpload` now keeps insert/read within one SQLite transaction.
- When metadata persistence fails, the handler checks whether the row is definitely absent before deleting bytes. An uncertain commit keeps the file until the next orphan reconciliation, avoiding a committed database row pointing to missing history. Tests cover successful upload/name sanitization, oversized-body cleanup, DB-unavailable reconciliation, and Unix permission expectations (the mode assertion runs on Unix).
- `go test -count=1 ./...`, `go vet ./...`, `govulncheck` (no known vulnerabilities), and `GOOS=linux GOARCH=amd64 go build ./...` pass. Linux runtime tests could not run here: WSL has no installed distribution. No production data or server was touched.
- A follow-up response-header review found that a hostile upload filename could inject extra `Content-Disposition` parameters because `filename*` used the URL-path escaper. Added a dedicated RFC 5987 encoder and a regression using semicolon/quote/star characters; Go tests, vet, and Linux cross-build remain green.
- The API had a global 30-second handler timeout with no upload exception, which could return 504 during a slow but valid file transfer. Added a route-specific 10-minute timeout for POST `/api/uploads` and a read deadline on the incoming body; other requests retain their 30-second timeout. Middleware regression verifies upload can exceed the normal budget while ordinary API requests still time out as before. Go tests/vet pass.

### Media cleanup integrity follow-up — 2026-11-24

- Audit found startup/hourly orphan cleanup omitted `hub_emojis.file` from the database reference set, so uploaded custom channel emoji could be deleted despite remaining in use. Added the missing reference query and a store regression.
- Cleanup could race with the interval between writing a new upload/media file and committing its database reference. Unreferenced files now receive an 11-minute age grace (longer than the 10-minute upload deadline); IDs deleted transactionally by upload GC are passed through for immediate cleanup.
- Avatar, banner, room-background, and hub-icon replacement/deletion now commits the DB reference change before removing old media. DB errors return 500 and preserve the prior media; failed replacements remove their new unreferenced file. File deletion validates generated media IDs. Added DB-failure and orphan-grace regressions.
- Fresh `go test -count=1 ./...`, including an end-to-end cleanup regression that keeps a DB-referenced hub emoji, `go vet ./...`, and Linux cross-build pass. The repository-wide secret-pattern scan found only three untracked disposable E2E signing keys under `server-go/_tools/`; `git ls-files` confirms no credential/key files are tracked. Those generated files were left untouched. No production server, data, or release was changed.

### Key-transfer memory and overwrite limits — 2026-11-24

- Server statement coverage review found the authenticated device-key transfer handlers had no direct API tests. Inspection confirmed an authenticated client could fill a process-global map with unique 16 KiB entries for their 10-minute TTL, and a colliding transfer ID could replace another user's pending transfer.
- Added a per-account limit of 10 uploads/minute, a 1,024-entry cap on active transfers, rejection of cross-account ID collisions, and regressions for one-time owner-only retrieval, rate limiting, and the global cap. The account soft-delete flow now also has coverage for confirmation, password verification, retention window, and successful restore.
- `go test -count=1 ./...` and `go vet ./...` pass; Go server statement coverage moved from 22.2% to 22.9%. `go test -race` could not execute because this host has no C compiler (`gcc`) for cgo; ordinary tests are unaffected. Server coverage remains an open audit signal and is being expanded by security-sensitive flow, not treated as proof of overall completeness.
- Review also found the unauthenticated key-transparency snapshot had no request limit while loading and regrouping the full history. It now allows four requests/minute per client IP; a regression confirms the fifth request is rejected. The full snapshot remains intentionally available to the external witness consumer, so its large-history memory profile remains a separate scale check.
- Почтовая идентификация была чувствительной точкой: активной сессии и кода на новый адрес хватало, чтобы привязать или отвязать email. Это позволяло при угоне сессии заменить адрес восстановления и затем сбросить пароль. PUT/DELETE теперь требуют текущий пароль, а при включённом TOTP — одноразовый код; аккаунту без пароля нужен вход не старше 10 минут. Проверка стоит до расходования кода привязки, попытки ограничены rate limit. UI запрашивает пароль/TOTP в тематическом диалоге, DELETE передаёт тело запроса.
- Добавлены серверные регрессии для неверного/верного пароля, свежей/просроченной passwordless-сессии и сохранности email при отказе re-auth. `go test -count=1 ./...`, `go vet ./...`, клиентские тесты 240/240 и lint прошли. Кандидат 3.9 нужно пересобрать после завершения аудита; релиз не выпускался.
- Проверка авторизации по ID нашла пропуск в `POST /api/rooms/{id}/read`: endpoint менял состояние чтения без проверки членства, а произвольный большой `lastId` позволял заранее пометить будущую историю прочитанной. Добавил обязательную проверку членства и проверку курсора: он должен быть нулём или существующим сообщением этой комнаты. Регрессия покрывает постороннего пользователя, поддельный будущий ID и штатного участника; Go tests/vet проходят.
- Проверка изменений каналов выявила ещё одну эскалацию прав: любой участник мог создать комнату в канале, хотя изменение комнат и управление ими ограничено владельцем/менеджером. Теперь `POST /api/rooms` для существующего канала проверяет менеджерские права до создания и приглашения участников; regression проверяет отказ обычному участнику и успех менеджера. `go test -count=1 ./...` и `go vet ./...` прошли.
- В сценарии создания событий участник с правом писать мог подменить событие другого пользователя, задав то же название: старое удалялось до создания нового. Теперь сервер сначала авторизует каждое совпадение; без права автора/управления запрос отклоняется, а прежнее событие остаётся. Добавлен тест с ролью «только запись»; Go tests/vet прошли.

### Hub ban enforcement — 2026-11-24

- Authorization review found that direct-add endpoints for hub and room members could restore a banned user, bypassing the ban check applied to invitations. Both paths now validate the complete target batch and reject banned or nonexistent users before membership changes.
- Added HTTP regressions proving neither endpoint restores hub or room membership for a banned user. `go test -count=1 ./...` passes.
- The desktop audit remains active; release and runtime gates are still tracked below.

- Follow-up authorization review found room ownership was incorrectly sufficient for operations stored at hub scope. A room creator who was only a regular hub member could create hub-wide roles and ban users from the entire hub through room-admin endpoints. Hub-wide role assignment/management and bans now require hub-manager authority; room-scoped member operations remain available to room managers. Regression tests cover role creation and hub-wide bans; full Go tests and vet pass.
- Continued the administration API review beyond authorization: room actions now validate user/role IDs and targets, check that role targets are existing members, and return database failures instead of silently claiming success. This also removes the implicit membership creation from personal-room role assignment. Failed channel-role operations now stop response handling immediately instead of writing an error and then continuing into a success response. Go suite and vet pass after the changes.
- Hardened member restoration against time-of-check/time-of-use races and partial writes: adding a hub member, adding them to public rooms, optionally adding the requested room, and rechecking the hub ban now occur in one SQLite transaction per user. Admin actions now also validate role scope before persistence; an unknown or cross-hub role cannot be stored as a dangling assignment. Go tests and vet pass after the follow-up.
- Follow-up pass hardened remaining room-admin paths: malformed IDs are rejected, nonexistent room members cannot be kicked or assigned roles, missing role IDs are rejected before updates, and DB read/write failures no longer produce successful room state responses. Hub-member restoration now performs hub/public-room/selected-room writes in a single transaction with an in-transaction ban recheck. Full Go tests and `go vet ./...` pass.
- Further hub-member review found owners could remove themselves from the member table while remaining `owner_id`, making their own hub disappear from the normal membership listing; managers could also attempt to change the immutable owner manager flag. Owner removal/ban and manager-flag mutation are now rejected, and manager/nickname/role operations require a valid current member. Hub role IDs are checked against the current hub before assignment. Added regressions for owner membership integrity and cross-hub role injection; full Go tests/vet pass. Nicknames are now trimmed and capped at the same 32 characters as the desktop input.
- Found and closed a remaining owner-protection bypass: hub owners were protected from `/hubs/:id/bans` but not from the equivalent hub-wide ban action exposed through a room route. That path now rejects owner bans too. Regression invokes room moderation as a separate hub manager and verifies no ban row is written. Go tests/vet pass.
- Role CRUD audit found nonexistent or cross-scope IDs could be reported as successful no-op updates/deletes, and multi-field updates were not transactional. Hub and room role updates now execute in one transaction after a scope-specific existence check; deletes verify one row before clearing assignments. APIs return not-found for stale IDs. Store regressions cover unknown hub/room role IDs; full Go tests/vet pass.
- Realtime consistency review found hub-member removal and hub-wide ban paths removed access in SQLite but did not consistently broadcast updated room membership to the remaining room participants. Removal/ban now broadcasts fresh room state; hub ban/unban also broadcasts the updated member/ban list to all hub members. Full Go tests and vet pass.

### Hub invitation ban bypass — 2026-11-24

- Security review found that a hub invite issued before a ban could remain usable: accepting an invite did not recheck `hub_bans`. A banned account could therefore regain hub membership and public-room access through a stale invite.
- `BanFromHub` now revokes the pending invite in the same transaction as the ban. `AcceptHubInvite` checks the ban in its transaction and clears any stale legacy invite before returning `ErrHubBanned`; it cannot create hub or room membership in that path. The HTTP handler now distinguishes 403 banned, 404 missing invite, and 500 storage failure rather than mapping every error to 404.
- Added a store regression for normal invite revocation and a simulated stale invite, including assertions that no hub/public-room membership is created. Fresh `go test -count=1 ./...` and `go vet ./...` pass. Client suite remains 240/240, lint passes, and `npm audit --audit-level=low` reports 0 vulnerabilities.
- This finding is closed; the overall audit is not complete. Windows installer install/update, GitHub Actions run, macOS runtime/updater, real Windows capture/media grants, configured LiveKit SFU, and production-edge deployment/header parity remain open. No version bump, installation, release, or production change was made.

### Public production-edge recheck — 2026-11-24

- Performed read-only requests to the configured public HTTPS host. `/api/health` returned 200 and still reports `latestVersion=3.8.7`; response headers still contain duplicate `Referrer-Policy: no-referrer`, duplicate `X-Content-Type-Options: nosniff`, and conflicting `X-Frame-Options: SAMEORIGIN` plus `DENY`.
- `OPTIONS /api/me` from `https://localhost` returned 204 but `Access-Control-Allow-Headers` still omits `X-Device-Key`. The current Go middleware and Caddy setup template already contain the intended header policy, so the running edge/backend is stale or another deployed layer rewrites the response. This cannot be closed by a source-only desktop change; deployment remains an explicit external release gate.
- Only unauthenticated GET/OPTIONS requests were sent. No credentials, user data, or production writes were used. This live mismatch remains open and is not counted as a green check.
### Visible settings review and regression gates — 2026-11-27

- Captured the running unsigned 3.9.0 Windows candidate on the user's desktop. In Notifications, the page title, active navigation item, visible pane, and current values agree; the apparent adjacent highlight in the prior capture was the pointer/hover state, not a tab-selection mismatch. No settings were changed or saved.
- Re-ran the existing local gates against the current worktree: client tests 240/240, lint clean, npm audit reports 0 vulnerabilities, Go tests pass, and `go vet ./...` passes. This revalidates local code only; it is not a Windows installer upgrade, hosted CI, macOS, capture-device, SFU, or production-edge result.
- Re-ran Go vulnerability analysis using the current module graph: no known reachable vulnerabilities were found.
- Rebuilt the current worktree as a Windows x64 3.9.0 candidate in a fresh temp directory (no source version edit). The ASAR contains all 138 paths required by the packaging check, including current moderation/startup/error/update files; required native PTT and capture modules plus `app-update.yml` are present. Setup size and SHA-512 exactly match `latest.yml`. This does not establish installer execution, signing, or upgrade safety; no installer was run.
- The candidate window is the unpacked temp build. It is not installed, signed, or released. Audit remains active; the outstanding environment and deployment gates remain listed above.
- Fetched current `origin/main` metadata for audit comparison: it advanced to `7ce3bff` with eight remote commits, all key-history witness updates. Local and remote ledgers contain the same 14 user entries and all 14 signatures verify; only the `updatedAt` snapshot timestamp differs. Local `main` remains 103 commits ahead and now 8 behind. I did not merge, push, or rewrite the witness ledger. The public Actions API shows the most recent source build on `main` is `f5e3366` from 2026-11-16, successful but stale relative to this worktree; current audit changes have no hosted CI run.
- Rechecked production edge with unauthenticated read-only requests: `/api/health` returns 200 and still reports 3.8.7. An Android WebView-origin (`https://localhost`) preflight returns 204 but `Access-Control-Allow-Headers` omits `X-Device-Key`; the current source middleware explicitly includes it and has a regression test. The live response also returns `X-Frame-Options: SAMEORIGIN` while the current Go and VPS setup source specify `DENY`. No production mutation was made; this is a deployment/edge parity blocker, not proof that the local Go fix is absent.
- Follow-up production edge probe (2026-11-27): both `/api/login` and `/api/health` return the same 204 preflight with Caddy as the `Server`, allow only `Authorization, Content-Type, X-Client-Version` and return `X-Frame-Options: SAMEORIGIN`. This localizes the mismatch to the deployed backend/proxy path rather than a single route. Direct cleartext port 3000 did not answer before timeout; treat exposure as unverified, not confirmed closed. Only unauthenticated GET/OPTIONS were used.
- Secret-hygiene review found disposable E2E Electron profiles (under `client`), test databases/private signing keys (`server-go/_tools/desktop-e2e-*`), and an accidental helper output file were visible as untracked paths. Added narrow `.gitignore` rules for those generated paths; verified Git now ignores representative profile data, DB signing-key paths, and the stray helper output. Nothing was deleted or staged.
- Traced the stray `undefined.tmp` to `e2e-device-child.js` using an absent/relative `E2E_RESULT_FILE`. The helper now refuses invalid paths and cleans up partial writes; added focused regressions for invalid configuration and atomic result writes. Focused helper tests pass 2/2, full client suite passes 242/242, and both helper files pass `node --check`. The pre-existing local artifact was left untouched.
- Re-reviewed every production `BrowserWindow`: main and PiP have explicit sandbox/context isolation/no Node; main and PiP only allow their trusted local documents, while OAuth has an isolated sandbox and denies popups. Made the startup splash's security settings explicit as well (it has no preload or Node integration). Built a fresh unsigned Windows x64 3.9.0 candidate; the 643-file ASAR includes the setting, updater manifest and screen-capture native module; installer size/hash match `latest.yml`. Client suite 242/242, lint, and main syntax pass. No installer execution or release.
- Focused startup + closed-pipe regressions pass 19/19, including `console.warn/error` EPIPE containment, stream error handling, startup watchdog/fallback, and updater startup states. Inspected the fresh ASAR: stream and console guards are bundled before updater modules. This verifies the guard and startup logic in tests/package, not a live reproduction in the installed older release.

- Экранный захват рабочего стола работает: Sozvon открыт, его экран и доступные элементы интерфейса читаются. Проверка не меняла пользовательские настройки. Текущий запущенный экземпляр идёт из временной папки `sozvon-desktop-audit-3.9.0`, а не из свежего `...finalcheck`; финальный кандидат не установлен.
- Перепроверка секретного сканирования: 9 строковых совпадений шаблона AWS access key в `design/ui-kit.html` находятся внутри встроенных `data:image/...;base64` изображений. Это ложные срабатывания на данные картинок, не ключи; совпавшие значения не выводились.
- Повторно просмотрена цепочка Windows/macOS updater: загрузка отключена до явного действия пользователя, установка при выходе отключена; перед готовностью сверяется подписанный манифест и SHA-512 загруженного файла. Установочный/runtime сценарий всё ещё не проверен на машине, а macOS — без отдельного устройства.

- Экранная проверка аккаунта на текущем экземпляре: способы входа и устройства показываются, телефон указан как привязанный через Telegram; список устройств и форма аккаунта прокручиваются, нижние действия не перекрывают контент. Никакие привязки, сессии и параметры не менялись.
- Целевой прогон проверок обновления/установщика: 27/27 успешны (`signed-installer`, Windows installer safety, macOS updater, download verifier, updater state и release-version gate). Это тесты кода и сценариев; фактическая установка на Windows и запуск обновления остаются непроверенными.

- Release readiness gap found and fixed locally: `client/package.json` and the root package entry in `client/package-lock.json` were still 3.8.7 while the prepared artifact and signed manifest were 3.9.0. Updated both source version fields to 3.9.0; the release-tag verifier now accepts `refs/tags/v3.9.0`, its 3 tests pass, and package/lock versions match. No tag, release, install, or publication was created.
- Read-only scan of Sozvon-related application log files under `%APPDATA%` found zero `EPIPE`/`broken pipe` matches. This is limited to discovered app logs and does not prove the separate Windows main-process popup is eliminated; focused EPIPE source regressions remain the stronger available evidence.

- Локальный разбор `update.log` уточнил прежний поток ошибок: 490 записей ENOENT были только 2–5 ноября и все указывали на отсутствующий `resources/app-update.yml`; после 5 ноября этот класс пропал. Последняя ошибка состояния обновления датирована 16 ноября (подпись), после неё в файле, обновлённом 27 ноября, новых `state=error` нет. В 3.9.0 эта защита проверяется скриптами `check-package.js`/`check-package-mac.js`; в обеих локальных Windows-сборках `app-update.yml` присутствует, и обе содержат EPIPE-guard. Это закрывает воспроизводимую причину старых ENOENT, но не является длительным наблюдением или доказательством, что у пользователя больше не появятся EPIPE-диалоги.

### Desktop audit continuation — 2026-11-27 (E2E and 3.9.0 candidate)

- The first manually started E2E API lacked `UPDATE_SIGNING_KEY`, so the new-key endpoint correctly returned 503; moderation also lacked disposable admin credentials. Re-ran through the isolated fixture runner, which generates a temporary Ed25519 signer and a disposable TOTP admin. Groups, hubs, friends, moderation notifications/reporter feedback, sessions, OAuth/email, E2EE history/key recovery, and vault durability all pass (8/8). After a small switch-scope correction in `renderer/rooms.js`, hubs and moderation E2E passed again.
- Expanded static review found declarations in the new `room:thread:new` switch arm shared the switch scope. Scoped that arm with braces; targeted Biome correctness check, JavaScript syntax check, and all 242 client tests pass.
- Re-ran the full client suite (242/242), configured lint, `npm audit --audit-level=low` (0 advisories), Go tests, Go vet, and `govulncheck` (no known vulnerabilities). `govulncheck` was run via `go run` because it is not installed globally.
- Rebuilt an unsigned x64 NSIS 3.9.0 candidate from this exact worktree in `%TEMP%`, without installing or publishing. ASAR version, `app-update.yml`, PTT and screen-capture native modules, splash sandbox, and EPIPE guard are present; installer manifest size and SHA-512 match the generated installer. Authenticode reports `NotSigned`, so this artifact is not release-ready for distribution until signing and isolated install/update runtime checks are completed.
- Desktop audit remains active. Hosted CI for this worktree, macOS runtime/updater, real capture/media grants, LiveKit SFU, Windows install/update behavior, and deployed production-edge parity remain unverified or blocked by environment. No installed app, production service, release, or remote branch was changed.
- Attempted `go test -race -count=1 ./...`; this Windows environment has `CGO_ENABLED=0` and neither GCC nor Clang, so Go race instrumentation cannot run here. Standard Go tests/vet and `govulncheck` remain green; race detection is recorded as an environment-limited check.
- Revalidated the current modified build workflow with `actionlint` v1.7.7 via a temporary `go run`; no workflow diagnostics.
- With action-time approval, performed a fresh install of an unsigned 3.9.0 NSIS candidate to a unique `%TEMP%` path (not the existing app path), verified the installed ASAR reports 3.9.0, then ran its uninstaller. Uninstall exited 0; the temporary directory and its per-install registry entry were absent after cleanup. The application itself was not launched. This closes fresh install/uninstall for this candidate only; upgrade from 3.8.x and first-launch behavior remain unverified. No release was published.
- Read-only production recheck on 2026-11-27: health 200 reports 3.8.7; Caddy's preflight still omits `X-Device-Key` and the response still says `X-Frame-Options: SAMEORIGIN`. No credentials or writes were sent. Source configuration already includes the intended values; deployed edge parity remains open.

- Подготовлен официальный установщик 3.8.7 для изолированного upgrade-теста: размер 130,112,871 байт; SHA-256 совпал с опубликованным `SHA256SUMS-win.txt` (`677c902e845f31c2a4ea2a7b51df1d3dd89c179009bf94796729e461f3b08390`). Подпись Authenticode отсутствует. Пакет пока только скачан, не запускался/не устанавливался; запрос на отдельное разрешение теста отправлен. Ранее разрешённая установка 3.9.0 не распространяется на этот старый пакет.

- Fresh read-only GitHub check: the latest Windows Сборка run for main is #380 on 5e3366 (2026-11-16, success); audit changes have no hosted CI run because they remain local/uncommitted. Current origin/main adds only timestamp-only 	ransparency/key-history.json witness changes relative to local HEAD; no source divergence was found. Kept the local worktree and branch untouched beyond fetching the tracking ref.

- Inspected the jobs of the last successful Сборка run (#380, 5e3366): Go tests/build, Windows installer build, macOS build, and CI E2E all succeeded; Windows signing, Apple signing, and release publication were skipped. This validates the November 16 source only, not the current local changes.

### Electron package hardening — 2026-11-27

- Packaging review found Electron's powerful default fuses were left enabled and app.asar integrity was not enforced. Production code does not use ELECTRON_RUN_AS_NODE/child_process.fork, NODE_OPTIONS, or CLI inspector arguments; the identity worker uses Electron UtilityProcess. Added build-time fuses disabling those environment/CLI entry points and enabling embedded ASAR integrity plus onlyLoadAppFromAsar.
- Deliberately did not enable cookie encryption in this change: the app has an unsigned macOS path and OAuth uses a persistent cookie partition; Electron documents a macOS Keychain/signing dependency and a one-way migration. Also retained the file-protocol privilege fuse pending a separate compatibility audit because the renderer is served from ile:.
- Rebuilt 3.9.0 Windows x64 with electron-builder 26.18.0/Electron 45.4.1; NSIS packaging/check-package succeeded. Read back the resulting executable fuses: RunAsNode, NODE_OPTIONS, and CLI inspector disabled; embedded ASAR validation and onlyLoadAppFromAsar enabled. Artifact is unsigned (NotSigned), so OS signature enforcement is still a release gate. Focused startup/update/security tests pass 13/13; installed-runtime validation is pending the isolated upgrade test and this host's Electron GUI constraints.

- Made the fuse check persistent in client/scripts/check-package.js: each Windows package build now reads the actual PE fuse wire and fails if the required hardening flags are not present. The package checker reports all 138 required files plus the fuse policy; full client suite passes 242/242 after this change.

- Checked Windows CurrentUser and LocalMachine personal certificate stores without exporting certificate material: no valid code-signing certificate with private key is available on this PC. Combined with the last CI run skipping SignPath, Windows signing cannot be completed from the current environment; unsigned package remains unsuitable for public distribution.

- Final local 3.9.0 installer integrity check after fuse hardening: latest.yml size and SHA-512 match the installer exactly (130,151,668 bytes; s7tqvaRDmHE/sSusRQB219Ot1M9wAppo9CloJ7Fd53E7QPhIrb79r304rNyrnPoxhKxyNEYG3WQ1IkWxJ/vEmw==). This verifies packaging metadata, not signature/trust or runtime behavior.

- Declared `@electron/fuses` directly as a dev dependency rather than relying on electron-builder's hoisted transitive dependency. Package/lock agree; `npm audit --audit-level=low` reports zero vulnerabilities, package fuse validation passes, and client tests remain 242/242.

- Reviewed `GrantFileProtocolExtraPrivileges`: the renderer loads the packaged E2EE LiveKit worker using a relative `new Worker('vendor/livekit-client.e2ee.worker.js')` from the file-backed page. Turning this fuse off without packaged runtime validation risks breaking encrypted voice. Kept the fuse at its current enabled default; a custom secure app protocol/runtime migration is a separate open hardening item, not claimed fixed. Current host has the native screen-capture module, but no LiveKit URL/key/secret are configured; SFU E2E remains unrun and no server/firewall prompt was triggered.
- Fixed the not-yet-applied `030_session_device_dedup.sql`: it used `MAX(id)` on random TEXT session IDs, which could discard the most recently used device session. The migration now ranks by `last_seen`, `created_at`, and stable ID. Added a real upgrade regression that applies every pre-030 migration, seeds conflicting random IDs, then runs the full migrator; latest session is retained. Full Go tests and `go vet` pass. Since 3.8.7 already shipped the old migration under the same name, databases that applied it will skip the corrected file; any sessions already deleted there are not recoverable by migration 031. This is a residual data-recovery risk for those existing databases.

### Current worktree regression pass — 2026-11-27

- Re-ran the complete desktop client suite against the current worktree: 242/242 passed; lint is clean; `npm audit --audit-level=low` reports zero vulnerabilities. Go tests and `go vet ./...` pass. `git diff --check` reports only line-ending normalization notices. The Windows package checker confirms all 138 required files and the configured Electron fuses.
- Tried the separately approved isolated 3.9.0 installer check. The invocation did not complete and created no target directory or app files. A transient elevated `setup.exe` was observed earlier, but it has since exited; the current process/window check found no installer or Sozvon process. Both temporary target directories are absent. The signed-in app path was untouched. Treat installation/runtime verification as still open until a fresh isolated install completes visibly.
- A source review of the new upload orphan collector found no deletion path for files referenced in either DM or room-message attachment JSON: it first builds the full reference set and only starts a 48-hour grace timer for unreferenced rows. Added explicit root-room-message and thread-reply retention coverage. Store tests and the complete Go suite plus `go vet ./...` pass; this closes the source-level reference-collector case but not every deployed filesystem/database failure mode.
- The isolated installer attempt remains incomplete: the elevated process is no longer present, the chosen temp destination was not created, and no installer UI is currently exposed. No install completed and the signed-in app path was untouched. Current installation runtime remains an open release gate.

### Isolated desktop E2E refresh — 2026-11-27

- Re-ran the full fixture-backed loopback scenarios with the dedicated runner (the first direct runner attempt was misconfigured without its disposable API/admin fixture and is not treated as an application failure): groups, hubs, friends, moderator complaint/reporter feedback, sessions, E2EE history/key recovery, and vault durability all pass (7/7). OAuth/email flow also passed in its self-contained fixture (1/1). No production API was used.
- Ran the long multi-device history/backfill scenario against a fresh loopback API: 51 legacy room messages were recovered in the background; pagination resumes correctly after 503 and at a thread-reply boundary; a clean device restored keys, read old DM and room history beyond the newest page, and replied. Logout during recovery cancels pending writes and a later login establishes a fresh bearer. Scenario passed (1/1); the expected fake-audio-device warning did not fail the test. No production account/server was used.
- Fake-device call E2Es also pass (3/3): bidirectional audio/video and noise-suppression toggle, ringing on multiple devices and cancellation after answering one, and handoff from voice room to direct call. Real devices, screen capture, TURN relay, and SFU remain separate checks.
- Ran `node --check` over 259 first-party `.js`/`.mjs` files (excluding dependencies, build output, and generated E2E logs); all parse successfully. `git diff --check` has no whitespace errors; Git only reports its configured LF/CRLF normalization notices. E2E runner and installer processes are no longer running, and both audit temp destinations are absent.
- Additional non-visible E2Es pass (6/6): phone-link entry point, contrast, chat rendering/attachments and safe link text, unread state, 2FA, and drafts. Visible-window layout/theme scenarios were blocked before launch by the safety preflight; they remain unverified in this run.
- Update-state UI, themed navigation-plate geometry, and all nine notification/call sounds pass their isolated E2Es (3/3). The update test used a local fixture and did not install or publish an update.
- Rechecked the public edge with unauthenticated GET `/api/health` and OPTIONS `/api/login` only. It still reports 3.8.7, omits `X-Device-Key` from `Access-Control-Allow-Headers`, returns duplicate `Referrer-Policy` and `X-Content-Type-Options`, and has conflicting `X-Frame-Options: SAMEORIGIN` plus `DENY`. This disagrees with local Go/Caddy source and remains a deployment-parity gate; no credentials or writes were sent.
- Follow-up host check found no current Sozvon/setup/E2E process and no matching Windows Application event in the last 48 hours. Computer-use window enumeration timed out twice; no UI interaction was attempted. This does not verify the install or explain why Windows did not expose the isolated installer UI.
- Closed a release-path security gap: the Windows tag workflow previously could publish an unsigned installer when SignPath credentials were absent. Added an early tag-only gate requiring both the organization ID and API token; main-branch CI artifacts can still be unsigned. `actionlint v1.7.7` and scoped `git diff --check` pass. No workflow run, tag, release, or production change was triggered. Signing configuration and a signed install/update runtime remain open.
- The signed-artifact promotion script now independently verifies Authenticode status before replacing the CI installer or rewriting `latest.yml`; an invalid signature fails without modifying either file. Its eight focused tests pass. The verifier accepted a Windows-signed system executable and rejected the current unsigned 3.9.0 candidate as `NotSigned`. The signed SignPath artifact cannot be validated until the signing job is configured and run.
- Final local regression after these changes: desktop client tests 243/243; lint clean; `npm audit` reports zero vulnerabilities; Go tests with coverage pass (main server package 25.8%, store 45.9%, auth 64.1%); `actionlint`, JS syntax, Authenticode verifier smoke, and `git diff --check` pass. These checks do not replace the still-open Windows installer/UI runtime, hosted CI, macOS, device-capture, SFU, or deployed-edge gates.
- A leftover isolated cross-device E2E fixture contains only its generated signing key and temporary SQLite DB/WAL/SHM files; no app/test process is using it. Automatic review rejected local cleanup, so its exact directory is now ignored to prevent accidental inclusion. It remains on disk pending a permitted cleanup.
- Pinned every external GitHub Action in both workflows to a full commit SHA; each SHA was checked against its official upstream tag. Added weekly Dependabot monitoring and a client regression test that rejects mutable action refs. Client suite is now 244/244; `actionlint` passes both workflow files. This hardens source selection but does not substitute for a hosted run of this worktree.

### Desktop audit continuation — 2026-11-27

- Re-ran the full client suite after the workflow hardening: 244/244 passed; `npm run lint` is clean and `npm audit --audit-level=low` reports zero advisories. The action-pin regression is included in the full suite.
- Reviewed the desktop OAuth loopback path and its caller: callback endpoints bind only to loopback, the renderer verifies the random `state` and requires a code, and the server performs PKCE verification during code exchange. No new defect was confirmed in this pass. This is a source review, not a live third-party OAuth-provider test.
- The isolated 3.9.0 install, hosted CI, Authenticode signing, macOS runtime, physical capture/media, and deployed-edge parity remain open. Desktop audit continues; no release or deployment was made.
- Follow-up hardening: the desktop loopback OAuth listener now ignores callbacks unless they are GET requests to the exact redirect origin/path, carry the expected `state`, and contain either a code or provider error. Added regression coverage for mismatched state, empty callback, wrong method/origin/path, and valid success/error callbacks. Full client suite passes 245/245; lint passes with the new policy and test included. This closes a local callback-poisoning/denial-of-login gap; it does not change the later renderer state check or claim a live provider run.
- Dependency/runtime audit: `npm outdated` found Electron 45.4.1 behind stable 45.5.0 and Biome 2.6.6 behind 2.6.9. Updated the lockfile within declared semver ranges, moved the Biome schema to 2.6.9, rebuilt the N-API capture module, and rebuilt the Windows 3.9.0 candidate on Electron 45.5.0. Package checker verifies all 139 required files and Electron fuses; installer size and SHA-512 match `latest.yml` (130,360,023 bytes); Authenticode remains `NotSigned`. Client tests remain 245/245, lint clean, and npm audit reports zero advisories. Electron 45.5.0 release notes: https://releases.electronjs.org/release/v45.5.0.
- Attempted to exercise the fresh setup in the approved isolated temp destination. Windows presented an “Open File — Security Warning” before starting it; the temp target remains absent and no install has completed. The screen-control helper had previously timed out twice, so the prompt is awaiting the user's choice rather than being bypassed. The desktop audit continues meanwhile.
- Latest read-only production-edge probe: `/api/health` is 200 and still reports 3.8.7. OPTIONS `/api/me` for the allowed WebView origin returns one copy each of `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `X-Frame-Options: SAMEORIGIN`; `Access-Control-Allow-Headers` still omits `X-Device-Key`. Current Go middleware allows `X-Device-Key`, while checked-in VPS Caddy template strips/replaces security headers and sets `X-Frame-Options: DENY`. This confirms deployed parity is still stale; no credentials or writes were sent.
- A fresh Electron-45.5.0 UI E2E refresh would need a disposable loopback Go API. The automatic approval review rejected the command that would launch that local server (`Start-Process go run .`, bound to `127.0.0.1`); no server or fixture DB started. I did not try to bypass the rejection. Unit/regression tests and package checks remain green, but runtime E2E on the new Electron runtime is still open.
- OAuth callback hardening follow-up: reject duplicate query keys, including duplicate `state` and `code`, so the loopback policy and renderer cannot interpret different values from one callback. Added duplicate-state/code regressions; full client suite remains 245/245 and lint is clean.
- Extended the read-only VPS post-deploy checker to validate the HTTPS CORS preflight for `X-Device-Key`, the allowed localhost origin, and unique `DENY`/`nosniff`/`no-referrer` headers. `bash -n` and `git diff --check` pass. This prevents a future deployment check from reporting success when the currently observed production edge mismatch persists. No VPS command or production mutation was run. A disposable shell fixture for helper behavior was rejected by automatic command review; I did not retry it through another route.
- The isolated installer remains stopped at Windows' “Open File — Security Warning”; the requested user approval for isolated test installation does not itself dismiss this separate OS publisher warning. No install has completed and no elevated process is running. Computer-use enumeration had already timed out twice, so I left the prompt untouched and continued local review.
- Re-audited the installer candidate against source and found the previously staged `%TEMP%` package was stale: its OAuth module predated callback validation. Do not use that staged package for runtime validation. Rebuilt 3.9.0 from current `main`; the fresh `client/dist` ASAR contains the OAuth callback policy and `main-log.js` matches current source byte-for-byte. The package checker confirms all 139 required files and Electron fuses; installer is 130,359,860 bytes and its SHA-512 matches `latest.yml`. Authenticode is still `NotSigned`. The build is current, but its installer runtime test still awaits dismissal of the Windows publisher warning.
- Fresh regression gates after the rebuild: client suite 245/245, lint clean, npm audit 0 vulnerabilities, Go tests and vet pass; VPS checker passes `bash -n`, and `git diff --check` is clean.
- Dependency pass found the only outdated package was `@electron/fuses` 1.8.0 versus 2.1.3. The current build runners use Node 24, satisfying v2's Node 22+ ESM requirement. Upgraded the build-only dependency and changed `check-package.js` to dynamically import it. The complete client suite remains 245/245, lint/npm audit pass, `npm outdated --json` is empty, and a fresh 3.9.0 build passes package/fuse verification. The archive’s OAuth and EPIPE modules match source; setup size/SHA-512 match `latest.yml`. Signing and OS runtime gates remain open.
- Deployment-source audit found a real exposure risk: the Go service defaults to listening on all interfaces, and Docker Compose published `3000:3000`, despite the hosting guide saying the API port must stay private. Hardened VPS setup to bind `127.0.0.1:3000`, pointed Caddy explicitly at that address, changed the Docker host mapping to `127.0.0.1:3000:3000` (Caddy still reaches the API on Docker's internal network), and updated the connection guide to use HTTPS. The read-only server checker now fails when `DOMAIN` is missing or the Go port is not bound exactly to loopback. Both shell scripts pass `bash -n`; Compose YAML parses and retains the expected internal Caddy upstream. No live server was changed or deployed.
- Found three orphaned PowerShell installer attempts from earlier runs, all showing a Windows security warning before install; each isolated target directory was absent and no setup process was running. Closed only those verified waiting processes and started one current 3.9.0 candidate against a new unique temp target. One publisher warning remains; target is still absent and the installer has not started. The current run awaits the user's manual Windows action; no installed profile or production app was changed.

- Renderer/IPC security pass: client/ipc-policy.js binds app IPC to the exact trusted top-level local renderer frame; PiP IPC uses explicit sender/frame capability checks. Reviewed all renderer innerHTML/insertAdjacentHTML template sinks: server-controlled moderation values are HTML-escaped, while status classes are drawn from the constrained presence enum and room/hub icons are app-owned SVG constants. No exploitable injection sink was confirmed in this pass. This is source review, not renderer fuzzing.

- Fresh read-only production probe (2026-11-27): unauthenticated GET https://135-106-226-12.sslip.io/api/health returned 200 with latestVersion 3.8.7. OPTIONS /api/me from Origin https://localhost returned 204, but Access-Control-Allow-Headers is only "Authorization, Content-Type, X-Client-Version" and omits X-Device-Key. Health response has duplicate Referrer-Policy and X-Content-Type-Options plus conflicting X-Frame-Options SAMEORIGIN/DENY; preflight has SAMEORIGIN. Matches the existing deployment-parity finding. No credentials, account data, or writes were used; no deployment was performed.

TURN security audit (2026-11-27): confirmed the shipped Coturn 4.6 deployment is vulnerable to CVE-2026-27624: authenticated TURN clients can address internal IPv4 peers as IPv4-mapped IPv6 and bypass `denied-peer-ip`. Updated Docker Compose to the official pinned Coturn 4.19.2-r0 image, removed two options deleted upstream (CLI and DTLS listeners are off by default), and updated VPS provisioning to build the exact upstream commit `6356fe1079ebfc78a115c726e31498b33087b202`, verify it, and point the packaged systemd service at that binary. The VPS health checker now verifies both the fixed version and active unit path. This is local deployment-source remediation only; no server was changed. Bash syntax passes; compose runtime validation is unavailable here because Docker is not installed. Need Linux build/start verification before calling this deployment gate closed.

EPIPE follow-up (2026-11-27): moved stdout/stderr guards to the first lines of Electron main entry so Electron/app modules cannot log before containment is attached. Made stream guard registration idempotent while allowing the later user-data logger to replace the early no-op reporter, avoiding duplicate error listeners. Added regression for repeated registration/reporter handoff. Client suite 246/246, focused logger tests 5/5, main files pass `node --check`; Go suite remains green from this run. This addresses the code path shown in repeated console EPIPE dialogs, but packaged installed-runtime confirmation is still open because the unsigned setup is not currently open/installed on the desktop.

3.9.0 candidate rebuilt after the EPIPE fix (2026-11-27): packaging and the 139-file/fuse checker passed. `app.asar` contains the early stdout guard before Electron is required plus `main-log.js`; installer size is 130,360,029 bytes and its SHA-512 matches `latest.yml`. Authenticode remains `NotSigned`. No Sozvon window is currently open; an installed-app/UI runtime check remains open, and this unsigned candidate must not be treated as a public release.

### Further security audit — 2026-11-27

- Found and closed a test-mode device identity risk: a packaged Windows app could previously honor inherited `SOZVON_E2E=1` and use a shared fixed device key. Added packaged-runtime removal for both E2E environment variables and a second `app.isPackaged` guard at key retrieval. Added regression coverage for both defenses. Focused tests pass 5/5; the full client suite passes 247/247 and lint passes.
- Rebuilt the local 3.9.0 candidate after this correction. The package checker confirms 139 required files and Electron fuses; inspection of the built ASAR confirms runtime-policy and per-device-key guards are included. Installer is 130,359,947 bytes and its SHA-512 matches `latest.yml`; Authenticode remains `NotSigned`.
- The previously authorized temporary install is currently blocked by Windows' “Open File — Security Warning” prompt. I left that system prompt untouched. No install or runtime launch was completed; installed-app behavior remains unverified. Do not distribute this unsigned artifact.
- Coturn follow-up found IPv6 denial rules missing from both deployment configurations. Added explicit denies for unspecified, loopback, ULA, link-local, deprecated site-local, and IPv4-mapped IPv6 peers in Docker and VPS setup; VPS health check now verifies the active config contains them. Coturn 4.19.2 source confirms it canonicalizes common IPv4-in-IPv6 transition encodings and blocks internal IPv6 scopes by default; the explicit ACL is defense in depth. Quoted `--denied-peer-ip=::` after YAML parsing exposed that an unquoted value was interpreted as a mapping. Compose YAML now parses to 13 string ACL flags; VPS scripts pass `bash -n`. No TURN host was built or changed, so Linux parser/runtime verification remains open. Sources: https://github.com/coturn/coturn/security/advisories/GHSA-j8mm-mpf8-gvjg and https://github.com/coturn/coturn/blob/4.19.2/src/client/ns_turn_ioaddr.c.
- Repeated regression pass after these source changes: desktop client 247/247, lint clean, npm audit 0 vulnerabilities, Go tests pass, `bash -n` passes for both VPS scripts, Compose YAML and every ACL IP endpoint parse correctly, and `git diff --check` has no whitespace errors. This still does not replace Linux Coturn runtime validation, Windows install/startup, macOS, capture/SFU, hosted CI, or live edge parity checks.
- Read-only production recheck: `/api/health` returned 200 and still advertises 3.8.7; unauthenticated `OPTIONS /api/login` returned 204 but `Access-Control-Allow-Headers` omits `X-Device-Key`, and Caddy returns `X-Frame-Options: SAMEORIGIN` while current local Go/Caddy setup requires a single `DENY`. No auth header or data write was used. Deployment parity remains an external release gate.
- Final checks in this continuation: Go `go test ./...` and `go vet ./...` both pass; client suite 247/247, lint clean, `npm audit --audit-level=low` reports 0, VPS shell syntax passes, and Compose command parsing validates all 13 TURN ACLs. The installer process remains live at the Windows publisher warning with no temp install directory, so installation/runtime status remains unverified; no product release or server change was made.
- Environment and artifact recheck: `docker` is unavailable and `wsl.exe --list --quiet` confirms there is no installed Linux distribution, so an actual Linux Coturn build/start cannot be exercised on this host. Re-ran `check-package.js` against the current 3.9.0 installer: all 139 required files and fuse checks pass, size is 130,359,947 bytes, SHA-512 matches `latest.yml`, and Authenticode is still `NotSigned`.
- Refreshed Go vulnerability database check with `govulncheck` against all server packages: no known reachable vulnerabilities reported.
- Electron runtime probe on Windows (2026-11-27): direct `electron.exe --version` (also with `--disable-gpu`) exits `0x80000003` in this host, with no matching Windows Application/WER entry; this is limited to the CLI probe. Launched the built 3.9.0 `win-unpacked` app normally through the desktop UI: it opened without a crash, showed the Friends screen and server-connected indicator. That smoke used the existing Sozvon user-data profile; no chat, account settings, or mutating action was opened. `--no-sandbox` was not used. The separate temporary 3.9.0 installer attempt remains stopped at the unsigned-publisher warning; I did not automate or bypass it, so installer/update runtime is still open. Repeated checks after the current changes pass: client tests 247/247, lint, npm audit (0), Go tests/vet, and govulncheck (no findings).
- Documentation review caught a stale macOS-signing note claiming Windows releases need no signature. Updated it to match the current workflow: release tags require SignPath/AuthentiCode, unsigned Windows packages are only non-release CI artifacts. No release setting or workflow behavior changed.

### Desktop audit continuation — message push and static analysis (2026-11-27)

- Found a real notification gap: room and direct-message push payload builders existed, but successful message handlers never called them. After persistence and realtime delivery, room/DM handlers now enqueue the existing push path. Room pushes carry the message ID and thread root; encrypted messages have no plaintext text and therefore use the generic body. Added regression coverage for DM/room/thread routing payloads.
- Server checks after the fix: `go test ./...` and `go vet ./...` pass; Staticcheck passes with only its unused-code check disabled. The full Staticcheck run reports 15 unreferenced private helpers/types (dead-code cleanup debt); no additional correctness diagnostics. User-facing email setup error intentionally retains sentence capitalization and documents the lint exception.
- Current desktop window is open and reports “Подключено к серверу”; the contact rail shows 10 contacts. Inspection was read-only; no chat, account, or settings were changed.
- No installer, release, or production server was changed. The unsigned 3.9.0 install/runtime gate and other previously listed platform/deployment gates remain open.
- Read-only Windows Application log scan (last 7 days) found no Sozvon-related application error records and no EPIPE/broken-pipe event text. This is corroborating host evidence only; it does not replace testing the signed installed upgrade, which remains blocked by the Windows publisher warning.

### Security static analysis follow-up — 2026-11-27

- Ran gosec across 72 Go files / 19,844 lines. Triage found no confirmed externally controllable path traversal in the reported file operations: upload/media IDs are constrained to fixed random-hex names before open/remove; backup directory entries come from `ReadDir` and fixed subdirectories, and the VPS setup gives DB/backup directories mode 0700. Dynamic SQL findings in store queries use fixed column fragments or placeholder counts derived from typed ID slices. OAuth cookies are HttpOnly/SameSite and set Secure under TLS or the configured HTTPS proxy; OAuth error redirects are relative and authorization URL targets are provider constants (or explicit operator-only test config).
- Hardened OAuth HTTP calls to refuse redirects, preventing authorization codes, client secrets, PKCE verifiers, or access tokens from being forwarded to a redirect target. Added a regression test with a 307 response; the redirected endpoint is never requested.
- Removed string-built `VACUUM INTO` SQL by binding the backup path as a parameter. Extended the backup regression to a path containing an apostrophe. Tests confirm the backup remains valid.
- Restricted the optional mail test-code file to 0600, including existing files; added a permission regression test. This file contains one-time email verification codes.
- Added a nonnegative TOTP counter guard for dates before the Unix epoch; boundary regression passes. SHA-1 hits are required by RFC-compatible TOTP and TURN REST HMAC formats.
- Server `go test ./...` and `go vet ./...` pass. Gosec still reports 105 candidate findings (52 low unhandled-close/rollback cases and conservative path, redirect, cookie, SQL-fragment, and protocol-crypto rules); the full report remains a triage list rather than a clean scan. No dependency or package security advisories were reported by the earlier `govulncheck`/npm audit passes.
- No production settings or services changed. These source-level fixes are local; deployment/runtime and release gates remain open.
- Revalidated the complete 3.9.0 desktop client after the security changes: unit suite 247/247, Biome lint clean, npm audit 0 vulnerabilities, release-version gate accepts `v3.9.0`, and Windows package inspection passes all 139 required-file and Electron-fuse checks. `go build -trimpath ./...` also succeeds for all server packages. The existing candidate is still unsigned; no installer/release/deployment was produced by these checks.

### Desktop audit continuation — preview response cleanup (2026-11-27)

- Source review of the main-process link preview confirmed URL scheme/IP restrictions, DNS pinning at connection time, redirect revalidation, response MIME/size limits, and YouTube oEmbed body caps.
- Found a resource-cleanup gap: redirect and non-HTML/error responses could leave their response streams unread. Added cancellation for redirect, rejected-status/content-type, and failed oEmbed bodies. Regression tests verify cancellation and preserve redirect/preview behavior.
- Link-preview tests pass 12/12; full desktop client suite passes 249/249; configured Biome lint passes. No production endpoint or user chat data was touched.
- Read-only UI capture now shows the temporary unpacked 3.9.0 app connected to the server with 10 contacts. This updates the earlier point-in-time note that no window was open. It does not close the signed-install/upgrade gate: no Windows security prompt was accepted or bypassed in this check. Release, deployment, and mobile audit remain untouched.
- Continued review of OS launch/navigation boundaries: chat links are denied as in-window navigations/popups and opened through an HTTP(S)/mailto scheme allowlist; Telegram bot launches require `t.me`, a matching `*bot` username, and a constrained start token; process arguments use `spawn`/`execFile` arrays rather than a shell command. No bypass found in these paths. The renderer CSP still allows arbitrary HTTPS/WSS because server and SFU endpoints are configurable; that tradeoff remains documented for a future origin-scoped CSP migration rather than being narrowed in a way that would break custom servers.

### Desktop audit continuation — database and backup permissions (2026-11-27)

- A fresh Go security scan exposed a concrete local data-exposure risk: Go SQLite storage and backup code created data/backup directories with `0755`, so default Linux umask could leave account/message databases and copied private attachments readable by other local users on self-hosted installs outside the pre-hardened VPS script.
- `store.Open` now tightens the data directory to `0700` (including existing installations) and the SQLite database file to `0600`. Backup root/subdirectories are tightened to `0700`; SQLite snapshots and copied files use `0600`, and copy creation is exclusive to avoid overwriting a file created after the existence check.
- Added POSIX permission regressions for existing database directories/files and generated backup directories/database/attachments. Go tests and `go vet ./...` pass. Windows skips POSIX mode assertions because its ACL model is different; Windows server filesystem ACL review remains separate.
- Re-ran gosec v2.30.0 on all 72 files / 19,880 lines: 106 candidates remain (54 G104, 19 G703, 9 G202, 9 G304, 3 G124, 3 G301, 3 G306, 2 G505, 2 G710, and one each G101/G704). The 3 newly surfaced G703 entries are the just-hardened `Chmod` calls, which taint analysis treats as arbitrary paths; the paths are based on operator-configured data/backup directories. Existing high candidates remain under triage; the scan is not clean.

### Desktop audit continuation — local secret and media permissions (2026-11-27)

- Tightened existing `secret.key` to mode `0600` before use. Avatar/banner/chat-wallpaper upload directories now use mode `0700`; new media files are created exclusively at `0600`. HTTP image delivery remains available through the server process. Regressions cover existing secret permissions, media directory/file permissions, and refusing to overwrite an existing path.
- `go test ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. POSIX permissions are explicitly covered; Windows ACLs remain a separate audit gate.
- Read-only screen review of isolated 3.9.0 shows linked phone auth through Telegram, linked Yandex, current Android session labeled as the app, and 10 contacts. No chats or account/session mutations were performed.
- OAuth web callback construction no longer trusts an arbitrary request `Host` when `PUBLIC_URL` is absent. External deployments must use their configured public origin; unconfigured loopback development remains supported. Added regression coverage for hostile host rejection and configured/localhost origins. Go tests, vet, and build pass after this change.
- Re-ran gosec v2.30.0 after database, backup, and media permission changes: 101 findings remain (54 G104, 19 G703, 10 G304, 9 G202, 3 G124, 2 G505, 2 G710, and one each G101/G704). G301/G306 directory and file-mode candidates are gone. The OAuth redirect, cookie, SQL, hash, and path warnings remain under manual review and are not marked as resolved solely by suppression.

### Desktop audit continuation — wallpaper persistence failure (2026-11-27)

- Found a real data-integrity bug in the direct-message wallpaper endpoint: replacing or deleting a wallpaper removed the old file before the database update succeeded. A failed update left the stored setting pointing at a missing image. The handler now checks the existing database value, validates its filename before filesystem deletion, commits the new/empty value first, and only then removes the old file; a failed replacement removes its newly-created orphan.
- Added a regression that blocks the SQLite update with a trigger and verifies the old file and database reference both survive. `go test ./...` passes across all Go packages. This is local source/test work only; no account data or server was changed.
- The stale 2026-11-13 note about requiring manual re-sharing of legacy room keys has been marked superseded by the later background backfill and clean-device runtime scenario. Recoverable keys are copied automatically; messages with no remaining decryptable device copy still cannot be recovered.

### Desktop security audit — push delivery privacy and redirects (2026-11-27)

- Found that message push previews used the request's text even when an encrypted envelope was present. The renderer normally sends a locked placeholder, but the server now enforces a generic preview for encrypted DM and room messages, so a client cannot cause encrypted content to appear in notification text sent to FCM. Plain-message previews retain the existing 120-rune limit.
- The shared FCM HTTP client also followed redirects by default. OAuth token exchange posts a signed service-account assertion, and FCM posts device tokens plus notification data; following a 307/308 could replay these request bodies to the redirect destination. Redirect following is now disabled for both calls.
- Added regressions for encrypted/plain/empty/long push previews and a local 307 server proving the redirect target is never contacted. `go test ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. No FCM credentials, production push, or server deployment were used.
- The same outbound-secret review found Telegram Bot API tokens embedded in request URLs and LiveKit admin bearer tokens in control requests. Those two HTTP clients now also stop at redirects; local 307 regressions verify redirect targets receive no request. Go tests, vet, and trimmed builds pass again.

### Desktop audit continuation — updater response cleanup (2026-11-27)

- Source review of the signed macOS update-manifest fetch found that an HTTP error, oversized `Content-Length`, or failure of either parallel manifest/signature request could leave the paired response stream running. Added a shared abort deadline and cancellation of all received bodies on every failure path; successful requests still require both bounded payloads and a valid Ed25519 signature.
- Added regressions for non-success responses, oversized declared bodies, and one failed parallel request. The focused tests pass 3/3; full desktop client suite passes 252/252, lint and syntax checks pass, and `git diff --check` is clean. No build, install, release, or deployment was performed.

### Desktop audit continuation — IPv6 preview SSRF ranges (2026-11-27)

- Cross-checked both preview URL filters against the IANA IPv6 Special-Purpose Address Registry. Added denial for 100:0:0:1::/64, 2001:2::/48, and 5f00::/16, which are marked not globally reachable; the main-process fetch policy and renderer media policy now agree.
- Added regression cases for the three blocked ranges and an allowed globally reachable 2001:3::/32 address. Focused preview/policy tests pass 17/17; full client suite 252/252; configured lint, syntax, and git diff --check pass. No release or deployment.

### Desktop audit continuation — Electron EPIPE popup containment (2026-11-27)

- The prior stdout/stderr and console wrappers did not cover Electron's internal kWriteToConsole path when its launcher pipe throws an uncaught EPIPE. Added a narrowly-scoped process fallback for stacks from Node's internal console writer; it records the first occurrence to main.log and suppresses repeats. Non-console EPIPE and other uncaught exceptions retain fatal behavior.
- Added regressions for stack classification, one-time logging, and rethrowing unrelated failures. Main-log tests pass 7/7, full client suite 254/254, Biome check for the changed main/log/test files passes, and JS syntax/diff checks pass. This is source-level evidence; packaged runtime reproduction remains open, and no release/install/deployment was performed.

- Rebuilt the local Windows 3.9.0 candidate after the EPIPE fallback. Package check passes all 139 required files and Electron fuses; main.js, main-log.js, and link-preview.js in the ASAR match source byte-for-byte; setup SHA-512 matches latest.yml (130,360,554 bytes). Authenticode remains NotSigned; no installation or release was performed, so the EPIPE popup fix still needs packaged-runtime confirmation.

### Desktop audit continuation — authenticated API redirect handling (2026-11-27)

- Reviewed the renderer's REST and file-upload fetches. They carried both the bearer session token and device key while using Fetch's default redirect-follow behavior. Set `redirect: 'error'` for both paths so configured API endpoints cannot forward either credential to another origin.
- Added a real local two-server regression: GET/302 and POST/307 reach the configured API with credentials, but the redirect target receives zero requests. The focused API transport tests pass 4/4; full client suite 256/256; lint and npm audit (0 advisories) pass.
- Rebuilt the local Windows 3.9.0 candidate. The package checker passes 139 files and Electron fuses; `renderer/api.mjs`, `main.js`, and `main-log.js` in ASAR match source; setup SHA-512 matches latest.yml (130,360,680 bytes). Authenticode is still `NotSigned`; install/runtime validation and release remain open.

### Desktop audit continuation — chronological live message insertion (2026-11-27)

- Found that live DM and room messages were appended in network arrival order. Parallel sends can return out of order, causing the chat history to display messages in the wrong sequence. Live insertion now orders by server-assigned message ID and merges response/event duplicates into the same row while preserving decrypted content.
- Guarded older-page completion against a history map entry being removed while the request is in flight. Also fixed first-open races: live messages received while the initial server page is in flight are now retained for the currently open chat, without marking partial histories for unopened chats as loaded.
- Added regressions for out-of-order arrivals, duplicate merging, and keeping realtime messages newer than the latest-page snapshot. The history test file passes 7/7 and full client suite passes 259/259; touched renderer modules pass `node --check`, and focused `git diff --check` is clean. Rebuilt the local Windows x64 3.9.0 candidate: package check confirms 139 files and Electron fuses; all four changed renderer files match the ASAR byte-for-byte; installer metadata SHA-512 matches (130,361,044 bytes). Authenticode remains `NotSigned`. An isolated install attempt did not create its temp destination; no installed-runtime claim is made.

### Desktop audit continuation — thread deletion integrity (2026-11-27)

- Found that deleting a thread root left its replies in SQLite even though the thread endpoint requires that root to exist. This stranded replies outside the normal room feed and made them inaccessible. Root deletion now removes the root, its replies, and dependent reactions/pins in one transaction; deleting a reply still removes only that reply. The confirmation explicitly warns that deleting a non-empty root removes the discussion replies.
- Added store regressions for root cascade cleanup and single-reply deletion. `go test ./...`, `go vet ./...`, and the full client suite (259/259) pass. Rebuilt the local Windows x64 3.9.0 package; package/fuse checks pass, changed renderer sources match ASAR, setup SHA-512 matches latest metadata (130,361,011 bytes). Installer remains unsigned; no install or release was performed.

### Desktop audit continuation — DM deletion dependencies (2026-11-27)

- The same integrity review found that deleting a direct message removed the message row but left its reaction and pin rows orphaned. `DeleteDM` now clears both dependencies in the same SQLite transaction as the message row.
- Added a store regression covering the deleted message, reaction, and pin rows. Fresh `go test -count=1 ./...` and `go vet ./...` pass. This is local server source only; it was not deployed to production.

### Desktop audit continuation — backup path safety and retention (2026-11-27)

- Backup review found that `copyNewFiles` could follow symlinks under upload/backup folders, allowing files to be read from or copied into locations outside the configured roots. Backup roots and per-category folders are now checked with `Lstat`; non-regular source entries are skipped, and symlinked roots are rejected before copy/cleanup.
- Found that database backup names only had hourly precision and the job removed an existing target before creating a replacement. A second run in the same hour could destroy the last good backup if VACUUM failed. Names now include nanoseconds and an existing target is rejected without deleting it.
- Added regression coverage for source and destination symlinks. `go test -count=1 ./cmd/backup`, full `go test -count=1 ./...`, and `go vet ./...` pass. Source changes only; no backup data or production server was modified.

### Desktop audit continuation — channel deletion references (2026-11-27)

- A review of every room/hub deletion path found that SQLite cascades room messages but `message_reactions` and `message_pins` deliberately have no message foreign key. Direct room deletion, hub deletion, account purge, and moderation deletion could therefore leave stale reaction/pin rows. Added a transaction helper that removes room-message references before deletion, and wired it through owner, account-purge, and moderator/approval paths.
- Added table-driven regressions for room deletion, hub deletion, and the moderation hub route. Focused store tests, full `go test -count=1 ./...`, and `go vet ./...` pass. No production data or services were touched.

### Desktop audit continuation — account purge message references (2026-11-27)

- Follow-up deletion-path review found account purge removed direct messages but left other users' reactions and pins attached to those messages. Purge now deletes the DM references and messages together in its existing transaction, while retaining the existing removal of the purged user's own references elsewhere.
- Added a regression where another account owns the reaction and pin, proving those rows are removed with the purged account's DM. Focused store tests, full Go tests, and `go vet` pass. Local source/test work only.

### Desktop security audit — legacy Go preview IPv6 parity (2026-11-27)

- Continued comparing the current Electron preview policy with the Go compatibility fetcher used by older clients. The Go fetcher still allowed three IPv6 special-purpose ranges (`2001:2::/48`, `100:0:0:1::/64`, and `5f00::/16`) that the current client blocks. Added the same deny ranges to the server-side DNS-pinned dial policy so legacy preview requests cannot reach those non-global networks.
- Added classification regressions for all three ranges. Focused link-preview tests, full Go tests, vet, and trimmed build pass. Production remains unchanged.

### Production parity check — 2026-11-27

Read-only requests to `/api/health` and `/api/version` still report 3.8.7. The production preflight from `https://localhost` omits `X-Device-Key` from `Access-Control-Allow-Headers`, while current source and `deploy/vps/check.sh` include it; `Origin: null` returns 405 without CORS headers. This is an open production/source parity gate; no production change was made. Do not broaden CORS to `Origin: null` without runtime evidence that the desktop `file://` renderer needs it, because that would expand trust to arbitrary local HTML files.

### Desktop E2E continuation — isolated local end-to-end flows (2026-11-27)

- Ran friends, typing indicators, group voice, chat, unread/read synchronization, channels, encrypted local profile vault, 2FA, and OAuth callback/window flows against disposable local Go servers and separate Electron profiles. Friends, typing, group voice, chat, unread/read sync, channel lifecycle/layout, vault, 2FA, and OAuth callback scenarios passed. The first unread test run used an incomplete local server configuration without an update-signing key, so its E2EE key publication returned 503; with a generated temporary signing key and a fresh DB, the full unread scenario passed. The first channel run hit the test server's registration rate limit after running several suites on the same server; a fresh isolated server passed the complete channel scenario.
- The standalone OAuth-window test wrote Chromium caches under shared `%APPDATA%\Electron` and printed many access-denied cache errors. Updated `client/scripts/e2e-oauth-window.js` to keep user data, session data, and cache in a per-process temporary directory and remove it on quit. Syntax and formatting/lint checks pass; the suite's OAuth flow itself passed before this isolation adjustment. A visual rerun is deferred to avoid opening test windows over the user's desktop session.
- Current desktop client unit suite remains 273/273, configured lint passes, and the changed E2E file passes `node --check`, Biome, and `git diff --check`.
- Release gates remain open: production is still 3.8.7 and incompatible with current Electron `file://` preflight behavior; Windows installer has no Authenticode signature; no hosted CI run exists for local unpushed `main`; macOS runtime and Linux Coturn runtime remain unverified. No push, release, or deployment.

### Desktop runtime console follow-up — 2026-11-27

Inspected the three errors in the running 3.9.0 candidate's DevTools rather than assuming all were EPIPE: (1) `glass-daypart.js` ran before API initialization and used Electron's `file://` location as a server, attempting `file:///api/time`; (2) moderation startup queried `/moderation/me` before session restoration and logged a predictable 401; (3) empty-chat rendering requested `/messages/null/pins`. Fixed all three at their source: skip server-time fetch until a valid HTTP(S) base exists, avoid moderation lookup without a bearer session, and clear/skip pins when the chat ID is invalid. Added a moderation startup regression. Full client tests pass 260/260; syntax and focused diff checks pass. Rebuilt local Windows 3.9.0 (`npm run dist`): 139 required package files and Electron fuses verified; the changed renderer files match ASAR byte-for-byte; installer hash matches `latest.yml` (130,361,442 bytes). Installer is unsigned; did not install or publish it. Production remains 3.8.7 and was not changed.

Runtime caveat: launching the freshly unpacked candidate with a separate `--profile` did not create a new window/process; only the existing temp copy remained. Therefore these fixes are source-tested and package-verified, but not yet confirmed in the new packaged runtime. Confirming that requires closing the old copy and opening the candidate (or a signed isolated install). The active authenticated session was left untouched.

### Desktop socket reconnect race — 2026-11-27

- Review of the connection-recovery path found that a health-check recovery could call `connect()` while the first `/ws-ticket` request was still pending. That could consume multiple single-use tickets and leave more than one live socket. Closing during the pending request could also let a stale response reopen a socket.
- Added an in-flight guard and attempt generation to `ServerSocket`; stale ticket responses are ignored, overlapping retry/recovery signals are coalesced, and a synchronous WebSocket-constructor failure now schedules the normal retry instead of escaping as an unhandled rejection.
- Added three regressions for concurrent recovery, close-during-ticket, and constructor failure. The complete client suite passes 263/263; Biome lint, Node syntax checks, and focused diff checks pass. This source fix still needs confirmation in the packaged runtime; no release or production change was made.
- Rebuilt the local 3.9.0 Windows x64 candidate with `--publish never`. The package checker confirms 139 required files and Electron fuses; `renderer/api.mjs` matches the source byte-for-byte in ASAR; installer metadata SHA-512 and size match (130,361,879 bytes). Authenticode remains `NotSigned`. A launch attempt with a separate profile did not create that profile or an additional window, so the fresh candidate runtime remains unverified; no warning was bypassed and the authenticated running copy was not closed.

### One-use display-capture selection — 2026-11-27

- Permission-path review found a selected monitor could remain in main-process memory after native capture succeeded without desktop audio, because that path never called `getDisplayMedia`. A later display-capture request could then reuse the previous choice. A selection could also linger if capture startup failed before the renderer consumed it.
- Display source selections now expire after 15 seconds, are consumed on every display-media request including denied requests, and are cleared after a successful silent native capture. Source and top-level frame checks remain in place. Added regressions for expired/missing selections and clearing only the matching successful silent capture.
- Permission/native-capture focused tests pass 6/6; full client suite passes 264/264. Biome lint, JS syntax checks, and `npm audit --omit=dev` (0 vulnerabilities) pass. Candidate rebuilt with `--publish never`; package checker confirms 139 files and Electron fuses, four changed runtime files match ASAR byte-for-byte, and installer size/hash match `latest.yml` (130,361,931 bytes). It remains unsigned; no install or release was performed. Fresh-candidate runtime verification remains open.

### Startup updater last-moment payload verification — 2026-11-27

- Startup verification previously checked the downloaded installer, then waited 600 ms and called `quitAndInstall` without checking whether the cached file or expected version had changed during that interval. The manual install path already re-hashed at install time, but the splash-screen auto-install path did not.
- Startup now retains the exact verified snapshot, keeps the splash visible for the existing short installing notice, then verifies the version and hashes the payload again immediately before `quitAndInstall`. If the snapshot is missing, stale, or its file changed, automatic installation is cancelled and the app continues to open normally.
- Added regression coverage for modified files, version mismatch, wrong platform, and non-install startup result. Focused updater/startup tests pass; full client suite passes 265/265. JS syntax, scoped diff check, and Biome lint pass. Rebuilt Windows x64 3.9.0 with `--publish never`; package checker confirms 139 required files and Electron fuses, five changed runtime files match ASAR, and installer SHA-512 matches `latest.yml` (130,362,520 bytes). Authenticode remains `NotSigned`; no install or release was performed.

### macOS update feed consistency — 2026-11-27

- The update check always uses the signed official update service, but macOS download preparation selected its feed using the chat server URL supplied by the renderer. A user connected to a self-hosted chat server therefore checked the vendor feed successfully, then failed to find a signed manifest for the archive.
- Changed feed selection so the app always downloads releases from the same signed official feed; only the local E2E test mode may point at a local server. Added a regression showing production and self-hosted chat URLs resolve to the official update feed.
- Added coverage that an unsigned local manifest is permitted only in loopback E2E mode; all other macOS updates require the signed vendor feed. `npm test`: 267/267. Rebuilt Windows x64 3.9.0; package checker verifies 139 required files and Electron fuses, installer size matches `latest.yml` (130,362,671 bytes), and SHA-512 matches. Authenticode remains `NotSigned`. No release, install, or production change was made.

### Desktop OAuth window navigation containment — 2026-11-27

- A source review found that the embedded Yandex OAuth window blocked popups but did not constrain top-level navigation. A compromised or unexpected redirect could replace the sign-in page with an unrelated website inside the trusted-looking app window.
- Added a navigation policy that permits HTTPS Yandex hosts and only the exact loopback callback origin/path declared by the OAuth request. Other navigations are cancelled and offered to the system browser through the existing HTTP(S)/mailto safety filter. The in-app entry URL also now requires canonical HTTPS Yandex hosts without credentials or nonstandard ports.
- Added regression coverage for Yandex pages, the exact callback, wrong callback paths/ports/hosts, credential URLs, non-HTTPS and malformed entry URLs. New focused tests pass 2/2; full client suite passes 269/269; configured lint, syntax checks and `npm audit --omit=dev` pass (0 vulnerabilities). Rebuilt the local Windows x64 3.9.0: package checker confirms 140 required files and Electron fuses; both changed OAuth files match ASAR byte-for-byte; setup SHA-512 matches `latest.yml` (130,363,049 bytes). Authenticode is `NotSigned`. The running authenticated app was not restarted, so UI/runtime navigation behavior remains open. No release or deployment.

### Desktop session-control and dependency recheck — 2026-11-27

- Reviewed device-session UI/API together. The renderer blocks “revoke others” when the current login age cannot be verified or is under 24 hours; the server independently requires an authenticated current session with a valid creation time and enforces the same 24-hour limit. Individual revoke checks session ownership and closes its live socket. The focused server regression for missing/fresh/mature sessions passes; no issue found in this pass.
- Rechecked device labels: native Android WebView sessions without a version are named Sozvon, browser sessions remain Browser, and desktop settings override the current-device label with the actual app version and OS. Existing auth regressions cover Android WebView vs Chrome.
- Ran full `npm audit --audit-level=low`, including Electron and build-time dependencies: 0 vulnerabilities. Earlier omit-dev-only audit was insufficient by itself for a packaged Electron app; the full result is now recorded.
- Local `main` is 103 commits ahead and 8 behind the cached `origin/main`. The remote-only commits are transparency witness refreshes; normalized key-history entries match, with only the snapshot timestamp differing. No fetch, merge, rebase, or push was performed.
- Ran the official Go vulnerability scanner with `go run golang.org/x/vuln/cmd/govulncheck@latest ./...`: no vulnerabilities found. GitHub combined status for the latest cached `origin/main` commit has no checks; CI evidence for the unpushed local 3.9 branch is therefore still missing.

### Desktop isolated end-to-end audit — 2026-11-27

- Re-ran the full desktop unit suite after the current audit changes: 269/269 pass; configured Biome lint is clean; `go test -count=1 ./...` and `go vet ./...` pass.
- The first manually started E2E API had no temporary key-history signing key, so its key-upload endpoint correctly returned 503. Replaced that incomplete fixture with the repository's disposable signed E2E runner; no production key or account was used.
- Isolated Electron E2E passed for multi-device history/key recovery and message continuity, moderation-report notification/review/decision feedback, friends, direct chat, account status, groups/hubs, E2EE, key backup, 2FA, OAuth/email flows, phone linking, encrypted vault, X3DH/Double Ratchet, drafts, feed recovery, unread state, typing indicators, contrast, and the end-to-end account journey. All profiles, signing keys, and databases were temporary; test API listened only on loopback.
- `e2e-compat` requires an unpacked prior release via `E2E_OLD`, which is not available in the current workspace. `e2e-themes`, `e2e-layout`, and `e2e-threads` require visible windows, so they were not run while preserving the user's desktop. The screen-capture broker timed out while listing windows; no UI input was sent.
- User authorized a temporary 3.9.0 test installation. The current unsigned setup returned exit code 2 and created neither the requested install directory nor an installer log. I did not bypass Windows' publisher/security checks, and the running unpacked app was left untouched. Packaged installer/runtime and the EPIPE popup therefore remain unverified.
- Current audit still has external gates: signed Windows install/update, hosted CI for local unpushed changes, macOS runtime, Linux Coturn execution, and production configuration parity. No release, push, or deployment was performed.

### OAuth test endpoint hardening — 2026-11-27

- A fresh Go security scan highlighted the environment-configured `OAUTH_TEST_BASE`: OAuth token requests carry an authorization code, PKCE verifier, and client secret, so a mistaken non-local test base could receive them. Test OAuth endpoints now accept only plain HTTP to an explicit loopback IP and numeric port, with no credentials, path, query, or fragment. External hostnames, HTTPS, missing ports, and malformed bases are rejected before any request is constructed.
- Added regression coverage for those rejected bases and for the allowed loopback shape. OAuth package tests, the OAuth/registration E2E, full `go test -count=1 ./...`, `go vet ./...`, and `go build -trimpath ./...` pass.
- Full gosec v2.30.0 currently reports 109 candidates: G104 57, G703 21, G202 12, G304 10, G124 3, G505 2, G710 2, G704 1, G101 1. Manual review confirms the remaining OAuth cookie flags and fixed-relative redirects; G101 points at the constant `/token` URL. The remaining G704 is a taint-analysis false positive on the HTTP client after the loopback validation, but the full findings list is still being triaged rather than declared clean.
- No server deployment, release, or remote Git operation was performed.

### Desktop audit continuation — blacklist identifier completeness and rail animation check — 2026-11-27

- Gosec follow-up surfaced a real incomplete-read risk in `UserIdentifiers`: errors from the OAuth/device/IP-hash row scans were not all checked, and a failed `Rows.Close` could be ignored. The method now collects each result set through one helper that returns scan, iteration, and close errors; callers abort before a partial identifier set can be used for moderation. Added regression coverage proving all linked OAuth IDs, device-key hashes, and IP hashes are collected. Focused store tests and `go test -count=1 ./...` pass.
- The rail-pill E2E initially sampled the indicator during its 220 ms transition and reported a false mismatch. The diagnostic now lets the renderer event loop finish the animation, checks the final pill/tile alignment, and captures the result. The isolated run passes; the pill lands on the active folder/channel tile in the glass theme.
- After these changes: full client unit suite 269/269, configured Biome lint, Go vet, and trimmed Go build pass. A fresh gosec run currently reports 103 candidates (G104 51, G703 21, G202 12, G304 10, G124 3, G505 2, G710 2, G704 1, G101 1); the rows-close candidates fell from 57 to 51. The remaining list continues to be manually triaged and is not declared clean. No release, install, push, or production deployment was performed.

### Desktop audit continuation — unread state and SQL failure paths — 2026-11-27

- Fixed an unread-state reliability bug: a failed direct-message unread query was previously ignored by the API and returned as a successful empty result. The store now propagates iteration/close errors and the API reports the failure; a regression confirms the endpoint does not silently erase unread state.
- Hardened SQL cleanup error reporting in database startup/migrations, account purge/key-history reads, upload transactions/orphan cleanup, and moderation identifier reads. Rollback/close failures are preserved alongside the primary error rather than discarded.
- Replaced unchecked post-write profile/room reads that could panic with checked error responses.
- Full Go tests, `go vet`, and trimmed build pass. Current gosec v2.30.0 scan reports 85 candidates (G104 33, G703 21, G202 12, G304 10, G124 3, G505 2, G710 2, G704 1, G101 1), down from 93; remaining findings are still being triaged. No release, installation, push, or deployment.

### Desktop audit continuation — hub reads and startup validation — 2026-11-27

- Hub, room, invite, ban, and member-list queries now fail as a whole when SQL scanning, iteration, close, or related user lookups fail; they no longer return partial channel data. The same pass removed ignored close/rollback errors from moderation notification queries, account-related reads, room reorder writes, FCM response cleanup, and backup-copy error paths.
- Startup now reports migration-list and key-history backfill failures. A configured update-signing key that is unreadable, malformed, or not Ed25519 prevents startup; absent default key remains an explicitly supported optional configuration. Failure to prepare the password timing-equalization hash also prevents startup. Added key-loading regressions.
- Full client suite 269/269, configured lint, and full `npm audit --audit-level=low` (0 vulnerabilities) pass. Full Go tests, vet, and trimmed build pass. `govulncheck` reports no known Go vulnerabilities.
- Gosec v2.30.0 is down to 52 findings, with G104 at zero (previous scan: 64 total, 12 G104). Remaining categories are still under manual review: G703 21, G202 12, G304 10, G124 3, G710 2, G505 2, G101 1, G704 1. Path warnings are being checked against source validation and trusted operator-configured roots; SQL findings are being checked to ensure only fixed internal identifiers are interpolated. No release, install, push, or deployment.

### Desktop audit continuation — media cleanup and hub-icon traversal — 2026-11-27

- Media cleanup now checks file close/removal results, preserves cleanup errors with the original write failure, and logs failures while removing replaced avatars, banners, room backgrounds, hub icons, and chat wallpapers.
- Found and fixed an actual path traversal in the public hub-icon route: it used the icon value from the database directly in a filesystem path. The route now accepts only the expected generated WebP identifier. Added a regression that seeds a traversal value and a file outside the media directory, then confirms the endpoint returns 404 and does not serve it.
- Full Go tests, vet, and trimmed build pass after the fix. Current gosec v2.30.0 report: 51 findings (G703 20, G202 12, G304 10, G124 3, G710 2, G505 2, G101 1, G704 1); G104 remains zero. Remaining reports continue manual review. No release/install/push/deployment.
- A broader SQL cursor review found reaction summaries, reaction-user lists, and pinned-message IDs that did not inspect `Rows.Err()`. These reads now propagate iteration errors instead of returning partial reactions/pins as successful results. Full Go tests, vet, and build pass; gosec remains 51 with G104 at zero. Audit continues.
- Continued reviewing deletion cleanup and found orphan-file maintenance and emoji-upload rollback still ignored filesystem errors. Those paths now distinguish missing files from failed cleanup and log failures, so recurring cleanup problems are observable without falsely reporting a successful deletion. Full Go checks pass; gosec remains 51 with G104 at zero.
- Backup retention also silently skipped unreadable entries and ignored failed removal of stale media copies; `copyFile` ignored source close failures. Retention now reports directory/stat/remove errors while treating absent optional folders as normal, and file copy preserves read/write/close errors. Full Go tests, vet, and build pass; latest gosec remains 51 with G104 at zero.
- Attempted the Go race-detector suite as an additional concurrency audit. This Windows environment has `CGO_ENABLED=0` and no C compiler, so `go test -race` cannot start; regular full tests remain green. This is an environment verification gap, not a passing race check.
- A Windows-specific regression test exposed that `os.IsNotExist` can classify a regular file used where a backup directory is expected as “not present”. Backup retention now validates optional directories before reading them and surfaces the invalid path. Backup and full Go tests, vet, and trimmed build pass; focused EPIPE tests pass 7/7. Gosec remains 51 (G104 0). The packaged EPIPE runtime remains unverified because the current installer is unsigned and window capture is unavailable.

### Desktop OAuth redirect restriction — 2026-11-27

- The desktop OAuth URL endpoint accepted a caller-supplied `redirectUri` and passed it to the provider URL. The shipped desktop client uses only the fixed local callback `http://localhost:47615/callback`; browser sign-in has a separate server-side callback flow. The endpoint now rejects any non-default redirect URI, preventing this unauthenticated endpoint from being used to redirect authorization codes elsewhere.
- Added API regression coverage for external hosts, lookalike hosts, wrong paths, query injection, and alternate loopback addresses. Full Go tests, `go vet`, trimmed Go build, and `git diff --check` pass. No release, push, or deployment.
- Screen capture now works: the running local 3.9.0 candidate is open on the account settings page. This is an observation only; I did not change settings or account data. The packaged install verification and EPIPE popup reproduction remain open gates.

### Gosec manual triage — 2026-11-27

- Manually reviewed the remaining 51 entries from the saved v2.30.0 scan. The three G124 cookie warnings have `HttpOnly`, explicit SameSite, and Secure when TLS is active (forwarded HTTPS is honored behind the configured proxy). G202 concatenations use fixed SQL projections/table identifiers; all data values remain SQL parameters. G505 in TOTP is HMAC-SHA1 mandated by the interoperable TOTP profile; the other SHA-1 use is voice protocol compatibility, not password or file-integrity hashing. G101 is the constant OAuth `/token` endpoint.
- G304 paths are either operator-configured signing/service-account/data roots, generated upload identifiers, or fixed backup paths combined with directory-entry basenames. G703 similarly covers validated media identifiers or local backup directory entries under checked roots. OAuth G710 paths are fixed provider endpoints or relative `/?oauth_*` redirects; test OAuth G704 uses the loopback-only `OAUTH_TEST_BASE` validated before requests. These were reviewed as scanner false positives under current validation/configuration, not suppressed. OAuth redirect URI validation was additionally tightened in the public desktop URL endpoint above.
- The scan artifact predates only the small redirect-input guard and its regression; rerunning gosec is unavailable in PATH on this Windows environment. Do not treat the saved report as a post-patch scan.

### Packaged runtime console recheck — 2026-11-27

- With screen-capture access restored, the already-running temporary 3.9.0 candidate's DevTools still displays the three previously identified renderer errors: `file:///api/time`, a startup `/api/moderation/me` 401 before auth restoration, and `/api/messages/null/pins`. The source fixes are present and were tested, but this process predates those changes and must be restarted from a rebuilt candidate to confirm they disappear. I did not reload, close, or otherwise change the running app while capture-only access was granted. This remains an explicit runtime gate; source/unit tests are not evidence that these messages disappeared in this old process.

### 3.9.0 package/runtime split confirmation — 2026-11-27

- Compared the already-running temporary app's ASAR with current source: that window loads an older package from 2026-11-24, whose `main-log.js` differs from the current EPIPE guard. The current local `client/dist` package (2026-11-27) contains byte-for-byte copies of `main-log.js` and `renderer/glass-daypart.js` from source. Package checker confirms 140 required files and Electron fuses; `latest.yml` size/SHA-512 match the setup. The installer remains unsigned.
- This confirms why current DevTools can still show the pre-fix errors; it does not prove a fresh package has launched cleanly. No restart/install was attempted during capture-only access.

### Fresh desktop verification and security scan — 2026-11-27

- Re-ran current source checks after the OAuth redirect guard: client tests 269/269, configured Biome lint clean, `npm audit --audit-level=low` reports 0 vulnerabilities; full Go tests, `go vet ./...`, and `go build -trimpath ./...` pass.
- Fresh gosec v2.30.0 JSON scan still reports 51 findings with the same categories/counts as before (G101 1, G124 3, G202 12, G304 10, G505 2, G703 20, G704 1, G710 2); the OAuth redirect-input guard introduced no new finding. The warning list was manually reviewed; these results should not be described as “gosec clean”. `govulncheck@latest ./...` reports no known Go vulnerabilities.
- Remaining gates are still external/runtime: launch and inspect the current candidate to confirm EPIPE dialogs and the three stale renderer messages are gone; signed installer/publisher validation; hosted CI for unpushed `main`; macOS runtime; Linux Coturn/network execution; and production/source parity (production remains on 3.8.7). This worktree is local; no push, release, or deployment.

### Slow HTTP request-body protection — 2026-11-27

- Found that `http.Server` had only a header timeout. Handler-context timeouts do not interrupt a goroutine blocked reading a slow request body, so a client could occupy server resources with an incomplete POST. Added a 30-second server read timeout for ordinary requests; the upload handler explicitly extends the read deadline to its existing 10-minute upload window.
- Added real loopback HTTP regressions proving a slow ordinary body is cut off and a streamed upload lasting longer than the ordinary limit still succeeds. Both scenarios were repeated five times. The Gorilla WebSocket upgrader clears the HTTP server's deadlines after upgrading, so long-lived sockets are unaffected. Full Go tests, vet, trimmed build, and `git diff --check` pass. Fresh gosec remains at 51 findings with no new warnings; `govulncheck` remains clean.

### Electron file-origin CORS compatibility — 2026-11-27

- Found a desktop/API mismatch: Electron renders the application from `file://`; REST requests include `Authorization`/`X-Device-Key`, which requires a CORS preflight, but the server allowlist only covered Capacitor localhost origins. The existing WebSocket origin policy documents Chromium's Electron serialization as `file://` or `file://localhost`.
- Renamed the middleware to `appCORS` and added only those two exact Electron origins. `Origin: null`, foreign domains, and other opaque origins remain rejected; no credential-cookie CORS mode is enabled. Added regressions for both accepted file origins and null rejection.
- Full Go tests, vet, trimmed build, and diff check pass. Fresh gosec remains 51 with no new categories. A hidden Electron probe failed before producing an observation, so CORS is source/test verified but still needs a fresh packaged runtime check.

### Unread-state continuity during transient API failures — 2026-11-27

- Found that the renderer converted a failed `/unread` request into an empty successful snapshot. A brief disconnect therefore erased visible unread markers and read positions until another refresh.
- Unread counters/read marks are now replaced only by a complete response containing both DM and room arrays; network failures or incomplete responses preserve the last known state. Added regression coverage for incomplete snapshots and atomic replacement by a complete snapshot.
- Full client suite passes 271/271, configured lint is clean, full Go tests pass, and `git diff --check` reports no whitespace errors. Rebuilt the local 3.9.0 Windows x64 candidate with publishing disabled; package checker confirms 140 required files and Electron fuses, and both changed renderer files match the packaged ASAR byte-for-byte. The installer remains unsigned; the installed runtime was not restarted or replaced.

### Local file-origin permission boundary — 2026-11-27

- Electron permission checks previously trusted a page when its URL merely ended in `/renderer/index.html` or `/renderer/pip.html`. A file URL with a non-local host could therefore pass the local-renderer check if it were ever loaded into an app WebContents.
- Permission requester validation now permits only hostless local `file:` URLs (plus Electron's normalized `file://localhost` form), including origin-only permission checks. Added coverage rejecting a foreign/UNC host.
- Permission tests pass 2/2; full client suite 271/271, configured lint, and `git diff --check` pass. Rebuilt the local 3.9.0 Windows candidate without publishing; package checker confirms 140 files and Electron fuses. `permissions.js` and the unread-state files match the ASAR byte-for-byte. Authenticode remains `NotSigned`; no runtime restart or release.
- Dependency and server gates were refreshed after this pass: full `npm audit --audit-level=low` reports zero vulnerabilities; `go vet ./...` and `go build -trimpath ./...` pass. A fresh source runtime is still not exercised because the candidate is unsigned and this pass is limited to non-interactive audit actions.

### Backup artifact cleanup after verification or copy failure — 2026-11-27

- Backup review found that a database file created by `VACUUM INTO` was left in the backup directory if the subsequent permission tightening, integrity check, row-count check, or close failed. Such a file had not earned the normal “backup ready” result but could later be mistaken for a usable restore point.
- The same failure mode existed while copying uploaded media: a partial destination could be treated as an already-backed-up file on the next run. File-copy failures now remove their partial output through the same cleanup path. The cleanup regression confirms the partial artifact is removed and the original error remains observable.
- Backup tests and full Go tests, `go vet`, trimmed build, and diff check pass. Fresh gosec v2.30.0 reports 52 findings (previously 51); the new G703 is the cleanup `os.Remove` on app-generated filenames within the verified, owner-only backup directory. It is manually reviewed as constrained to that backup root and is not suppressed. Audit remains active.

### Direct-message cross-chat reaction/pin authorization — 2026-11-27

- Found a real authorization gap in DM reactions and pins: handlers verified that the authenticated user participated in the message, but did not verify that the URL's `peerId` was the other participant. A crafted request could mutate a private DM reaction/pin and send the resulting socket event to an unrelated user ID.
- Added a shared exact-participant check for both operations. Added an API regression that submits a message from one DM under an unrelated peer and verifies both requests return 404 and neither a pin nor reaction is persisted. DM pin/reaction listing now also propagates unexpected database read errors instead of silently returning partial data; deleted rows are skipped only for the explicit not-found case.
- The focused regression and full Go tests, `go vet`, trimmed build, and `git diff --check` pass. `govulncheck` reports no known vulnerabilities. Fresh gosec remains 52 with the same categories/counts; no warning was suppressed. Audit continues.

### Room reaction and pin read reliability — 2026-11-27

- Found that message-list enrichment silently replaced failed reaction/pin reads with empty values, making transient database failures look like valid empty state. Those failures now return an explicit server error on room history, thread history, and pinned-message reads.
- The reaction query previously scanned every reaction of a conversation type and filtered message IDs in Go. It now scopes the SQL query to the current message page, avoiding work proportional to all historical reactions on every page load. Deleted messages during pin-list assembly are skipped only for not-found; unexpected database errors are returned.
- Also separated room membership / message lookup database failures from actual missing records in the reaction and pin handlers. Added a store regression for reaction query scoping. Full Go tests, vet, trimmed build, and diff check pass. Audit remains active.
- Follow-up abuse review found reaction writes had no per-account rate limit, and DM emoji length was unbounded. Added a shared limit of 60 reaction writes per account per minute and the same eight-rune validation for both chat types; the DM regression verifies oversized/rejected writes do not persist. Full Go tests, vet, trimmed build, and diff check pass.
- Latest verification: client suite 271/271, configured lint clean, `govulncheck` reports no known Go vulnerabilities, and the fresh gosec results are summarized below. I attempted the user-approved silent test install into a new `%TEMP%` directory, but it did not create that directory or return; I interrupted the waiting installer and did not interact with any Windows security prompt. The existing temporary app was only screen-captured (no error dialog visible); this is not a fresh-launch result. No install completed, and no release/push/deploy occurred.
- Concurrent reaction toggles used to split an existence check from insert/delete, allowing a same-emoji double tap to hit a uniqueness/database error. `ToggleReaction` now uses `INSERT ... ON CONFLICT DO NOTHING` to linearize the toggle; a two-goroutine regression repeats the paired-toggle scenario 25 times and verifies both calls succeed and cancel out. Also corrected room message action handlers to validate positive IDs, report database errors distinctly, and obtain broadcast recipients before mutating persisted state; message edit now enriches reaction/pin state before the update, while account-key-copy socket updates omit those unrelated fields.
- Full Go tests, vet, trimmed build, and diff check pass after this follow-up. `go test -race` cannot run here because CGO is disabled and no C compiler is installed. Fresh gosec v2.30.0 now reports 53 findings (G104 0; G101 1, G124 3, G202 13, G304 10, G505 2, G703 21, G704 1, G710 2). The extra G202 is the generated placeholder-count SQL for the bounded current-page ID list; IDs remain bound parameters. No findings were suppressed. `govulncheck` had no known vulnerabilities on the current Go dependency set.

### CI signing and witness-token scope — 2026-11-27

- The macOS signing certificate was placed in job-wide environment, so it was inherited by PR dependency installation, tests, and unsigned builds. Removed the job-wide secret and made the certificate-presence check run only on release tags; signing credentials are now attached only to the Apple-signed build step. PRs keep the unsigned build path.
- The key-transparency witness workflow now defaults to read-only permissions, grants write only to its single job, disables checkout credential persistence, serializes scheduled/manual runs, and provides `GITHUB_TOKEN` only to the final push step. Fetching and committing the public witness snapshot run without a write token in the environment. The external response is capped at 25 MiB and checked against the expected JSON/hash shape before it can be committed.
- Added workflow regressions for secret/token scoping and full-SHA action pins. The targeted checks and complete client suite pass (273/273); configured lint and `git diff --check` pass. No workflow was dispatched, no tag/release was created, and nothing was pushed or deployed.

### Production edge compatibility recheck — 2026-11-27

- Repeated unauthenticated/read-only probes against the configured production host. `/api/health` still reports `latestVersion: 3.8.7`. `OPTIONS /api/me` with Electron origins `file://` and `file://localhost` returns 405 with no CORS allow headers. The same preflight from `https://localhost` returns 204 but omits `X-Device-Key`; the live edge also returns `X-Frame-Options: SAMEORIGIN` while current server/Caddy source requires `DENY`.
- This is an integration/release blocker for the current desktop source: `BrowserWindow` loads the renderer using `loadFile` with `webSecurity` enabled, and its API requests use authorization/device-key headers; the checked-in Go CORS middleware explicitly allows Electron file origins and `X-Device-Key`, but production is still on the older server behavior. Deploy the compatible server before distributing the client build. No credentials were sent and no server mutation/deployment was performed.

### Hosted CI and local-main synchronization — 2026-11-27

- Read-only GitHub Actions history shows the latest `push` build is still the successful 3.8.7 run on `f5e3366` (2026-11-16); there is no hosted run for the current local 3.9 audit state. `gh` CLI could not authenticate, so the connected GitHub read endpoint was used for this observation.
- Local `main` was 103 commits ahead and 8 behind `origin/main`; the eight remote commits were all scheduled witness snapshots and their only net file change was `transparency/key-history.json`. Merged those upstream snapshots locally without conflicts; current audit edits remain local and unpublished. No push or release was triggered.
- Installed and ran `actionlint v1.7.11` against both changed workflow files; it reports no workflow errors. The remote hosted CI gate remains open until the local main changes are published and a run succeeds.

### Fresh Go security-warning triage — 2026-11-27

- Re-ran gosec v2.30.0 on the current server source: 53 findings, including G104 = 0. Manually reviewed the reported categories: SQL concatenations use internal column/table/where fragments or generated placeholder counts while all data values remain bound; public file routes validate fixed-length random IDs/extensions and use configured data roots; OAuth endpoints are fixed provider URLs, test overrides accept only numeric loopback addresses, and the HTTP client refuses redirects; OAuth redirects are to the built-in provider or relative local paths with escaped error text. Cookie reports are the TLS/proxy-dependent `Secure` attribute while `HttpOnly` and `SameSite` are set. The SHA-1 reports are TOTP compatibility and TURN HMAC credentials; the G101 match is an OAuth URL constant.
- No new exploitable issue was confirmed in this pass. These findings are not suppressed and the scan is not called clean; path and configuration boundaries remain part of the continuing review. The full Go tests, vet, and build had passed after the last server-code changes; this turn changed no Go source.

### Dependency and live-window recheck — 2026-11-27

- `npm outdated` reports no stale client packages. `go list -m -u all` identified newer compatible patches for the direct crypto and SQLite dependencies; updated `golang.org/x/crypto` to v0.59.0 and `modernc.org/sqlite` to v1.63.0, including required `x/sys` and modernc runtime updates. The server test suite, `go vet`, trimmed build, and `go mod tidy -diff` pass after the update; Linux amd64 and arm64 builds pass for the server, backup utility, and mailtest utility; `govulncheck@latest ./...` reports no known vulnerabilities.
- Repeated the full client suite: 273/273 pass. Screen capture confirms the current temporary 3.9.0 window remains open in Account settings on the disposable audit profile. Capture only; no input, account change, chat open, or installer action was performed. This does not close the unsigned-installer or fresh-runtime error-dialog gates.

### Remove obsolete macOS updater network path — 2026-11-27

- Source review found unused legacy helpers that fetched GitHub release JSON directly. The active macOS updater now exclusively obtains the release manifest from the signed official feed; the old exported JSON fetcher accepted an arbitrary URL and buffered the response without a size bound. Removed the unused GitHub API constants and helpers so they cannot accidentally become a second, weaker update path.
- Focused macOS updater tests pass 11/11; full client suite 273/273, configured lint, and `npm audit --audit-level=low` pass. The macOS runtime remains unverified on this Windows machine; no candidate was installed.
- Rebuilt a separate unsigned Windows x64 3.9.0 candidate in `%TEMP%\sozvon-desktop-3.9.0-audit-20261127-b` so it did not overwrite the older candidate that is currently open. The package checker found all 140 required files and expected Electron fuses; the ASAR contains the current updater source byte-for-byte, and installer size/SHA-512 match `latest.yml`. Authenticode is `NotSigned`; the new candidate was not run or installed.

### Fresh 3.9.0 Windows installation and closed-pipe smoke — 2026-11-27

- Re-ran the current client suite (273/273), configured lint, and `npm audit` (0 vulnerabilities); Go tests, vet, and trimmed build also pass. The isolated Windows candidate passes the package checker (140 required files and expected Electron fuses).
- With explicit approval, installed the unsigned 3.9.0 setup into a dedicated TEMP directory and launched it with a separate profile. The fresh installed renderer reached the login screen, reported version 3.9.0 through accessibility, and remained responsive. The temporary installation was removed with its uninstaller.
- Reproduced the closed stdout/stderr reader scenario against the current unpacked candidate. After both parent read streams were closed, the app remained alive and responsive for 8 seconds and no Windows error dialog appeared. This verifies the guarded startup path under this local scenario; it does not replace a longer installed-runtime run or reproduce every prior popup trace.
- CSP remains a reviewed limitation: API and LiveKit signaling origins are configurable per server, and the grant's LiveKit host is only known at call time. The current renderer therefore still allows arbitrary HTTPS/WSS in `connect-src`; narrowing without a dynamic, authenticated origin policy would break self-hosted servers or calls. No speculative restriction was applied.
- Windows signing, hosted CI for local `main`, macOS runtime, Linux Coturn runtime, and production/source parity remain open. No push, release, or deployment.

### Renderer HTML-injection surface review — 2026-11-27

- Reviewed dynamic `innerHTML`/`insertAdjacentHTML` sinks in moderation, room lists, voice-state badges, and channel menus. Moderation renders server-controlled text and attribute values through HTML escaping; user-controlled labels in the other reviewed sinks are inserted with `textContent`, while inserted SVG fragments come from local icon constants. No injection path was found in this targeted pass. This is not a whole-renderer static analysis result.

### Production compatibility probe — read-only, 2026-11-27

- Queried only public `/api/health`, `/api/version`, and an unauthenticated OPTIONS preflight (no account/device credentials). Production still advertises latest client `3.8.7`. `OPTIONS /api/me` with `Origin: file://` returns 405 and no CORS allow headers, although the local 3.9.0 renderer uses that origin and sends `Authorization`/`X-Device-Key` preflights.
- The public response exposed two `X-Frame-Options` values (`SAMEORIGIN` and `DENY`) while checked-in proxy policy expects `DENY`. This is a production/source parity defect that needs server-side correction and a subsequent edge recheck. No server was modified or deployed.

### Local Windows secret-storage ACL review — 2026-11-27

- Read-only ACL inspection of the existing `%APPDATA%\Sozvon` directory and `device-key.bin`, `e2ee-identity-v2.bin`, and `e2ee-ratchet-v1.bin` found inherited full-control entries only for SYSTEM, local Administrators, and the current Windows account; no broad Users/Everyone entry was present. No file contents were read. Source confirms the device secret, identity, and ratchet state are encrypted using Electron safeStorage/Windows DPAPI before atomic replacement; POSIX atomic writes use mode `0600`.
- This verifies the observed current profile and source paths only; it is not an ACL test across alternate installation paths, beta profiles, restore/import directories, or installer-created directories. No permissions or profile data were changed.

### OAuth E2E cache isolation follow-up — 2026-11-27

- Hardened the standalone OAuth-window test cleanup to run after Electron's process exit and tolerate Windows cache handles that outlive `will-quit`. Added the test file to the standard Biome lint/format commands. Client suite passes 273/273, configured lint, Node syntax, and diff checks pass; `npm audit --audit-level=low` reports 0 vulnerabilities. Full Go tests, vet, and trimmed build pass.
- A screenshot-only recheck of the existing temporary 3.9.0 app shows it connected with 10 contacts and no visible error dialog. The OAuth-window E2E's identity/callback/cancel flows passed before the isolation change; a visual rerun was not done because that test opens windows on the user's desktop. No account, chat, installation, or user profile state was changed.
- Audit remains open: production 3.8.7 CORS/X-Frame-Options parity, Windows Authenticode signing, hosted CI for local unpublished `main`, and macOS/Linux runtime checks remain release gates.

### Desktop OAuth and multi-device runtime continuation — 2026-11-27

- Made the OAuth-window helper accept an optional visibility setting (default remains visible for the real sign-in flow); the E2E invokes it hidden so the desktop is not interrupted. The standalone scenario now uses the E2E runner's pre-created isolated `userData`/`sessionData` when present, and a per-test workspace profile otherwise; Electron cache is redirected into that isolated userData. A hidden Electron run passes the Yandex callback, auto-close, and user-cancel flows with no Chromium cache errors.
- Ran the sessions E2E and verified ticket-based websocket auth (no bearer in URL), remote session revocation clearing persisted and in-memory bearer, password rotation recovery, and re-login after vault failure. Ran the full multi-device E2E on an isolated server with its matching temporary signing key and an elevated test-only message rate limit: 51-message history backfill, interrupted pagination, thread recovery, status propagation, new-device history restore, two-device replies, logout cancellation, and post-logout session replacement all pass. Key-backup E2E confirms password login restores the same identity key. Initial attempts failed only because the test server's signing key did not match the test client and its default rate limit blocked the deliberately rapid 51-message fixture; neither failure was carried as a product defect.
- Client suite passes 273/273, configured Biome lint, syntax and diff checks pass, and `npm audit --audit-level=low` reports zero vulnerabilities. Full Go tests, vet, trimmed build, and govulncheck were also rechecked during this continuation.
- Rebuilt the local Windows x64 3.9.0 candidate with publishing disabled. The package checker verifies 140 required files and the expected hardened Electron fuses; packaged `oauth-loopback.js` matches source. Authenticode is `NotSigned`. No install, push, release, or deployment was performed.
- Still open: production 3.8.7 CORS/X-Frame-Options parity, Windows installer signing, hosted CI for unpublished local `main`, macOS runtime, and Linux Coturn runtime. The desktop audit continues.

### Main-process lint coverage and control-flow cleanup — 2026-11-27

- Audit found that Biome's `files.includes` excluded the root Electron main-process modules even when the package lint command named them. Expanded the root include and added a lint-only pass for all 37 first-party root JavaScript modules; renderer/E2E formatting remains scoped to its existing explicit set to avoid mass reformatting vendored/legacy files.
- The newly covered security-sensitive files exposed assignment expressions in device-key caching, OAuth request setup, and app shutdown callbacks, plus a misleading `unescape` identifier in link-preview entity decoding. Rewrote the assignments as explicit statements, changed the OAuth listener cleanup loop to a `for...of`, and renamed the entity decoder without changing parsing behavior. Formatting gaps in the two root OAuth/E2E policy files were corrected.
- Verification after the cleanup: client tests 273/273, expanded `npm run lint` exits 0 (non-blocking existing lint suggestions remain), `npm audit --audit-level=low` reports zero vulnerabilities, and full Go tests pass. This is not a full desktop-release approval: production edge parity, Windows signing, hosted CI for unpublished local `main`, macOS runtime, and Linux Coturn runtime remain open gates.
- Rebuilt the local Windows x64 3.9.0 installer using `--publish never`; its packaging checker reports 140 required files and the expected Electron fuses. The changed `main.js`, `device-key.js`, `oauth-loopback.js`, and `link-preview.js` match the sources inside `app.asar`. The standalone OAuth-window E2E passes both callback/auto-close and cancel-on-close paths on the updated source; release-version validation and `git diff --check` pass. Authenticode remains `NotSigned`; this rebuild was not installed, published, pushed, or deployed.

### macOS release-signing gate — 2026-11-27

- Found that the macOS workflow could upload and attach an unsigned DMG/ZIP on a release tag when `MAC_CERT_P12` was absent. The signed build also reused the developer/CI macOS configuration (`hardenedRuntime: false`), while Apple notarization requires a signed build with Hardened Runtime.
- Release tags now require the complete Developer ID certificate/password and Apple notarization credentials before build. Tag builds use a dedicated `electron-builder.mac-release.cjs` config with `hardenedRuntime`, `forceCodeSigning`, and `notarize` enabled; unsigned artifacts remain restricted to non-tag CI builds. Added workflow/config contract tests.
- Verification: focused workflow tests 4/4, full client suite 274/274, Go suite passes, `git diff --check` passes. `npm run lint` passes with existing advisory warnings. This Windows machine cannot execute the macOS signing/notarization runtime; the hosted macOS workflow must validate with repository secrets before a release tag can pass.
- No release, push, deployment, or changes to user profiles were made. A silent test invocation of the existing Windows installer returned 0 but did not create the approved `%TEMP%` target or an uninstall registration; no installed copy was found. I did not retry it or modify the user's installed app. The already-running isolated `win-unpacked` test instance remains untouched.

### Electron file-origin CORS verification — 2026-11-27

- Rechecked the previously listed CORS release concern with a fresh hidden Electron process using `BrowserWindow.loadFile` and a disposable local HTTP endpoint. The renderer reported `location.origin = file://`; the actual request carried the test `X-Device-Key` header but no `Origin` header, and Chromium sent a direct GET without OPTIONS. This demonstrates the production CORS preflight defect is not a blocker for the current packaged Electron `file://` request path. The production `https://localhost` OPTIONS response still omits `X-Device-Key`, so keep that as a separate WebView/mobile compatibility issue, outside this desktop-only audit.
- Production-safe unauthenticated checks: `https://localhost` preflight returned 204 with origin reflected but omitted `X-Device-Key`; `file://`, `file://localhost`, and `null` curl-simulated OPTIONS returned 405. The curl results are not representative of the desktop renderer request because the runtime test emitted no Origin/preflight.
- The Electron test used a temporary profile and local endpoint; it sent no account credentials, did not open the user's app, and removed its temporary files. No repository code changed in this investigation.

### EPIPE popup follow-up — 2026-11-27

- Reviewed the `main-log.js` guard against the supplied stack shape. It suppresses only EPIPEs from Electron's internal Console write path and retains fatal handling for unrelated uncaught exceptions; the focused mocked regressions pass.
- A hidden Electron probe that deliberately closed its stderr pipe was inconclusive: Electron's disposable process hit `EPERM` while writing the probe marker under the temporary profile and exited before recording the result. This did not reproduce the original `safeStorage`/launcher stack and is not counted as proof that the popup is fixed. The active Sozvon window was untouched; temporary probe files were removed.

### Windows NSIS runtime install attempt — 2026-11-27

- Re-tested the authorization-approved candidate with a pre-created install directory in `%TEMP%` and dedicated `APPDATA`/`LOCALAPPDATA`. NSIS exited with code 2 before producing `Sozvon.exe`; no uninstall registration or executable appeared in that target. The isolated temporary directory was removed after confirming no app process was running from it.
- This result does not validate or invalidate the installer contents. Package/ASAR/manifest checks continue to pass, but a successful install and launch remain unverified. The already-running `win-unpacked` audit copy and any system installation were left untouched.

### Screen-capture access and installer retry — 2026-11-27

- Screen capture is available through the desktop-control surface. A read-only accessibility snapshot of the isolated `win-unpacked` Sozvon window showed the app connected and its Friends view populated; no clicks or account/chat changes were made. The captured monitor image was occluded by Chrome, so it was not used as visual evidence for the app layout.
- One more isolated silent NSIS attempt using a fresh, empty `%TEMP%` target did not return a usable completion result. Process inspection showed no setup process and no app launched from that target; the empty target was removed. The existing `win-unpacked` runtime and system installation were untouched. Treat installer install/update as still unverified.
- No push, release, production change, or mobile-audit work was performed.

### Fresh desktop audit checks — 2026-11-27

- Repeated the full client suite: 274/274 passed. Go tests, `go vet`, trimmed Go build, and `govulncheck ./...` passed; no known Go vulnerabilities. `npm audit --audit-level=low` found zero advisories. Package checker confirms 140 required files and the hardened Electron fuses. Configured lint exits 0 with 18 warnings and 5 informational diagnostics; these are lint/style suggestions, not test failures.
- Tried a smaller Electron closed-pipe fixture to get runtime evidence for the EPIPE guard. The direct `electron.exe` fixture exited before its ready signal with Windows status `0x80000003`, matching the host's known direct Electron CLI limitation; it did not exercise the guard and is not counted as a pass. Probe files were removed. The application guard still has focused unit coverage, but the user's popup scenario remains runtime-unverified.
- Overall release readiness is unchanged: successful NSIS install/update, Authenticode, hosted CI for local `main`, macOS runtime/updater, real display/audio capture, and configured Linux SFU/TURN remain unverified.

### NSIS preflight isolation and workflow lint — 2026-11-27

- Ran the installer’s bundled `free-files.ps1` using the same Windows PowerShell executable and flags as NSIS against a newly created empty temporary install directory: exit 0, no lock report. This rules out a broken PowerShell preflight on the current host.
- A fresh silent NSIS attempt with an isolated install path, `APPDATA`, and `LOCALAPPDATA` still did not yield a setup process, installer log, or installed executable. It produced only an isolated Windows cache directory, which was inspected and removed. The interrupted launcher invocation is not counted as install success; NSIS runtime remains unresolved. No user installation or profile data was changed.
- Both GitHub Actions workflows pass `actionlint` v1.7.11 and parse with `js-yaml`; `git diff --check` passes. CI has not run for the unpublished local `main` worktree.

### Fresh desktop audit checkpoint — 2026-11-27

- Repeated the current client regression suite: 274/274 pass. Go tests and vet pass, `npm audit --audit-level=low` reports zero advisories, package checker confirms 140 required files and the expected Electron fuses, configured lint exits 0 (18 warnings and 5 informational diagnostics), and `git diff --check` passes.
- Rechecked the public production endpoints without credentials or mutation. `/api/version` still reports `latest: 3.8.7`; `/api/health` returns conflicting duplicate `X-Frame-Options` values (`SAMEORIGIN`, `DENY`) and duplicate `X-Content-Type-Options: nosniff`. Checked-in Go/Caddy setup normalizes these headers to one value; production/source parity remains unresolved and needs a server-side update and edge verification. Nothing was deployed.
- Read-only screen capture was available. The Sozvon window was occluded by Chrome, so the screenshot is not visual QA evidence; its accessibility tree shows the temporary app connected and 10 contacts. No app controls or user data were touched.
- The latest silent NSIS attempt did not produce a setup process or files in the isolated target. This supersedes any earlier successful-install note for the current rebuilt candidate: installation/update remains unverified. The setup is unsigned. No user install/profile, push, release, or deployment was changed.

### macOS updater signature preservation — 2026-11-27

- Source audit found the custom macOS updater removed the app's quarantine attribute and ad-hoc re-signed the new `.app` after validating the signed archive. That discarded the Developer ID identity produced by the notarized release pipeline and bypassed Gatekeeper's normal first-launch check.
- The updater now requires a valid Developer ID Application authority and Team ID, compares the new Team ID to an already signed installed copy, verifies the candidate before replacing the app, verifies it again after the move, and rolls back if validation fails. It no longer clears quarantine or overwrites the release signature. The release workflow already requires signing and notarization; local ad-hoc builds remain development-only.
- Focused macOS updater tests pass 11/11; full client tests pass 274/274, lint exits 0 with the same 18 warnings and 5 informational diagnostics, JS syntax checks and `git diff --check` pass. macOS runtime/signature verification cannot run on this Windows host and remains a hosted macOS gate. No release or deployment was performed.
- Regenerated both update shell scripts from source and checked them with Git Bash `bash -n`: both pass. Rebuilt the local Windows x64 3.9.0 candidate with publishing disabled; `app.asar` contains the updated `mac-update.js`, package checker confirms 140 files/fuses, and `latest.yml` matches the 130,363,149-byte installer. Authenticode is still `NotSigned`; candidate was not installed or released.
- A new silent install attempt of that rebuilt candidate remains inconclusive: the launcher wait did not return a usable result, and follow-up process/file checks found no setup process or installed executable in the isolated targets. Two empty scratch directories remain in `%TEMP%`; automatic safety review rejected their cleanup. This is not counted as a successful install; no installed app or profile was changed.

### Windows installer follow-up — 2026-11-27

- Repeated one isolated setup attempt with a fresh `%TEMP%` install path, dedicated `APPDATA`/`LOCALAPPDATA`, and an NSIS log path. The launcher returned no usable output; follow-up inspection found no setup process, no log, and no `Sozvon.exe` in the target. The existing unpacked Sozvon processes remained in their prior directory. This attempt does not verify installation; no user install or profile was modified.
- During the observed launch, Windows `smartscreen.exe` was active while the unsigned setup did not start and no installer window was exposed through the available window list. I stopped only the waiting shell command; I did not interact with or change Windows security. This reinforces that an Authenticode-signed candidate is required before a trustworthy install/update runtime check can be completed.

### Graceful application shutdown before update/uninstall — 2026-11-27

- Source review found the Windows pre-install cleanup script used `Stop-Process -Force` on every process whose executable matched the install path, and could elevate a second PowerShell process to force-kill an administrator-launched copy. This could discard unsaved drafts or other in-memory state.
- The script now uses the exact executable path only to identify the app, requests `CloseMainWindow()` on top-level windows, and waits for the app and file locks to exit. If the app does not close within the existing timeout, NSIS reports the owning process and asks the user to close it manually; there is no forced termination or elevation fallback. The fail-closed path remains when PowerShell/Restart Manager cannot check locks.
- Added regressions that forbid force-kill/elevation commands and require the graceful close plus manual-retry exit; a second regression requires file-lock API failures to stop the installer. Restart Manager errors now throw instead of being treated as an empty lock list, and PowerShell errors are terminating. Both focused tests pass, PowerShell parser reports no syntax errors, and a no-lock run against the actual `win-unpacked` directory exited 0. The full client suite passes 276/276. Lint exits 0 with the same advisory warnings. Rebuilt the local unsigned 3.9.0 installer; package checker confirms 140 required files and Electron fuses, and its size/SHA-512 match `latest.yml`. Installer runtime is still unverified because SmartScreen blocks/holds this unsigned candidate; no release, push, install, or deployment was performed.

### DM history mention metadata — 2026-11-27

- Found that `mention_all` existed in the messages table and DM JSON model, but the shared DM select/scan column list omitted it. Consequently both direct-message lookup and paginated history silently returned `MentionAll=false` for messages that had notified everyone.
- Added the column to `dmColumns`, scans it into the model, and added a regression that checks both `DMByID` and `DMHistory` against a persisted `mention_all=1` row. Targeted store regressions and fresh `go test -count=1 ./...` pass; `git diff --check` passes (Git only reports its existing LF/CRLF normalization notices).
- This is an additional history fidelity fix; it does not change message content or encryption. Desktop audit stays active; no release/push/deployment.

### Installer UI retry and live desktop snapshot — 2026-11-27

- With the user's approval, requested launch of the current 3.9.0 NSIS installer through the Windows UI for a separate temporary install. The UI automation request timed out; a fresh window inventory showed no installer window. Process inspection found the existing audit `win-unpacked` instance and Windows SmartScreen, but no installer process. I did not interact with Windows security prompts or alter system security settings. Therefore installer install/update is still unverified; this attempt did not change the existing install.
- Captured the current Sozvon window read-only. The accessibility tree reports “Подключено к серверу” and 10 contacts on the temporary audit profile. The monitor screenshot is occluded by Chrome, so it is not visual layout evidence; no app controls were clicked and no user data was changed.
- The installer retry is an environment gate, not an audit pass. Continue code-level audit and keep the 3.9 release blocked pending a signed, verifiable install/update path and hosted CI.
- Fresh verification after the DM-history change: client suite 276/276; full Go suite and `go vet` pass; `govulncheck@latest ./...` reports no known vulnerabilities; `npm audit --omit=dev` reports zero advisories; current branch remains `main`, and diff checks pass. The separate `govulncheck` executable is absent from PATH, so the scan was invoked through `go run`.

### Atomic backup publication and partial-media recovery — 2026-11-27

- Backup review found two interruption hazards: a database file received its final `.db` name before integrity/count validation completed, and a partial media copy could remain at its final name and be treated as already backed up forever.
- `VACUUM INTO` now writes a temporary file; only a closed, integrity-checked copy with at least the live row counts is atomically renamed to the timestamped `.db` path. Attachment/avatar copies now write to a same-directory temporary file, `Sync`, and rename on completion. Existing copies with a size different from their immutable source are discarded and recreated; non-regular target paths fail closed.
- Added a regression that seeds a truncated existing attachment backup and confirms the next run repairs it and leaves no temporary artifact. Backup tests, fresh full Go tests, `go vet`, trimmed build, and `git diff --check` pass. The test does not simulate power-loss/storage hardware behavior; deployed scheduled backups still need operational monitoring.
- A follow-up retention review found that an old media copy could be immediately pruned when its source disappeared, despite recent database snapshots still referencing it. Each successful backup now refreshes the copy timestamp while the source still exists, starting the retention window after the last observed live copy. Regression verifies retention while live and pruning after 14 days as an orphan; backup tests and the full Go checks pass again.

### Offsite backup encryption and media coverage — 2026-11-27

- Media durability review found avatar/banner/icon uploads closed newly written files without flushing their contents, then persisted the database reference. `writePrivateFile` now calls `Sync` before `Close`; failures remove the incomplete file and prevent the caller from storing the reference. This makes file contents durable before the DB link is committed, while directory-entry durability after file creation is not guaranteed. Full Go tests and `git diff --check` pass. No production data was touched.

- Deployment audit found that the current systemd offsite job did not use the documented GPG helper: it made a plaintext `.db` snapshot, uploaded only that database to a regular S3 remote, and omitted the retained attachment/avatar directories. This left message metadata at the provider in plaintext and made offsite restore incomplete for media.
- Reworked the job to fail closed unless its configured rclone remote is `crypt`, with data encryption enabled, standard filename encryption, and directory-name encryption enabled. It now copies the complete local retention set (database snapshots, attachments, avatars) through that remote and excludes in-progress `.partial` files. Old S3 objects are not migrated or deleted by this code; an operator must review those objects separately. Local backups remain owner-only plaintext (0700 directory/0600 files), and the docs now state that boundary instead of claiming local GPG encryption.
- Added a shell integration regression with a stub rclone that proves plain S3, disabled data encryption, plaintext filenames, an unscoped crypt root, and parent-directory traversal are rejected before upload/retention, while a valid scoped crypt path copies the full backup directory and applies retention only there. `bash -n`, the integration check, `actionlint v1.7.11`, and `git diff --check` pass locally; the workflow runs the same check on Ubuntu. No VPS config was read, no remote data was sent/deleted, and nothing was deployed.
- The same pass found the VPS installer always fetched the amd64 rclone package despite explicitly supporting ARM64 release builds. It now chooses the package matching `dpkg --print-architecture`, verifies the package's declared architecture before installation, and removes the temporary `.deb` even if installation exits early. The root offsite unit is additionally confined with systemd filesystem, device, privilege, and address-family restrictions; its writable paths are limited to the backup directory and dedicated cache. Added a CI contract check for these deployment assumptions. Local shell and Go checks pass; no VPS was changed.
- Follow-up reliability review found the offsite service returned success when rclone was absent, even with a configured backup account. It now fails visibly in that case, and setup refuses to enable a non-working backup configuration when the required rclone version is unavailable. The unset-config case remains a successful intentional skip. A stubbed regression covers the missing-rclone failure; no VPS was changed.
- Backup concurrency review found `copyDatabase` compared the completed `VACUUM INTO` snapshot against row counts sampled before the snapshot began. A concurrent message deletion could therefore make the backup job reject a valid, internally consistent database and leave the day without a fresh restore point. Removed the unstable cross-snapshot comparison while retaining `PRAGMA integrity_check` and required-table queries against the copied DB. Full Go tests and vet pass after this correction; no backup or production data was modified.

### Identity IPC rate-limit and package audit — 2026-11-27

- A renderer-controlled identity context (`server`/`userId`) selected a separate entry in an unbounded `Map` for the identity-key open limit. An injected renderer could vary that context on every IPC request, bypass the 240/minute limit and grow retained rate-limit entries. Replaced this with one process-wide rolling limiter (at most 240 timestamps retained), plus a boundary/expiry regression. The client suite passes 277/277.
- The limiter now measures its window with monotonic `performance.now()` rather than wall-clock time, so system clock adjustments cannot reset or stretch the quota window. Client tests and lint pass (lint remains exit 0 with 18 pre-existing warnings and 5 infos); the local Windows 3.9.0 candidate was rebuilt and its 141-file package/fuse contract passes. It is unsigned and was not installed or published.
- The existing local Windows 3.9.0 package predated the new limiter; `check-package.js` correctly failed because the module was missing from its ASAR. Rebuilt a local x64 candidate with `--publish never`. The package checker now verifies 141 required files and hardened Electron fuses. The candidate remains unsigned; no install or release was attempted.
- Ran `e2e-multidevice` through the dedicated disposable runner (loopback API, temp DB/signing key, isolated hidden Electron profiles). It passed: a 51-message account-copy, interrupted paging/503 retry, watermark behavior, thread recovery across the page boundary, clean-profile recovery of the oldest DM/room messages, cross-device reply/status, logout cancellation, 401 bearer cleanup and vault-failure login. The run completed in 70s; a missing-audio-device WebAudio warning was non-fatal. This is functional evidence for the current client source, not a visible or signed installer smoke.
- Re-ran `e2e-moderation-notifications` on the same style of disposable loopback API: moderator notification, navigation to the report, disposition, and author feedback all passed. No production API or account was used.
- Re-ran `e2e-e2ee` against a disposable API: distinct identity keys, encrypted DM and v2 history, matching safety fingerprint, encrypted file transfer, room V4 access before/after join and kick, password-protected key restoration, and history decryption on the second device all passed. No production credentials or persistent test profiles were used.
- Re-ran `e2e-sessions`: WebSocket ticket auth keeps bearer tokens out of URLs, revoked devices clear both persisted and in-memory bearers, password rotation preserves the current session, and a vault write failure safely clears the profile before allowing a later login. `e2e-phone-link` also passed its desktop identity-row/status flow; this is client UI coverage, not a live Telegram callback integration test.
- Extended the sessions E2E to cover Telegram-style fresh-login protection end to end: immediately after registration, the UI shows the 24-hour restriction for “revoke other sessions” and the server retains both sessions. The updated scenario passes against the disposable API.
- The separate media durability finding is also fixed: new avatar/banner/icon file contents are synced before a database reference is committed. Full Go tests, vet, build, and `git diff --check` passed. UI and installed runtime remain unverified while the Sozvon window is minimized and the unsigned install gate is unresolved.

### Early Electron EPIPE startup coverage — 2026-11-27

- Audit found a startup race in the repeated main-process EPIPE reports: stdout/stderr were guarded before Electron loads, but `console.*` wrappers and the process uncaught-exception fallback were installed only after Electron and other modules had initialized. A log emitted in that interval could still escape the guard.
- Installed both guards at the top of `main.js`, before importing Electron. Their reporter is now updated after the app log path becomes available without adding duplicate stream/process listeners. EPIPE from Electron's console remains contained; unrelated EPIPE exceptions still follow the normal fatal path.
- Added regressions for early installation followed by late reporter binding. The full client suite passes 279/279; focused logger tests pass 9/9; `npm run lint` exits 0 with the existing warnings/infos. The Android session-label path was also traced from login and refresh through the sessions API: native app version header produces `Созвон <version> · Android`, WebView fallback is `Созвон · Android`, and Chrome remains `Браузер · Android`.
- The Sozvon audit window remains minimized. I did not activate it; EPIPE runtime reproduction and visible UI checks remain unverified. No installer run, release, push, or deployment was performed in this step.
- После исправления пересобран локальный `Sozvon-Setup-3.9.0.exe` (`--publish never`): пакетный контракт подтверждает 141 файл и Electron fuses; `main.js` и `main-log.js` в ASAR совпадают с исходниками. Authenticode остаётся `NotSigned`; кандидат не устанавливался, поэтому исправление ещё не подтверждено на установленном пользовательском приложении.
- Fresh cross-layer check for this checkpoint: `go test ./...` and `go vet ./...` pass; `npm audit --audit-level=low` reports 0 vulnerabilities. These checks do not close hosted CI, signing, or installed-runtime gates.

### Link-preview IPv6 policy parity — 2026-11-27

- Cross-layer URL review found the desktop client rejected `2001:10::/28` and `2001:20::/28`, while the Go preview fetcher's outbound-IP filter omitted both ranges. Added both to the server denylist and expanded its public/private address regression. The IANA registry identifies `2001:20::/28` as ORCHIDv2 special-purpose space; this is a defense-in-depth policy-parity fix, not evidence of a demonstrated internal-network exploit ([IANA IPv6 Special-Purpose Address Registry](https://www.iana.org/assignments/iana-ipv6-special-registry)).
- Server link-preview tests pass; client preview and URL-policy tests pass 17/17; fresh `go test ./...` passes. This server-side change has not been deployed; production behavior remains unchanged pending the user's release workflow.

### Renderer link-preview IPv6 parity follow-up — 2026-11-27

- A second policy comparison found that server-side fetching and the main-process preview code rejected `2001:10::/28` and `2001:20::/28`, while the renderer URL policy still allowed them. Direct video previews use the renderer policy, so those special-use IPv6 targets could bypass the UI-side filter.
- Added both prefixes to the renderer denylist and regression cases to `url-policy.test.js`. The focused URL-policy suite passes 5/5 and `git diff --check` passes (Git emits existing line-ending normalization notices). This aligns the browser-facing validator with the main process and server; no exploit or production access was observed.
- Re-tried the user-approved isolated 3.9.0 install from the freshly built candidate. Windows SmartScreen appeared and no installer process or installed files were produced in the temporary target. I did not bypass or interact with the security warning. Install/update runtime remains unverified; no production installation or release occurred.
- Read-only review of IPC and screen-share flow found privileged IPC gated to the trusted top-level renderer; screen/window names use `textContent`, and screen capture consumes its one-use selection. No defect was confirmed in these reviewed paths. The Sozvon window remains minimized; I did not activate it.
- After the renderer policy correction, rebuilt `client/dist/Sozvon-Setup-3.9.0.exe` with publishing disabled; electron-builder reports the complete package contract (141 files) and enabled Electron fuses. It remains unsigned, and the isolated install is blocked at Windows SmartScreen, so this build is not treated as installed or release-ready.

### Linux secret-storage fallback — 2026-11-27

- Reviewed the Linux storage provider used by the pinned Electron 45.5.0 / Chromium 156.0.8078.109. Chromium's `PosixKeyProvider` uses the fixed legacy `v10` key; Electron documents the `basic_text` backend as unprotected fallback storage. `isAsyncEncryptionAvailable()` alone therefore does not establish that secrets are protected.
- Updated `client/safe-storage.js` to permit new encryption only when Linux reports a recognized OS key store (`gnome_libsecret` or KWallet variants). The fail-closed rule applies to device/session secrets and persisted E2EE identity/ratchet state. Legacy ciphertext remains readable for continuity, but key-rotation ciphertext is not rewritten until a protected key store is available. Unknown Linux backend values also fail closed.
- Added Linux regressions for `basic_text` read-without-write behavior, key-store encryption/migration, and unknown/missing backend detection. Focused safe-storage suite passes 6/6; full client suite passes 282/282. This is unit evidence; Linux packaged runtime and migration on an actual keyring are not yet available on the Windows host.
- Primary references: [Electron safeStorage platform semantics](https://www.electronjs.org/docs/latest/api/safe-storage) and [Chromium 8078 PosixKeyProvider source](https://chromium.googlesource.com/chromium/src/+/refs/branch-heads/8078/components/os_crypt/async/browser/posix_key_provider.cc).
- Rebuilt local Windows x64 3.9.0 with publishing disabled after the fix: package checker confirms 141 required files and Electron fuses; `safe-storage.js` in `app.asar` byte-matches source. Candidate remains unsigned and has not been installed; SmartScreen/install and hosted CI gates remain open.

### Fresh verification — 2026-11-27

- Revalidated current `main` worktree: full Go tests and `go vet` pass; `govulncheck@latest ./...` reports no known Go vulnerabilities; `npm audit --audit-level=low` reports zero advisories; `actionlint@latest` passes all workflows; `git diff --check` passes. `actionlint` is not on PATH, so it was invoked with `go run` without modifying repository dependencies.
- These checks do not close release gates: hosted CI has not run for the unpublished worktree, the 3.9.0 NSIS candidate is unsigned and has not installed under SmartScreen, and Linux/macOS runtime paths still need their native OS coverage.
- Re-ran four high-risk desktop integration flows with the disposable loopback runner: multi-device 51-message history/backfill and cancellation (70s), E2EE/file transfer/key restore (9s), session tickets/revocation/password rotation/vault failure (4s), and moderation report notification → decision → author feedback (4s). All passed; the runner used a temporary database/signing key and isolated Electron profiles, then exited 0 and cleaned its fixture. The WebAudio no-device warning in the media setup was non-fatal.
- Additional hidden desktop E2Es pass: hubs/rooms and cross-client updates, contrast/theme behavior, groups, chat/history/media/markdown safety/GIFs, friend requests/blocking, unread state, phone-link UI, automatic key backup recovery, 2FA, OAuth registration/login and in-app callback/cancel, push-to-talk, and sound playback. Screens that explicitly require a foreground-visible app (`layout`, `look`, `spacing`, `themes`, `fuji`, `room-groups`) were not forced over the user's desktop; those remain a visual/runtime gate, not a pass.

### Continued source review — Gosec paths and renderer HTML — 2026-11-27

- Re-ran gosec v2.30.0 on the current server tree: 57 findings (G703 26, G202 13, G304 9, G124 3, G505 2, G710 2, G101 1, G704 1). This is a static-analysis candidate count, not 57 confirmed vulnerabilities; the scan remains non-clean and is not represented as a pass.
- Manually followed the highest-risk path candidates in backup, upload/media serving, and OAuth. Backup inputs are operator-configured directories; directory roots are checked with `Lstat` to reject symlinks, enumerated file names come from `ReadDir`, symlink entries are skipped, writes use exclusive/temp files and private modes, and media/upload IDs are constrained before serving. OAuth requests use fixed provider endpoints (or a test-only loopback endpoint) and disable redirects so credentials/tokens cannot be forwarded to another host. No exploitable remote traversal or SSRF was confirmed in these reviewed paths. A local privileged filesystem actor/TOCTOU threat is not covered by this conclusion.
- Reviewed interpolated renderer HTML candidates in status/profile/room/hub/thread/moderation surfaces. User-controlled names, report text, and mentions are escaped or written with `textContent`; remaining interpolations are finite status enums, fixed SVG/icon strings, or booleans. No confirmed renderer injection was found in this pass.
- Read-only UI capture could not run because the existing Sozvon window is minimized; I did not activate it to avoid covering the user's work. Visual checks remain open.

### JWT signing-secret path validation — 2026-11-27

- Continued triage of file-path warnings and found `auth.Secret` accepted any filesystem object at `<dataDir>/secret.key`; an existing symlink could make startup read and chmod a target outside the protected data directory. Existing data directories are tightened to owner-only, but that does not validate a pre-existing secret-file entry.
- The loader now uses `Lstat`, accepts only a regular non-symlink file, and creates a missing secret with exclusive creation to avoid following a raced-in path. Newly written secret bytes are flushed before startup continues; failed writes remove the incomplete file. Existing regular secrets and configured `JWT_SECRET` keep their prior values.
- Added a POSIX regression that seeds a symlink to a file outside the data directory and verifies startup rejects it without changing the target. Focused auth tests, full `go test ./...`, `go vet ./...`, `go build -trimpath ./...`, and `git diff --check` pass on Windows; the symlink-specific test is skipped on Windows and still needs Linux CI execution.
- No production data, release, push, or deployment was changed.
- Follow-up fail-closed check: an existing zero/whitespace-only `secret.key` could otherwise produce tokens signed with an empty HMAC key. The loader now rejects an empty legacy key rather than silently starting insecurely; added a regression. Full Go tests, vet, and trimmed build pass. Linux-only symlink execution remains unavailable locally because WSL and Docker are not installed; Windows CI cannot exercise that case.
- Hardened the JWT-secret read against a path swap between `Lstat` and read: it now opens the file, compares the opened file identity with the lstat result, applies owner-only mode through the open descriptor, reads at most 4 KiB, and checks close errors. Full Go tests, vet, and trimmed build pass again. The Windows host still cannot create symlinks, so that exact regression remains a Linux CI check.

### Link-preview SSRF boundary follow-up — 2026-11-27

- Re-traced the desktop main-process preview path and Go legacy preview path. Both validate HTTP(S), block private/special IP ranges, reject DNS answers containing any blocked address, pin the Node connection to the checked DNS result, and re-check each redirect before connecting. Media proxying is main-process only, revalidates every redirect, caps body/range size, and serves a strict raster/video MIME allowlist. No SSRF bypass was confirmed in this pass.
- Fresh client link-preview and renderer URL-policy regressions pass 17/17; Go `internal/linkpreview` tests pass. This is source/unit evidence, not an external-network penetration test.

### Key-transparency witness workflow contract — 2026-11-27

- Found a concrete CI regression: `/api/key-transparency/export` serializes `changedAt` as an integer Unix timestamp (`int64`), but the scheduled witness workflow required it to be a string. This rejects every non-empty export, so the daily external witness stops updating once there are key-history records.
- Updated the workflow schema check to accept only non-negative numeric timestamps. Added a Go API regression for the JSON type and a client workflow regression so the producer/consumer contract stays aligned.
- Verified `node --test test/workflow-action-pins.test.js` (4/4) and full `go test ./...`; `git diff --check` passes. No workflow was dispatched, and no push, release, or deployment was made.

### Key-transparency witness workflow contract — 2026-11-27

- Found a concrete CI regression: `/api/key-transparency/export` serializes `changedAt` as an integer Unix timestamp (`int64`), but the scheduled witness workflow required it to be a string. This rejects every non-empty export, so the daily external witness stops updating once there are key-history records.
- Updated the workflow schema check to accept only non-negative numeric timestamps. Added a Go API regression for the JSON type and a client workflow regression so the producer/consumer contract stays aligned.
- Verified `node --test test/workflow-action-pins.test.js` (4/4), the full client suite (282/282), and full `go test ./...`; `git diff --check` passes. No workflow was dispatched, and no push, release, or deployment was made.
- A second witness reliability mismatch: its API is rate-limited to four exports per minute, while `curl --retry 5 --retry-delay 3` could make six attempts and self-trigger the limit. Reduced this to four total attempts with a 15-second delay and added a workflow regression. The focused workflow tests pass 4/4 after both corrections; the local host lacks `jq`, so the actual runner's jq command has not been executed locally.

### Ed25519 key-history signing-key file boundary — 2026-11-27

- The server previously loaded `UPDATE_SIGNING_KEY` with an unchecked `os.ReadFile`. A symlink could redirect the process to a different file, and on POSIX an accidentally group/world-readable key could expose the signing identity and allow forged key-history signatures.
- `loadKeySigningKey` now requires a regular non-symlink file, checks POSIX mode bits are owner-only, opens and verifies file identity against the initial `Lstat`, bounds input to 16 KiB, and checks read/close errors before parsing PKCS#8 Ed25519.
- Added regressions for symlink rejection and group-readable key rejection (both skip on Windows because Windows ACLs do not map to POSIX mode semantics). Full `go test ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. The updated gosec scan reports 59 candidates, including one expected taint warning on the now-validated operator-configured key path; it is not claimed clean. Linux execution of POSIX file-mode regressions remains a hosted-CI check.
- Triage follow-up on the refreshed gosec report: the remaining G124 cookie candidates set `HttpOnly`, `SameSite`, and `Secure` according to TLS/reverse-proxy state; G710 redirects stay on the fixed local `/?oauth_error=...` route; G505 SHA-1 uses are protocol-mandated HMAC-SHA1 for TOTP and TURN REST credentials; G704 targets fixed Yandex endpoints or a validated loopback-only test base and explicitly refuses redirects. These are reviewed false positives/design constraints, while G703/G304 file-path candidates remain a manual-review list rather than a clean scan claim.

### Upload directory symlink boundary — 2026-11-27

- Manual G703/G304 review found that media directories were created/tightened with `MkdirAll`/`Chmod` without checking whether the final `avatars`/`files` entry was a symlink. A pre-planted symlink could redirect uploads outside the configured data directory and chmod its target.
- `ensurePrivateDir` now verifies the final path with `Lstat` and rejects symlinks/non-directories before changing permissions. Avatar/banner/wallpaper storage already uses this helper; ordinary file upload now uses it too instead of a raw mkdir/chmod sequence.
- Added a POSIX regression that verifies a symlink is rejected and the outside target's permissions are unchanged. Full `go test ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. The symlink regression is skipped on Windows and must run in hosted Linux CI. No server data or deployment was changed.

### OAuth callback transport policy — 2026-11-27

- The OAuth callback base accepted configured `PUBLIC_URL` without checking its scheme or URL components. A mistaken external `http://` value could send authorization codes over cleartext. Configured public origins now require HTTPS; plain HTTP is allowed only for localhost/loopback development, and userinfo/query/fragment are rejected.
- The state cookie is now marked Secure whenever the configured callback origin is HTTPS, even if TLS terminates at a proxy that does not forward `X-Forwarded-Proto`. Added URL-policy and cookie-flag regressions.
- Full Go tests, `go vet ./...`, and `go build -trimpath ./...` pass. Deployment configuration was not changed.
- Fresh dependency checks after the current worktree changes: `npm audit --audit-level=low` reports 0 advisories; `govulncheck@latest ./...` reports no known Go vulnerabilities.

### Firebase service-account key file boundary — 2026-11-27

- The FCM service-account JSON was read from an environment-configured path with unchecked `os.ReadFile`. A symlink could redirect the read, POSIX group/world permissions could expose the private signing key, and an oversized file could cause unnecessary memory use.
- `newPushService` now accepts only a regular non-symlink file, requires owner-only POSIX permissions, verifies the opened file identity against `Lstat`, caps the read at 64 KiB, and propagates read/close failures. README documents the required permissions and read-only container mount.
- Added regressions for accepted owner-only credentials, symlink rejection, and group-readable rejection (POSIX-only cases skip on Windows). `go test ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. The POSIX-specific branches still need hosted Linux execution.
- Re-traced the gosec G202 SQL-concatenation candidates: query identifiers originate from fixed `userColumns`/constant table names or internal fixed setting fragments; runtime values remain SQL parameters. Variable placeholder lists are generated only from slice length, not from the values. No user-controlled SQL fragment was found in the reviewed candidates; this is a manual source review, not a clean static scan claim.
- No push, release, production change, or mobile-audit work was performed.
- Follow-up regression: oversized service-account JSON (>64 KiB) is rejected before JSON parsing; the full Go suite passes after adding the case.
- Refreshed the full gosec v2.30.0 scan after the Firebase change: 60 candidates (G703 28, G202 13, G304 10, G124 3, G505 2, G710 2, G101 1, G704 1). This is not a clean scan. Manual review of G703/G304 callsites traced runtime paths to operator-configured roots plus validated IDs/regular `ReadDir` entries; no remotely supplied path segment was found in the reviewed callsites. The backup job additionally rejects symlink source/destination directories and ignores symlink entries. The scan still needs a documented suppression/clean-up pass if we want CI to enforce zero candidates.
- `go test -race ./...` could not run on this Windows host: CGO is disabled and no GCC toolchain is installed. This remains an environment check, not a test pass.
- Requested a read-only capture of the existing Sozvon main window. Windows reports it is minimized; capturing it would require restoring/activating it, which I did not do because the user authorized screen capture but not interrupting the active desktop. Visual state therefore remains unverified in this checkpoint.

### Main-process diagnostic log permissions — 2026-11-27

- Manual audit found `main.log` was appended with default creation permissions. On POSIX this could leave diagnostic stacks readable by other local accounts when the process umask is permissive; the logger also did not reject a symlink at the log path.
- `writeMainError` now opens with owner-only creation mode, uses `O_NOFOLLOW` where available, verifies the opened descriptor and path still refer to the same regular file, tightens existing POSIX file permissions to `0600`, and closes the descriptor in all paths.
- Added regressions for logging without stderr plus POSIX mode and symlink cases. Focused tests pass on Windows (9 pass, 2 skipped because Windows does not provide the POSIX permission/symlink behavior); full client suite passes 282 with 2 expected skips. Lint exits 0 with the known warning/info diagnostics. The POSIX branches require hosted Linux CI.
- No UI interaction, package build, release, push, or deployment was performed.
- Final checkpoint after adding coverage for tightening an already-existing permissive log: the full client suite is 285 total, 282 passed and 3 POSIX-only cases skipped on Windows; no failures.
- Rebuilt local x64 Windows candidate 3.9.0 with `--publish never` after the logger change. Package checker confirms 141 required files and hardened Electron fuses; `main-log.js` extracted from `app.asar` byte-matches source. Installer SHA-512 matches `latest.yml`. The artifact remains unsigned and was not installed or published; do not treat it as release-ready.

### G101 credential-scan false positive triage — 2026-11-27

- The single G101 finding was the public Yandex OAuth token endpoint URL (`https://oauth.yandex.ru/token`), not a credential. Added an inline rule-specific explanation; a focused G101 scan now reports zero findings.
- Refreshed full gosec v2.30.0: 59 candidates remain (G703 28, G202 13, G304 10, G124 3, G505 2, G710 2, G704 1). The G101 reduction is a precise false-positive clarification; the complete scan remains non-clean and outstanding findings are not suppressed wholesale.
- After the source annotation, `go test ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. No server release/deployment was made.
- Rechecked the local Linux test path: `wsl.exe` is present but has no installed distribution; Docker is unavailable. The Windows-hosted POSIX checks remain unexecuted locally and need Ubuntu CI (already configured for Go tests) before treating them as runtime evidence.

### Key-transparency witness signature validation — 2026-11-27

- Security review found the scheduled witness workflow only checked JSON field shapes and that signatures were non-empty before committing the server snapshot. A malformed or altered snapshot could therefore be recorded as witnessed even though clients independently verify the server signature.
- Added a bounded Node validator that verifies every Ed25519 signature with the same pinned public key as the desktop client, enforces canonical 64-byte signatures, validates each user's full `prevHash` chain, checks timestamp bounds, and rejects duplicate users/oversized snapshots. The workflow now runs it before staging any data; added the pinned Node setup action.
- Added regressions for valid snapshots, bad signatures, broken chains, malformed signatures, duplicate users, and timestamps. The focused suite passes 9/9; the full client suite passes 287/290 with 3 platform-specific tests skipped; `actionlint` passes. Lint exits 0 with 18 existing warnings and 5 informational diagnostics.
- Follow-up transport hardening pins both the witness download and all redirects to HTTPS (`curl --proto '=https' --proto-redir '=https'`). The workflow regression now enforces this; the focused suite remains 9/9 and `actionlint` passes.
- Validated the checked-in witness snapshot against the pinned key: 14 users and 14 entries pass. Its `updatedAt` is later than the last key-change timestamp, so the validator allows both legacy export-time and current entry-time semantics while rejecting snapshots older than their entries.
- This is local source/test evidence only. Hosted CI has not run, no repository push/release/deployment was made, and the Windows candidate remains unsigned; its isolated install is still blocked by SmartScreen and was not bypassed.

### SQLite path-link hardening — 2026-11-27

- Manual G703/G304 follow-up found that `store.Open` secured the configured data directory, then passed `sozvon.db` directly to SQLite without checking pre-existing database or journal paths. A stale symlink/special file in a formerly permissive directory could redirect SQLite I/O outside the intended data directory.
- Startup now rejects any existing non-regular or symlink path among `sozvon.db`, `-wal`, `-shm`, and `-journal` before SQLite opens them. Added a regression for all four paths that confirms the external target remains unchanged.
- Full `go test -count=1 ./...` and `go vet ./...` pass on this Windows host. The symlink regression is skipped on Windows because creating filesystem symlinks may require developer mode; the configured Ubuntu CI run must execute it before considering this platform-specific behavior verified.
- Refreshed gosec v2.30.0 against the post-fix tree: 59 candidates (G703 28, G202 13, G304 10, G124 3, G505 2, G710 2, G704 1). No new candidate was introduced, but the scan remains non-clean; path findings are still a manual-review list rather than suppressed.
- No desktop UI was activated, and no install, push, release, or deployment occurred. The broader audit remains active.

### Desktop verification checkpoint — 2026-11-27

- Re-ran the full desktop client unit suite: 290 tests, 287 passed, 0 failed, 3 skipped for platform-specific behavior. `npm run lint` exits successfully with 18 existing warnings and 5 informational diagnostics.
- After the latest Go path hardening, `go test -count=1 ./...`, `go vet ./...`, and `go build -trimpath ./...` pass. `govulncheck@latest ./...` reports no known Go vulnerabilities; `npm audit --audit-level=low` reports zero advisories. The separate gosec scan still has 59 candidates and is not clean.
- Existing device-label logic and regressions distinguish Android WebView app sessions (`Созвон · Android`) from Chrome browser sessions (`Браузер · Android`); desktop sends its installed version through `X-Client-Version`.
- Visual app verification is still open because the current Sozvon window is minimized and would need activation to capture. No UI input, install, release, push, or deployment was performed. 3.9 is not release-ready; continue audit.
- Re-ran four isolated hidden-window E2E scenarios against a disposable Go API on loopback: `e2e-sessions`, `e2e-multidevice`, `e2e-e2ee`, and `e2e-key-backup` all passed. Coverage included fresh-login session-revocation restriction, revocation clearing saved/in-memory bearer, password rotation, 51-message history backfill/retry/thread recovery, status propagation, logout cancellation, E2EE message/file/room behavior, kicking a former member, and password-based key restoration. The temporary server process was stopped and the E2E runner removed its own profile directories.
- Windows safety policy rejected deletion of the outer temporary E2E folder after I verified it was under `%TEMP%`; it may still contain only disposable test DB/media and the generated test signing key, at `C:\Users\solom\AppData\Local\Temp\sozvon-desktop-audit-e2e-20261127`. No user credentials or production data were used.

### Backup SQLite path validation follow-up — 2026-11-27

- Extended the SQLite symlink/special-file guard to the standalone backup utility, which opens the live database outside `store.Open`. It now rejects symlinked or non-regular `sozvon.db`, `-wal`, `-shm`, and `-journal` before creating a backup artifact. POSIX regression cases verify all four links are rejected and their external targets remain unchanged; they skip on Windows and still need Linux CI execution.
- Full Go tests, `go vet`, and `go build -trimpath` pass after the change. Client suite remains 287/290 passing with three platform skips; npm audit is clean. Full gosec remains at 59 candidates (28 G703, 13 G202, 10 G304, 3 G124, 2 G505, 2 G710, 1 G704), with no new candidate from the backup guard.
- Sozvon is still minimized. Screen capture requires activation, which would take focus from the user's desktop, so visual interaction was not performed. No release, push, install, or deployment was performed; 3.9 remains not release-ready.

### Windows 3.9.0 packaging checkpoint — 2026-11-27

- Rebuilt the Windows x64 3.9.0 installer with `npm run dist` (`--publish never`). The package checker found all 141 required files and verified Electron fuses (Node execution and inspector disabled; ASAR integrity and only-load-from-ASAR enabled).
- Independently confirmed `latest.yml` size/SHA-512 matches the installer and that packaged `main.js`, `main-log.js`, `safe-storage.js`, and `renderer/index.html` byte-match source. Authenticode reports `NotSigned`; this verifies packaging integrity only, not Windows trust, install/update runtime, or release readiness.
- No installer was launched, no security prompt bypassed, and no release/push/deployment occurred. UI/installed-runtime, hosted CI, Linux-only symlink tests, macOS, screen capture grants, SFU, and production edge parity remain open gates.
- Release-version check and focused updater/download-verifier/signed-installer tests pass (15/15). The live Sozvon window remains minimized; capture requires activation, so no foreground takeover was performed.
- Validated both workflow YAML files with current `actionlint`; also cross-built the Go server and backup utility with `CGO_ENABLED=0` for Linux amd64 and arm64. All four cross-builds pass. This does not execute Linux symlink/permission tests; those remain a hosted Linux CI gate.

### Production edge headers and version recheck — 2026-11-27

- Read-only GETs to the public health/version endpoints returned health `200` and server version `3.8.7`. The health response still contains both `X-Frame-Options: SAMEORIGIN` and `X-Frame-Options: DENY`, plus a broad edge CSP. No authentication, account data, or write request was sent.
- The current VPS setup template removes any upstream `X-Frame-Options` before setting one `DENY`; `check.sh` also rejects a header unless it occurs exactly once. Added a shell contract regression to keep both protections in place; Bash syntax checks and `test-setup-contract.sh` pass.
- Production edge state therefore still differs from the current source/setup intent and requires the owner's normal deployment workflow. I did not modify the live server, push, or release. The edge CSP is a separate proxy response and does not establish the CSP behavior of the Electron `file://` renderer.

### Hidden E2E harness and CI preflight — 2026-11-27

- Found that several renderer E2E scripts forcibly showed/focused Electron windows, making CI-style checks disruptive on a developer desktop. E2E windows now stay hidden by default; showing them requires explicit `E2E_SHOW=1`. Updated layout/look/room-group/thread scenarios and verified the workflow's full 19-scenario preflight.
- The safety preflight treated a mocked web-mode `stopScreen()` test as real capture. Narrowed the exception to that exact scenario and kept actual capture APIs blocked; regression verifies a real `getDisplayMedia` call still fails preflight.
- Client test suite: 291 tests, 288 passed, 0 failed, 3 platform skips. E2E preflight: 19/19 runnable. Lint exits 0 with 18 warnings and 5 informational diagnostics; runtime UI E2Es were not run because automatic safety review rejected launching the disposable local server. No window was activated, no install/release/push/deployment occurred.

### Renderer crash recovery — 2026-11-27

- Follow-up runtime-path review found that a renderer crash after the splash/startup phase latched mainRendererLoadFailed but only used it inside the initial startup flow. Reopening the window from the tray or a second instance could therefore expose a blank crashed renderer.
- Added a single-flight fallback loader: the next window reveal loads the existing recovery page, duplicate requests do not reload it repeatedly, and a failed fallback load can retry. Watchdog startup failures use the same path.
- Regression coverage validates the single-flight guard, retry after failed recovery-page load, and reset after a successful load. Full client suite: 292 tests, 289 passed, 0 failed, 3 platform skips; lint exits 0 (18 warnings, 5 infos); git diff --check is clean. The audit remains open for runtime UI E2E and visual checks.

### Local 3.9.0 candidate rebuild — 2026-11-27

- Rebuilt the Windows x64 candidate after the renderer recovery change with `npm run dist` (`--publish never`). Package validation passed for all 141 required files and Electron fuses. Verified the installer SHA-512 and size against `latest.yml`; extracted `main.js` from ASAR matches the current source. Version remains 3.9.0.
- Authenticode status is `NotSigned`; this remains a local test build and was not installed or published. Runtime UI checks still need a non-disruptive visible session; the existing Sozvon window is minimized.

### Packaged candidate integrity gate — 2026-11-27

- Strengthened `scripts/check-package.js` so each Windows package build compares seven critical files extracted from `app.asar` byte-for-byte with the source, and validates the update manifest's version, installer name, size, and SHA-512 against the generated installer.
- The gate passes on the rebuilt 3.9.0 candidate alongside required-file and Electron-fuse checks. Lint exits 0. This catches stale package contents and stale `latest.yml` metadata in later 3.9 builds before they can be treated as candidates.

### Offline desktop runtime scenarios — 2026-11-27

- Ran three isolated hidden-window E2Es without starting a server or touching physical devices: web-mode screen-stop behavior, noise suppression (including live synthetic input), and all notification/call sounds. All passed. The runner removed its per-run profiles and temporary directory.
- These results cover offline behavior only. The API-backed 19-scenario E2E batch and visual inspection remain open; automatic safety review blocked the disposable-server launch, and the desktop app window remains minimized.

### Window-state E2E made headless — 2026-11-27

- The window geometry E2E previously opened and maximized a visible window and left its temporary state directory behind. It now uses the runner's isolated profile, keeps its BrowserWindow hidden, adapts its test bounds to the available work area, and removes its own state file/directory in `finally`.
- Added `e2e-window` to the Windows CI E2E batch and to the lint file set. The hidden runtime scenario passes all three checks (move/resize persistence, maximized-state persistence, and restore bounds); client suite remains 289/292 passing with 3 platform skips, lint and package validation pass, and actionlint passes.

### Desktop audit continuation — 2026-11-27

- Rechecked the 3.9.0 Windows x64 package after the latest rebuild: all 141 required payload files are present; critical files in `app.asar` match source; Electron fuses are hardened; `latest.yml` version/size/SHA-512 matches the installer. The installer remains `NotSigned`; it was not installed or published.
- Re-ran desktop checks: client suite 292 total / 289 pass / 0 fail / 3 Windows-inapplicable skips; lint exits 0 with 18 warnings and 5 informational diagnostics; npm audit reports 0 advisories. Go tests, vet, and trimmed build pass; govulncheck reports no known Go vulnerabilities.
- Reproduced both synchronous and asynchronous closed-pipe (`EPIPE`) writes against the guarded main-process logger; neither triggers an uncaught exception. The guards only absorb `EPIPE`; unrelated logger errors still surface. Full main-process popup reproduction in the packaged app remains unverified.
- Refreshed gosec v2.30.0: 59 findings remain (G703 28, G202 13, G304 10, G124 3, G505 2, G710 2, G704 1). Findings are still a manual-review list, not a clean scan; no blanket suppression was added.
- UI capture remains open: both Sozvon windows are minimized, and capturing them requires restoring/activating a window. No focus change was made. Hosted CI for unpublished local `main`, Windows signing, Linux-only filesystem regressions, macOS and SFU runtime, and production edge parity are also open. No push, release, or deployment.

### Admin token entropy failure handling — 2026-11-27

- Found that the admin token helper attempted to fall back to `auth.RandomID` when the system CSPRNG failed; that helper panics on the same failure. Admin login, CSRF rotation, and banned-account restoration now propagate entropy errors and fail before session/password state changes.
- Added regressions proving token generation errors closed on failed entropy and the success path encodes exactly the supplied cryptographic bytes. Full Go suite (`go test -count=1 ./...`), `go vet ./...`, and `go build -trimpath ./...` pass.
- Refreshed gosec v2.30.0: still 59 findings in the same categories; this change introduces no new finding. No broad suppression, release, push, or deployment.

### Повторная проверка desktop 3.9.0 — 2026-11-27

- Повторно прогнал доступные проверки на текущем worktree: клиентские тесты — 292 всего, 289 прошли, 0 ошибок, 3 ожидаемых платформенных пропуска; lint завершается успешно с 18 warning и 5 info. `go test -count=1 ./...`, `go vet ./...`, `go build -trimpath ./...` проходят; `npm audit --audit-level=low` сообщает 0 уязвимостей.
- Перепроверил Windows x64 установщик 3.9.0: 141 обязательный файл, контрольные файлы ASAR совпадают с исходниками, Electron fuses усилены, `latest.yml` совпадает по версии, размеру и SHA-512. Authenticode: `NotSigned`; это остаётся блокером готовности к публичному Windows-релизу.
- Повторно изучил сетевой origin packaged Electron. Код рендерера грузится из `file://` и отправляет API custom headers; сервер разрешает `file://`/`file://localhost`, но намеренно не даёт CORS `Origin: null`. Публичный сервер 3.8.7 в предыдущей проверке отвечал на OPTIONS для обоих значений 405. При этом запуск отдельного скрытого Electron-probe был заблокирован политикой запуска, поэтому точное значение Origin из установленного Electron ещё не подтверждено; CORS не расширял и `null` в allowlist не добавлял.
- Следующие открытые шаги аудита: получить безопасный runtime-лог origin/префлайта из упакованного приложения и выбрать узкое исправление, проверить подписанный Windows-пакет и hosted CI на актуальном SHA, исполнить POSIX-only регрессии на Linux, закрыть macOS/SFU runtime и production-edge parity. Аудит продолжается; push, релиз и deployment не делались.

- Актуальный повтор gosec v2.30.0 по Go-серверу на этом рабочем дереве: 57 кандидатов — G703 26, G202 13, G304 9, G124 3, G505 2, G710 2, G101 1 (известное ложное срабатывание на публичном URL `/token` Яндекс OAuth, несмотря на точечный inline-комментарий), G704 1. Число ниже прежних 59 из-за двух удалённых/изменившихся срабатываний; общий скан по-прежнему не чистый. G703/G304 остаются в ручном списке проверки путей; blanket suppression не добавлял.

### Dependency and demo-credential follow-up — 2026-11-27

- Re-ran `govulncheck@latest ./...` for the Go server; it reports no known vulnerabilities. `gitleaks` is not installed in this environment, so this is not a substitute for a full history-aware secret scan.
- Manual review of the credential-shaped match in `design/ui-kit.html` showed it was a hard-coded sample password in a mockup field, not a runtime credential. Removed the prefilled value; the password field remains available as an empty UI example.
- The packaged renderer does not include the design mockup. No production credentials were found in the reviewed match. A full repository/history secret scan remains open until a dedicated scanner is available; avoid printing embedded base64 design assets during broad pattern scans because they generate false positives.
- Retried the previously approved temporary 3.9.0 install with the target explicitly set under `%TEMP%`; the installer process returned no usable result and created no target directory. No installed files or user profile were changed. The 3.9.0 installed-runtime gate remains open; the unsigned candidate was not allowed past a visible security prompt or otherwise forced through.
- Read-only capture of the existing 3.9.0 `win-unpacked` window at 3440×1040 succeeded after restoring it. The main friends view rendered with its rail/sidebar and no visible crash/error. This is one screen at one wide resolution, not coverage of other pages, keyboard states, or the installer-installed candidate.
- Reviewed the Electron window boundaries in source: main, splash, OAuth, and PiP windows use sandboxing, context isolation, and disabled Node integration; main/PiP top-level navigation is restricted to trusted local entry documents, and external links are protocol-validated before opening. No bypass was identified in these paths. This remains source review, not penetration testing of the packaged runtime.
- Checked only error-marker counts in the current user's Sozvon logs to avoid exposing message contents: `update.log` contains no `EPIPE`, broken-pipe, or uncaught-exception lines; `main.log` does not exist. This is not proof that no Windows dialog appeared in another session or that the installed build is fixed.
- Continued the main-process SSRF review for link previews: hostname resolution rejects mixed/private DNS answers, the socket uses the validated lookup, redirects are rechecked, and response types/sizes/ranges are bounded. Focused regression suite `node --test test/link-preview.test.js` passes 12/12, including mapped IPv4, 6to4, NAT64/Teredo, redirect and media-range cases. This is code/test evidence, not an independent network penetration test.
- Since `gitleaks` is unavailable, ran a redacted high-confidence pattern scan over the current worktree and Git history on available refs for AWS access-key IDs, GitHub/Slack token forms, and PEM private-key headers. No matches were found (lock/vendor trees and the embedded-base64 design mockup excluded). This does not cover every provider-specific credential pattern and is not a replacement for a dedicated secret scanner.
- Re-ran gosec v2.30.0 only for path rules: 38 candidates (G703 28, G304 10). Manually traced all reported sinks: upload IDs are generated from CSPRNG or validated as 32 lowercase hex characters; media names are regex constrained; signing/FCM/JWT secret files are explicit config paths with regular-file, symlink, permission, size, and same-file checks; backup joins use fixed folder names and directory-entry basenames under checked private directories. No untrusted path traversal was found and no suppressions were added. Focused server, backup, and auth tests pass on Windows (6.7s). Linux symlink/permission behavior still needs the hosted Linux run; WSL is not installed here.
- Found a separate defense-in-depth limitation in `deploy/vps/setup.sh`: the API and local backup oneshot run as the same `sozvon` UID, and `/var/backups/sozvon` is owner-only for that UID. A compromised API process can therefore alter local restore points. The API is blocked from root's offsite rclone config by `ProtectHome=true`, and offsite sync runs separately as root, but local backup UID separation is not implemented. Treat this as an open hardening item; changing filesystem ownership without Linux integration verification risks breaking backups.

### Current desktop continuation — 2026-11-27

- Re-ran the desktop client suite after the latest changes: 292 tests, 289 passed, 0 failed, 3 platform skips. Full Go tests and `go vet ./...` pass.
- Captured the running Sozvon 3.9.0 window without sending input. Main Friends screen rendered at 3440×1040 with the friend rail and empty-state content; this is one live screen only, not a full UI walkthrough.
- User approved a separate temporary installation attempt. The installer did not create the requested temporary target and no running Sozvon process was changed; installed-runtime verification is still open. The packaged candidate is unsigned.
- Continued CORS/session boundary review: REST CORS explicitly excludes opaque `Origin: null`, allows only the app's fixed local origins, and WebSocket origin validation only permits null/file/local origins or exact same-host origin. Existing tests cover these cases. No new exploitable issue found in this pass.
- Remaining material gates include hosted Windows/Linux/macOS CI, signed installer and installed update/runtime path, Linux-only filesystem permission/symlink cases, package signing/notarization, full visual/UI flows, production edge parity, and resolving the API/backup shared-UID exposure without breaking SQLite WAL/media reads. Audit continues; no release, push, or deployment.

### Backup-directory isolation hardening — 2026-11-27

- Closed the shared-UID local-backup exposure in the VPS setup source: `/var/backups/sozvon` is prepared before the API unit, and `sozvon.service` now receives `InaccessiblePaths=$BACKUP_DIR`. The separate oneshot backup unit retains access, including SQLite WAL and media reads, without widening the data tree permissions.
- Added a read-only runtime check in `deploy/vps/check.sh` to fail if the active API unit does not hide the backup directory, plus a deployment contract regression. Git Bash syntax checks and `test-setup-contract.sh` pass.
- This is a source/configuration fix only. It has not been deployed to the live VPS and still needs `systemd-analyze verify`/runtime confirmation on Linux. Existing installations do not inherit it until their service unit is updated and restarted through the owner's deploy process.

### Renderer color injection and packaged-source verification — 2026-11-27

- Found that `/api/me` accepted arbitrary avatar/banner/name color strings. The desktop renderer applies the banner color as a CSS custom property; an authenticated account could set a `url(https://...)` value and cause remote resource loads when other users viewed the profile. `patchMe` now accepts only `#RRGGBB` values for colors, while empty optional banner/name colors clear the stored value. Added an API regression that rejects URL/CSS injection values without changing the profile and verifies color clearing.
- Full Go suite (`go test -count=1 ./...`), `go vet ./...`, `go build -trimpath ./...`, and client suite (289 pass, 3 platform skips) pass. Lint exits 0 with the existing 18 warnings and 5 informational diagnostics.
- Expanded package integrity checks to compare renderer entry points and key security modules (`app.js`, API, profile card, moderation, markdown, link preview, vault, update signature) against their source before accepting an artifact. Rebuilt Windows x64 3.9.0 candidate; required files (141), source parity checks, `latest.yml` hash/size/version, and Electron fuses pass. Authenticode is still `NotSigned`; no release was made.
- Remaining gates are unchanged: separate install/runtime verification, Windows signing, hosted Windows/Linux/macOS CI, POSIX-only filesystem tests and systemd validation, full UI walkthrough, production edge parity, and live deployment of the backup isolation change through the owner's release process.

### Audit continuation and Windows signing check — 2026-11-27

- Revalidated the current desktop worktree: client tests pass 294/297 (0 failures, 3 platform skips), `npm run lint` exits 0 with 18 warnings and 5 informational diagnostics, and `go test -count=1 ./...` passes.
- Checked the Windows Code Signing certificate stores for both the current user and local machine: no code-signing certificate with a private key is available. The 3.9.0 audit installer still reports Authenticode `NotSigned`.
- Confirmed the repository workflow submits Windows release-tag artifacts to SignPath and waits for manual approval; the workflow source references an organization variable and API-token secret, but the current repository settings and secret availability could not be inspected from this unauthenticated session. Branch/audit installers intentionally remain unsigned. No local trust or SmartScreen checks were bypassed.
- Windows publisher-warning remediation remains a release-signing gate. SignPath credentials/approval are not verified; even a valid new signature cannot guarantee immediate SmartScreen reputation. No release, push, or deployment was performed.
- Desktop audit remains open for signed installed-runtime/update verification, hosted Windows/Linux/macOS CI, POSIX-only filesystem and systemd checks, complete UI/runtime walkthrough, production-edge parity, and Linux runtime validation of backup isolation.
- Reviewed the remaining Biome warnings rather than applying bulk formatting. Removed unused `exec` and `clipboard` imports from the Electron main process and changed the runtime test-switch filter to `Object.hasOwn`, retaining own-property-only behavior for arbitrary environment objects. Focused main IPC/runtime-policy regressions pass (3/3); `git diff --check` passes. Lint warnings decreased from 18 to 15 (5 informational style diagnostics remain). Several callback parameters are required by Electron event typings; those diagnostics are false positives and were left intact.
- Follow-up lint review removed two more dead-code warnings: `exportAll()` now iterates identity-vault values directly, and the macOS verified-download helper no longer accepts an unused asset-name argument. Focused identity durability/device-key/macOS updater tests pass (15/15); the full client suite remains 294/297 (3 platform skips), lint warnings decreased to 13 (5 informational), and no failures were introduced.
- Cross-layer verification after these edits: `npm audit --audit-level=low` reports zero advisories; `go vet ./...` and `go build -trimpath ./...` both pass on the current worktree. These local checks do not replace the still-missing hosted OS/runtime gates.
- Continued static review of the custom macOS updater: production feed metadata is signature-verified, the archive SHA-512/size are checked again in the privileged path, extraction occurs in a private `mktemp` stage, bundle version and Developer ID signature are checked before replacement, and the installed app's Team ID is enforced when present. Apple documents that `ditto` preserves symlinks in app bundles ([Apple packaging guidance](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)); because this host is Windows, behavior against crafted ZIP path/symlink entries and the privileged swap still lacks native macOS runtime evidence. No exploit was confirmed from source review; retain as an open native-platform verification gate rather than infer a pass.
- Fixed a macOS updater UX/runtime bug in the protected-install path: it previously quit Sozvon immediately after starting AppleScript, so canceling the administrator-password prompt closed the app without starting the update. The elevated shell now starts the updater detached and returns authorization status; Sozvon quits only after success, while cancellation or launch failure leaves the app open and reports a retryable error. The ready update remains available after cancellation. Added focused regressions for cancel, successful authorization and spawn errors; full client suite passes 297/300 (3 platform skips), lint exits 0 with 13 warnings/5 infos, and `git diff --check` passes. Native macOS authorization/swap still needs hosted verification.
- Checked the detached AppleScript behavior against Apple's documented `do shell script` contract: nonzero exit signals an error, and background jobs can return immediately when stdout/stderr are redirected ([AppleScript command reference](https://developer.apple.com/library/archive/documentation/AppleScript/Conceptual/AppleScriptLangGuide/reference/ASLR_cmds.html), [Apple TN2065](https://leopard-adc.pepas.com/technotes/tn2002/tn2065.html)). `node --check` passed for the modified main, updater and renderer entry points. Native OS execution is still needed to validate behavior with the actual macOS authorization dialog.

### Renderer sink review and legacy self-banner route — 2026-11-27

- Reviewed message Markdown parsing and renderer sinks: message content is assembled with DOM nodes/text nodes (no `innerHTML`); Markdown links permit only `http(s)` and `mailto`, and renderer links use `target=_blank` with `rel=noopener noreferrer`. Main-window navigation remains pinned to trusted local entry files; external opens reject unsafe schemes, embedded credentials, and unhandled launch failures. CSP blocks objects/base/form submissions and restricts insecure connections to loopback.
- The existing focused markdown, external-open, and renderer-CSP suites pass 12/12. This is targeted evidence; full Electron runtime/XSS E2E remains a separate gate.
- Found and fixed a compatibility bug in `/api/me`: self-profile banner URLs incorrectly pointed to `/api/avatars/{id}.webp`, which does not serve older Node banner files. The response now uses `/api/banners/{id}`, the compatibility route for both legacy files and current WebP IDs. Added a regression that checks the generated profile URL and serves a legacy banner through it.
- Full Go suite passes (`go test -count=1 ./...`); `git diff --check` passes (only existing LF/CRLF normalization notices). No release, push, deployment, or installer launch occurred.
- Windows publisher signing remains an external release gate: the branch installer is intentionally unsigned, no Sozvon code-signing certificate is present locally, and SignPath settings cannot be inspected from this unauthenticated GitHub session. No trust bypass was introduced.

### Media symlink serving boundary — 2026-11-27

- Found that public avatar, legacy banner, wallpaper, and hub-icon routes validated filenames but used `os.Open`/`http.ServeFile`, which followed a symlink placed at that filename. A crafted local media symlink could make a public route disclose a file outside the media store.
- Replaced these opens with one regular-file helper. Linux production builds walk the configured data path with `openat(O_DIRECTORY|O_NOFOLLOW)`, then open the media leaf with `O_NOFOLLOW|O_NONBLOCK` and require a regular file. Non-Linux builds reject symlink/non-directory path components and verify the opened file identity against the path before and after open.
- Added regressions for symlinked avatar, legacy banner, wallpaper, and hub-icon files; they skip on Windows because local symlink creation is privilege-gated. The focused regressions and full Windows-hosted Go suite pass; `GOOS=linux GOARCH=amd64 go build -trimpath ./...` compiles the production implementation. Linux runtime execution is still required in hosted CI.
- No deploy or release occurred. The image-serving hardening is a source change; existing VPS behavior changes only after the regular owner-managed deployment.

### Electron EPIPE suppression recheck — 2026-11-27

- Rechecked the repeated Windows console error path against the screenshot stack. `main.js` installs stdout/stderr error guards, wraps console methods, and registers a narrowly filtered `uncaughtException` listener before requiring Electron; only `EPIPE` carrying Electron's internal `kWriteToConsole` stack is contained. Unrelated uncaught exceptions and non-EPIPE console failures still propagate.
- Focused main-process logger suite passes 9 checks; 3 POSIX filesystem-permission/symlink checks are skipped on this Windows host. This validates guard logic, not every Electron launcher/runtime configuration; installed-app repetition still needs an authenticated, signed install path.

### Private attachment symlink follow-up — 2026-11-27

- Extended the no-follow media opener to signed attachment downloads. The upload ID is already constrained to 32 lowercase hex characters and the URL has a short-lived HMAC, but the old `os.Open(filesDir/id)` still followed a locally planted symlink and could return a file outside the private upload store to anyone holding that valid URL.
- `/api/files/{id}` now requires a regular file opened under the same no-symlink directory boundary as images. Added a regression using a valid signed URL and symlinked upload ID; it must return 404 without target contents.
- Focused symlink/normal-serving tests pass; full Go suite and `go vet ./...` pass on Windows. Linux amd64 production build succeeds and `go mod tidy -diff` is clean. Linux runtime symlink tests remain for hosted CI, and the patch has not been deployed.

27.11.2026: актуальная Windows-сборка 3.9.0 пересобрана из текущего рабочего дерева. `check-package.js` подтвердил 141 обязательный файл, совпадение ключевых модулей с исходниками, манифест/хеш и Electron fuses. Установленный ранее тестовый пакет оказался устаревшим (не содержал 3 текущих модулей), поэтому не засчитывается как runtime-проверка актуальной версии. Новый установщик `NotSigned`; запуск из текущей рабочей папки не открыл окно приложения и не был подтверждён. Не обходил и не подтверждал системный барьер Windows. Локальный сертификат отсутствует; штатный путь — SignPath с ручным одобрением подписания в release pipeline. Релиз не выпускался.

27.11.2026: контрольный прогон после свежей Windows-сборки: client suite — 300 тестов, 297 pass, 3 платформенных skip, 0 fail; Go `go test -count=1 ./...` и `go vet ./...` pass. `go test -race` не запускается на хосте: CGO отключён, C toolchain отсутствует. Свежий gosec v2.30.0: 57 finding-кандидатов (G703 28, G202 13, G304 8, G124 3, G505 2, G704 1, G710 2), не объявляется чистым. Повторно прослежены все G202 SQL-фрагменты: идентификаторы/предикаты берутся из фиксированных констант и allowlist, пользовательские значения передаются bind-параметрами; SQL injection не подтверждена. G704 использует фиксированный OAuth endpoint и запрет redirect; G710 — фиксированный локальный путь; G124 cookies имеют HttpOnly/SameSite и Secure за loopback-only Caddy proxy; G505 — протокольный HMAC-SHA1 для TOTP/TURN. Scanner JSON хранится в `%TEMP%`; случайный артефакт `server-go/$reportPath` удалён после проверки его содержимого и точного пути. Статические кандидаты G703/G304 остаются предметом ручной проверки; Linux runtime symlink gates ещё открыты.
### Повторный контроль безопасности и сборки — 2026-11-28

- Текущий контроль: client 297/300 pass, 3 platform skips; Go tests и vet pass; npm audit — 0; lint exit 0 с 13 warnings/5 infos; package contract 141 required files и ASAR/source equality, latest.yml size/hash/version, Electron fuses — pass.
- Gitleaks по истории: четыре reviewed matches; Firebase current_key является project/app identifier, три исторических значения — E2E test password fixtures (current source uses randomBytes). Secret strings не публиковались; Git history не переписывалась.
- В source нет отключения SmartScreen или снятия Mark-of-the-Web. Windows PowerShell Bypass найден только в NSIS launcher для собственного helper-файла, который корректно запрашивает graceful close и не повышает привилегии/не force-kill; это не влияет на installer trust.
- Release остаётся не готов: Authenticode unsigned, runtime install/update не подтверждены, Linux/macOS hosted verification и production parity остаются открытыми.
### Child-process boundary review — 2026-11-28

- Reviewed production child-process calls in Electron main, legacy-install repair, Telegram deep-link launch, and macOS updater. OS commands use `execFile`/`spawn` argument arrays; PowerShell scripts are static, and the old install directory is passed as an environment value rather than interpolated into script text. Elevated uninstall is limited to the `machine` source returned from HKLM and is invoked only after the user confirms; HKCU-managed old folders are removed without elevation and are constrained to an existing Program Files subdirectory with symlink rejection.
- Game detection runs a fixed `tasklist` command and maps exact executable basenames to a fixed catalog. No shell-string injection or untrusted command construction was confirmed in this pass. This review does not replace native Windows UAC, macOS updater, or packaged-app runtime checks.
- Re-ran `govulncheck@latest ./...` on the current Go tree: no known vulnerabilities. This Windows host has neither WSL nor a container runtime, so Linux-only symlink/permission runtime cases remain a hosted-CI gate.
- Rechecked production with unauthenticated GETs only: `/api/health` and `/api/version` return 200 and still report 3.8.7/`phoneAuth=true`. Both responses still contain duplicate `X-Frame-Options` (`SAMEORIGIN` plus `DENY`), `X-Content-Type-Options`, and `Referrer-Policy`. The current setup/check source removes upstream duplicates and rejects duplicate response headers, but production has not received that configuration. No VPS changes were made.
- Removed two unused identity-worker event callback parameters; focused identity/device-key tests pass 4/4 and the full client suite passes 297/300 with 3 platform skips. Rebuilt the Windows x64 3.9.0 package after this source change: all 141 required files, critical ASAR/source parity, `latest.yml`, and Electron fuses pass. Authenticode remains `NotSigned`; the candidate was not installed and no Windows protection was bypassed.

### Hidden-window visual-check reliability — 2026-11-28

- Added explicit DOM readiness checks to the visual E2E flow for the channel menu, emoji popover, status menu, profile card, settings, room settings, and hub settings, including confirmation that Escape closes temporary panels.
- Re-ran `e2e-look` at 1280×800 and 940×640: all checks passed, including 12 themes, settings theme picker, panel resizing/persistence, and viewport-overflow diagnostics. Focused E2E safety policy suite passes 7/7; `git diff --check` for touched audit files passes.
- Captures from hidden Electron windows still show stale/partially animated frames for some popovers despite DOM readiness and a second compositor capture. Treat their screenshots as unreliable visual evidence; behavioral/overflow checks pass. A visible-device visual walkthrough remains open and will not be forced during the user's desktop session.
- Windows warning request: verified this is the unsigned 3.9.0 branch installer (`NotSigned`). No trusted Authenticode signing cert/private key or SignPath credentials are available locally. The only proper publisher-warning remediation is the repository's hand-approved SignPath release signing path; no SmartScreen/Mark-of-the-Web bypass was introduced.

### Full local regression checkpoint — 2026-11-28

- Re-ran the complete desktop client tests on the current worktree: 301 total, 298 passed, 0 failed, 3 platform skips. Full Go suite and `go vet ./...` passed; `npm audit --audit-level=low` found 0 advisories.
- `npm run lint` first caught a formatting error in the new E2E safety test. Formatted that test and reran lint successfully (exit 0; 10 warnings and 5 informational style diagnostics remain).
- `git diff --check` passes for the active audit documentation and visual E2E scenario. No Electron test app or local E2E server remains running.
- These checks do not close external/runtime gates: trusted installer signing and installed update path, hosted Linux/macOS jobs, Linux filesystem/systemd runtime checks, production edge config parity, and visible visual walkthrough. No release, push, or deployment was performed.

### Production edge parity recheck — 2026-11-28

- Read-only GET `/api/health` and `/api/version` both returned 200 and still advertise 3.8.7 (`phoneAuth: true`). OPTIONS `/api/me` from `https://localhost` still returns 204 but does not allow `X-Device-Key`; health repeats `Referrer-Policy` and `X-Content-Type-Options` twice and returns conflicting `X-Frame-Options: SAMEORIGIN` and `DENY`. This is a live production mismatch; the local server/Caddy source contains the intended values, but no deployment was authorized or performed.
- Re-ran Git Bash syntax checks and both VPS deployment-contract tests: pass. `actionlint` is not installed in the current environment, so hosted workflow execution remains the authoritative CI check for unpublished local `main`.
- No credentials, account data, or writes were used in the production probe.

- Follow-up EPIPE regression check: `node --test test/main-log.test.js test/server-socket.test.js` passed 12 tests with 3 expected Windows skips. The guard records an Electron console EPIPE once and still propagates unrelated uncaught errors. Packaged runtime behavior remains unverified without a signed isolated installation.

### Current desktop visibility check — 2026-11-28

- Process inventory found no running Sozvon or Electron window, so this pass did not activate the desktop or modify user focus. The installed-runtime and in-window visual checks remain unverified; source/E2E checks are not substitutes for those gates.

### Device-history recovery and installer warning follow-up — 2026-11-28

- Re-ran the complete client suite: 301 tests, 298 passed, 0 failed, 3 platform skips. The existing primary Electron E2E covers account-key restore on a clean second device and confirms an encrypted DM history message remains readable; room history has account-wrapped message keys with legacy backfill. Source review confirms ratchet state is device-local while historical DM decryption uses the account-wrapped conversation-key copy. No history-loss defect was reproduced in this pass.
- Checked the requested Windows installer-warning fix. The repository already has a SignPath release workflow that waits for manual approval, validates Authenticode, then updates the installer hash/size. Local branch/audit artifacts are intentionally unsigned. There is no installer binary or signing certificate/private key in the current worktree, and `gh` is unauthenticated, so signing credentials/settings cannot be verified here. No Windows trust or SmartScreen bypass is appropriate; warning-free publisher trust remains dependent on a valid trusted signature and may also require reputation.
- No installer was launched, and no release, push, or deployment occurred. Installed-runtime verification and external signing remain open gates.

### Moderation permission and report-notification audit — 2026-11-28

- Traced client capability visibility against the server permission constants: regular moderators see only granted sections; approvals/role management remain super-admin-only. Server middleware reloads the active role on each moderation request, and report/appeal handlers enforce the reports permission independently of UI visibility.
- Report flow is durable: report creation and moderator notices commit together; resolution and reporter feedback commit together; real-time/push delivery occurs after commit. Notification endpoints are authenticated and scoped to the requesting user's own records. Dynamic report text is escaped before insertion into moderation table markup.
- Client moderation capability and notification-navigation tests pass 6/6. Focused Go admin/moderation/report/appeal/role/approval tests pass across packages. No authorization or notification bug was reproduced in this pass; super-admin TOTP and full live moderation UI remain separately gated.
- Also rechecked the device-session flow: backend requires a verified current session and 24 hours since its creation before revoking other sessions; renderer mirrors that wait and refuses when session age is unknown. Focused revoke-age and device-label Go tests pass. This is source/test confirmation, not an authenticated account runtime check.

### Local credential storage fail-closed fix — 2026-11-28

- Found a fallback bug in `store.getSecret`/`setSecret`: when the desktop preload vault was missing, the shared renderer store treated a desktop renderer like the web client and could read/write a legacy session token as plaintext. This was reachable only on a broken/missing desktop preload, but contradicted the stated desktop fail-closed policy.
- Desktop secret reads/writes now require the vault and error without replacing the existing entry; web builds keep their browser storage behavior. Added regressions for both missing-vault desktop behavior and the web path.
- Focused storage tests pass 6/6. Full client suite passes 300/303 (3 platform skips, 0 failures); lint exits 0 with 10 warnings and 5 informational style diagnostics. This fix has not been packaged or installed.

### Backup path race and current regression — 2026-11-28

- Hardened backup media reads against path replacement: Linux opens relative to a pinned directory descriptor with `O_NOFOLLOW|O_NONBLOCK`, then requires a regular file via `fstat`; other platforms compare file identity before and after open. Added Linux symlink/FIFO checks plus a portable regular-file/basename regression. Linux test binary compiles, but runtime execution still needs hosted Linux because this Windows host has no WSL distribution.
- Current Go tests, vet, and trimmed build pass; client suite is 300/303 pass with three platform skips, lint passes with 10 warnings and 5 informational style findings, and npm audit reports no advisories. The full gosec scan remains non-clean at 55 reviewed/unreviewed candidates; path callsites are still under manual review.
- Windows installer warnings cannot be responsibly bypassed. Local 3.9.0 has no trusted Authenticode certificate or SignPath credentials; the established release workflow can sign only after the project credentials and manual approval are available. No release, push, or deployment was made.
- A fresh anonymous production GET still reports latest 3.8.7 and health 200. Edge headers remain duplicated (`Referrer-Policy`, `X-Content-Type-Options`) and contradictory (`X-Frame-Options: SAMEORIGIN, DENY`); the local installer configuration and health check enforce a single `DENY` value. Production was not changed, so this remains an outstanding release/deployment gate.

### Secret scan — 2026-11-28

- Gitleaks scanned 2,097 Git commits and reported four historical candidates. Three were old E2E test passwords; the current journey test generates a fresh random password and creates isolated test accounts. The fourth was a Firebase Android client API key in an old `google-services.json`, absent from current `HEAD` and `origin/main`. Firebase documents that client API keys identify the app/project and are public configuration, not authorization; API restrictions and quotas still need to be maintained (https://firebase.google.com/docs/projects/api-keys).
- The current working-tree scan reported 14 matches, all confined to gitignored temporary E2E Chromium profiles and test-only signing-key fixtures under `server-go/_tools`; no unignored source file was reported. Those directories were not removed because the automatic safety review rejected the requested recursive cleanup; they remain ignored by Git and are outside the Electron package allowlist.
- Added executable cases to `deploy/vps/test-setup-contract.sh` using the exact `header_value` parser from `check.sh`: a single case-insensitive expected header passes, while duplicate identical headers, conflicting duplicates, and a missing header all fail. Git Bash syntax checks and the contract test pass. This improves detection before deployment; live production remains unchanged.
- Extended the read-only VPS health check to validate those same three headers on public `GET /api/health`, in addition to CORS preflight. A fresh production health response currently has two values for each (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`), and the new check classifies all three as failures. Shell syntax and contract regressions pass; no production writes were made.
### Fresh Windows package and safeStorage regression checkpoint — 2026-11-28

- Re-ran the full client suite after reducing redundant Electron safeStorage availability probes and removing repetitive expected-error logging when the OS key store is unavailable: 304 tests, 301 pass, 0 fail, 3 platform skips. `npm run lint` exits 0 (10 warnings, 5 infos).
- Rebuilt Windows x64 version 3.9.0. Package verification confirms all 141 required files, critical ASAR/source parity, matching `latest.yml` version/size/SHA-512, and Electron fuses. The output installer is explicitly `NotSigned` according to Windows Authenticode inspection; it was not launched or installed.
- Windows warning remediation remains blocked on a trusted publisher signature. The existing release workflow uses hand-approved SignPath signing; this environment has no SignPath credentials or trusted Sozvon code-signing certificate. No SmartScreen or Mark-of-the-Web bypass was introduced. No release, push, or deployment occurred.
### EPIPE, safeStorage, and Windows package verification — 2026-11-28

- Focused Electron logger, safeStorage, identity-vault durability, and WebSocket recovery checks: 23 total, 20 passed, 0 failed, 3 platform skips. Full client suite: 304 total, 301 passed, 0 failed, 3 platform skips.
- Rebuilt and verified 3.9.0 Windows x64 output; Authenticode still reports `NotSigned`. Package structure and signed-update manifest checks pass, but actual install/update runtime is still unverified because only a trusted signed installer is suitable for that gate.
- Local GitHub CLI is unauthenticated and no SignPath credentials are present in the environment. The signing workflow itself is configured, but remote signing cannot be initiated from this checkout. No Windows warning bypass, release, push, or deployment was performed.
### Server and workflow validation — 2026-11-28

- Current Go code: `go test -count=1 ./...` and `go vet ./...` pass on Windows. Fresh `govulncheck ./...` reports no known vulnerabilities. Current Electron dependency audit reports 0 vulnerabilities.
- `actionlint` now runs successfully against both changed GitHub Actions workflows (`build.yml`, `key-transparency-witness.yml`) with no findings.
- These source-level results do not substitute for hosted Linux/macOS execution, signed installer runtime, deployment parity checks, or a visible end-user UI walkthrough; those gates remain open.
### Current path-scanner review — 2026-11-28

- Fresh gosec v2.30.0 scan for G703/G304 reports 34 static candidates (27/7), down from the previously logged 38. Reviewed current file-open sources: signing/auth keys are configured paths and opened only after regular-file, symlink, permissions, and file-identity checks; upload/media filenames are generated or constrained; backup I/O stays inside validated owner-private directories.
- No untrusted traversal was confirmed in the reviewed sources and no findings were suppressed. The scanner is still non-clean, so this is not recorded as a clean security scan. Linux symlink/race runtime coverage remains an external hosted-CI gate.

### Уведомления: переход к сообщению — 2026-11-28

- Исправлен крайний сценарий поиска сообщения из уведомления: если локальная история отсутствовала или была пустой, клиент раньше мог не обновить её перед поиском и показать сообщение как удалённое. Теперь DM и комната сначала обновляют пустой кеш; догрузка старых страниц прекращается, если сервер сообщает успех, но список не продвигается, чтобы не зависнуть при повторяющейся странице.
- Существующая тематическая подсветка остаётся основанной на `--accent` и длится 2 секунды. Новые тесты проверяют пустой кеш, нормальную догрузку, отсутствие прогресса и некорректные ID. Полный client suite: 308 тестов, 305 прошли, 0 ошибок, 3 платформенных пропуска. Это не закрывает установленный runtime gate.
- Повторная сборка 3.9.0 подтвердила 142 обязательных файла (включая новый модуль), совпадение критичных файлов ASAR с исходниками, размер/хеш `latest.yml` и Electron fuses. Установщик остаётся неподписанным и не запускался.

### Renderer lint triage и восстановление аккаунта — 2026-11-29

- Отдельный Biome проход по связанным renderer-файлам нашёл 20 lint errors, 36 warnings и 4 infos. Проверил замечания: `noAssignInExpressions` и `useIterableCallbackReturn` относятся к намеренным ранним возвратам/остановке потока; несколько «неиспользуемых» функций реально вызываются соседними scripts через общую глобальную область. Исправил только подтверждённо мёртвые `identityLooksValid`, `recoveryUser` и неиспользуемую деструктуризацию версии обновления.
- Найдено удержание пароля в памяти после успешного восстановления удалённого аккаунта и после истечения 30-дневного срока. Пароль теперь очищается в обоих случаях; при временной ошибке восстановления сохраняется для повтора. Полный тестовый прогон не запускал в этой тихой проверке; следует выполнить при следующем обычном цикле проверки.
- Последующая лёгкая проверка: `node --check` для `app.js`/`e2ee.js` прошёл; профильные тесты восстановления идентичности, аккаунтной копии ключа и перехода из уведомления к сообщению — 20/20 pass.
### Wide-window UI inspection and build provenance — 2026-11-28

- Observed the already-running temporary Sozvon 3.9.0 package at 3422×1044. The settings modal, theme picker, notifications, account/devices, privacy/encryption, and administration table showed no visible overlap or clipping in the inspected states. Settings were not changed; the modal was dismissed and the original Friends view restored.
- This visual walkthrough is **not** a current-source runtime pass: SHA-256 and timestamps show the temporary app's executable and `app.asar` differ from the fresh `client/dist/win-unpacked` package (temp copy 2026-11-27 22:46 UTC; fresh build 2026-11-28 00:05 UTC). No new unsigned binary was launched. A fresh visible runtime check still requires a signed/current install path.

### E2E shutdown after legacy-client compatibility run — 2026-11-29

- The current-client ↔ archived 3.8.7 compatibility scenario reached and passed its seven behavioral checkpoints (message compatibility, calls in both directions, camera during call, and voice-room audio). The Electron child then remained alive until the 180-second runner timeout, so the runner result was `FAIL(SIGTERM)` and this is not counted as a fully passing E2E run.
- Added a 1.5-second unreferenced process-exit fallback after the normal Electron `app.exit()` path in the E2E harness. `node --check scripts/e2e-lib.js` passes. A focused Electron shutdown reproduction was blocked by the execution policy when launching the local Electron binary, so the fallback still needs an allowed runtime verification. No product runtime behavior was changed.
- Stopped the isolated localhost E2E server after the run; process inventory confirmed no remaining Electron/Sozvon processes. The compatibility E2E must be rerun before it can be recorded as green.
- Follow-up: extracted the bounded shutdown into `client/scripts/e2e-exit.js` and added a Node regression for the fallback timer. E2E exit, preflight, and WebSocket-recovery suites pass 11/11; syntax and `git diff --check` pass. The unit regression verifies both the normal `app.exit` request and bounded fallback, but does not prove that Electron's native child process exits. The active desktop was not touched; Sozvon was not running when checked.

### Current full regression and package checkpoint — 2026-11-29

- Client suite: 310 tests total, 307 passed, 0 failed, 3 platform skips. `npm audit --audit-level=low`: 0 advisories. Biome lint exits successfully; 10 warnings and 5 informational style diagnostics remain, with no lint errors.
- Go suite: `go test -count=1 ./...`, `go vet ./...`, and `go build -trimpath ./...` all exit 0.
- Windows 3.9.0 package contract: 142 required files present; critical ASAR/source parity, `latest.yml` version/size/SHA-512, and Electron fuses pass. This verifies package integrity, not trusted publisher signature or an installed runtime.
- Open gates are unchanged: Electron compatibility runtime re-run, trusted Authenticode signing/installed update path, hosted OS CI, Linux/macOS native checks, and production edge parity. No release, push, or deployment.

### Fresh production CORS/security-header probe — 2026-11-29

- Read-only `GET /api/health` and `GET /api/version` both return 200; public metadata still advertises 3.8.7 and `phoneAuth: true`.
- `OPTIONS /api/me` from `https://localhost` returns 204, but `Access-Control-Allow-Headers` omits `X-Device-Key`; explicit synthetic preflights for `file://` and `file://localhost` return 405. These OPTIONS probes do **not** reproduce Electron's actual request path. The most recent recorded runtime observation (3.8.7, 2026-11-27) showed the `loadFile` renderer sending its API request without an `Origin` header and without a preflight; the unauthenticated request reached the API and received the expected 401. Therefore the `https://localhost` omission and synthetic `file://` OPTIONS response are not evidence that the desktop renderer's current direct `fetch()` is blocked, and they are removed as a desktop release blocker. The exact network path was not re-captured from the current 3.9.0 runtime, so current-runtime confirmation remains open. No CORS broadening or `webSecurity` change was made.
- Live health/version and preflight responses still contain duplicate `X-Content-Type-Options` and `Referrer-Policy`, and conflicting `X-Frame-Options: SAMEORIGIN` plus `DENY`. The checked-in Caddy template explicitly removes upstream values before setting canonical values; production has not picked it up. No server writes were made.
- Electron's official security guidance recommends avoiding `file://` in favor of a custom protocol and says not to disable `webSecurity` ([Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security/)). This supports a future origin/transport redesign, not a justification to allow the broad opaque `null` origin. Any custom-origin migration must preserve existing account storage and server allowlisting; no origin/storage migration was attempted in this audit pass.
- Re-ran the local VPS contract checks alongside the live probe: Git Bash syntax checks, `test-setup-contract.sh`, and `test-backup-offsite.sh` all pass. These validate deployment scripts only; production remains unchanged.
- E2E shutdown follow-up: changed the test harness to request Electron's graceful `app.quit()` first, preserve the requested exit code, and keep a bounded forced-exit timer referenced so lingering Chromium/media handles cannot strand the runner. Focused exit/result-file regressions pass 4/4; syntax and whitespace checks pass. The native Electron compatibility scenario still needs a rerun; this unit evidence does not prove packaged-runtime shutdown.
- Hosted build check: the public GitHub “Сборка” workflow currently shows its latest run as successful 3.8.7 on `main` (2026-11-16); it does not validate this local 3.9 tree. `gh auth status` confirms this checkout is not authenticated, and the worktree is 104 commits ahead of `origin/main` with 243 changed/untracked paths. No push or workflow dispatch was attempted; hosted CI for the current candidate remains an external gate.
- Fresh Go security pass: `govulncheck@latest ./...` reports no known vulnerabilities. Pinned gosec v2.30.0 reports the same 34 path-rule candidates as the previous checkpoint (G703=27, G304=7); manual review traced them to owner/config-controlled key paths with non-symlink/regular-file and same-file checks, generated upload/media IDs, and directory-entry basenames inside validated backup roots. No untrusted traversal was confirmed and no findings were suppressed. Linux server, backup, and store test binaries cross-compile successfully from Windows; their Linux race/symlink runtime cases remain unverified without a Linux runtime.
- Re-traced the live duplicate security headers: Go middleware already sets one canonical `DENY`/`nosniff`/`no-referrer` set, and the current Caddy setup template removes upstream values before writing its canonical set. The public duplicate/conflict therefore reflects deployed edge configuration drift; no application-side header change can correct the live proxy without a server deployment, which was not performed.
- Update trust-chain probe: the current embedded Ed25519 public key successfully verified the live Windows `latest.yml` and macOS `latest-mac.yml` feeds; both advertise 3.8.7. Focused update/signature/download-verifier/startup/macOS/signed-installer/runtime-policy tests pass 55/55. This verifies the feed signature and local validation logic, not the large production installer bytes, a 3.9 production rollout, or an installed native update.

### macOS update-version binding — 2026-11-29

- Found that macOS update preparation verified the signed manifest and archive hash but did not explicitly require the manifest's top-level release version to equal the candidate version selected by Electron. The candidate flow already constrained this, but a feed rollover between checks could produce an avoidable mismatch and the local binding was weaker than Windows.
- `client/mac-update.js` now parses the signed manifest metadata and rejects a version mismatch before downloading/unpacking the architecture-specific archive. Added a regression for mismatched vs matching manifest versions. `node --test test/mac-update.test.js`: 15 passed, 0 failed. The actual macOS install/rollback still requires a macOS runtime and signed artifact.

29.11.2026: После укрепления привязки версии macOS-фида повторил весь клиентский suite: 311 тестов, 308 passed, 0 failed, 3 platform skips. Это покрывает клиентские unit/regression сценарии; оно не заменяет подписанный install/update runtime и macOS/Linux hosted CI.

### Current client validation — 2026-11-29

- After the macOS signed-feed version binding change, the full client suite passes: 311 tests, 308 passed, 0 failed, 3 platform skips. `npm run lint` exits 0 with 10 warnings and 5 informational diagnostics; no fixes were auto-applied. `git diff --check` reports no whitespace errors in the touched source, test, and audit files.
### History pagination no-progress guard — 2026-11-29

- Older-history loading now filters pages to messages with IDs below the current cursor. If the server repeats the cursor page or returns no older rows, the client marks the conversation exhausted and preserves the already loaded messages instead of issuing the same request on every scroll.
- Focused history tests pass 10/10; full client suite: 312 tests, 309 passed, 0 failed, 3 platform skips.
### Backup isolation cross-check — 2026-11-29

- Re-ran Git Bash syntax checks plus `test-setup-contract.sh` and `test-backup-offsite.sh`: all pass. The backup command package passes `go test -count=1 ./cmd/backup` and `go vet ./cmd/backup`. WSL/Linux is still unavailable on this host, so systemd runtime semantics and Linux no-follow/race tests remain open; no production deployment was touched.
### Full Go and dependency recheck — 2026-11-29

- Fresh `go test -count=1 ./...`, `go vet ./...`, and `go build -trimpath ./...` pass for the complete server tree. `npm audit --audit-level=low` reports zero advisories and `govulncheck@latest ./...` reports no known vulnerabilities.
- Fresh gosec v2.30.0 G703/G304 pass reports the same 34 candidates (27/7) as the prior pass. Manual review found no untrusted traversal in the configured key files, generated/constrained media names, or backup paths; findings remain visible and unsuppressed. Linux-specific race/symlink runtime checks remain open because WSL/Linux is unavailable.
### Archived 3.8.7 compatibility E2E — 2026-11-29

- Ran `e2e-compat` against the archived v3.8.7 renderer/preload and a fresh disposable Go API bound only to loopback. The full scenario passed: login in both versions, cross-version message handling, calls in both directions, camera toggle without audio loss, hangup propagation, and voice-room audio. Electron exited normally and the runner reported `OK` in 15 seconds; the earlier 180-second shutdown timeout did not recur. The run emitted Electron 45 safeStorage deprecation notices, but no test failure or page error.
- The isolated 3.8.7 source fixture remains under `%TEMP%` because automatic safety review rejected recursive cleanup; no workspace files or production data were involved.

## 2026-12-04 — повторный локальный gate 3.9.0

На desktop `main` повторно проверены 315 client tests (312 pass, 3 platform skips, 0 fail), `npm audit --omit=dev` (0), полный Go test/vet/build и `git diff --check` (pass). Lint завершился с кодом 0: 10 warnings и 5 style infos. Package check сначала обнаружил устаревший preload в локальном app.asar; Windows x64 пакет 3.9.0 пересобран, после чего package contract подтвердил 142 файла, source parity, update manifest и Electron fuses. EXE неподписан (130369283 bytes, SHA-256 `AB32CA0D41F580CBA5D08066A85ECB87A57FC2B50115F3EBB59343AEE994EFDA`), поэтому его не запускал и не устанавливал. Это закрывает локальный packaging mismatch, но не закрывает runtime/hosted CI/platform signing/macOS/Linux/production gates. Ничего не публиковал и не выкатывал.

Security dependency follow-up — 2026-12-04: full `npm audit` exposed build-tool advisories hidden from `--omit=dev`. Updated project overrides for minimatch and tar, refreshed lockfile, then confirmed full `npm audit` reports zero vulnerabilities and the 315-test client suite passes (312 pass, 3 platform skips). Rebuilt 3.9.0 with Electron Builder 26.18.1 and revalidated package contract. This is a local unsigned artifact; no install, launch, release, or deployment.

## Desktop audit checkpoint — 2026-12-04

Completed a fresh client/backend regression and a broad isolated desktop E2E matrix. The client suite passed 312/315 (3 platform-specific skips); lint exited 0 with 10 warnings and 5 style infos; npm audit found 0 advisories. Go test, vet, build, and fresh govulncheck passed. The 3.9.0 Windows package contract confirms 142 required files, source parity, signed-update manifest consistency, and Electron fuses.

Desktop E2E scenarios passed for messaging, friends, hubs, threads, presence, calls, sessions, 2FA, OAuth, E2EE, account phone linking, multi-device history recovery, moderation complaint notifications, UI layout/themes, and v3.8.7 compatibility. The test runner previously hid a failed Electron scenario behind exit status 0; its shutdown helper now preserves failure status. A real Electron exit probe returned code 7 as expected. The phone-link scenario no longer destroys its window before the common quit path and now exits normally.

Test setup corrections were limited to disposable loopback servers: a throwaway signing key matched the test clients, and test-only rate limits were raised for the 51-message backfill. No production settings or product rate limits changed. Both temporary servers and their listeners were stopped.

Open audit gates: the Windows installer is unsigned; do not bypass SmartScreen. Hosted CI credentials, native macOS/Linux runtime checks, and the real desktop screen-capture E2E were unavailable/refused by the runner preflight. The production API still advertises 3.8.7 and returns duplicate/conflicting security headers; fixing that requires an authorized deployment of the existing edge normalization. No release, push, installation, or production change was made.

### Go path-finding review — 2026-12-04

- Re-ran gosec v2.30.0 rules G703/G304: 34 static candidates remain (27 G703, 7 G304). Manually reviewed the flagged call sites in backup handling, push/update-key loading, media, upload storage, and auth secret loading. I did not confirm an attacker-controlled traversal: server-side backup/media names are constrained, Linux file reads use directory/file descriptors with `O_NOFOLLOW` and regular-file checks, portable readers compare opened file identity, and privileged key paths are configuration-owned and checked before reading. No suppressions were added.
- The scanner remains non-clean; Linux descriptor-based behavior has compile/test coverage but cannot be runtime-verified on this Windows host. Treat G703/G304 manual review and hosted Linux runtime as an open audit item, not as a clean scanner result.
### Remote main/key-transparency sync — 2026-12-04

- Refreshed origin/main: GitHub had seven scheduled witness commits since the local base, all touching only transparency/key-history.json. Merged the verified history into local main without conflicts; local main now cleanly contains remote main and is 106 commits ahead. No push was made.
- Validated the merged snapshot with client/scripts/validate-key-witness.js: 14 users / 14 entries, valid signatures and chains. Unit regressions for valid/invalid/broken witness chains pass 5/5. GitHub reports no push workflow runs for the latest witness commit; the witness workflow itself runs on schedule/dispatch, while ordinary build CI remains unverified for the unpublished local desktop changes.
### Packaged Windows runtime attempt — 2026-12-04

- Tried to launch the unpacked Windows 3.9.0 package with a disposable profile. No Sozvon process/window appeared; the shell launcher remained live without returning status/output and was stopped after confirming no package process or targetable dialog remained. No EPIPE modal was observed. This does not distinguish an app startup defect from this execution environment, so packaged runtime is still unverified.
- The disposable folder at %TEMP%\Sozvon-3.9.0-audit contains only an empty Microsoft\Windows\Caches directory tree; no app profile or account data was created. Cleanup was rejected by the automatic filesystem review, so this cache directory remains.
### Fresh production CORS/version check — 2026-12-04

- GET /api/version returned latest 3.8.7. OPTIONS /api/me returned 204 for https://localhost, but Access-Control-Allow-Headers omitted X-Device-Key. The current local server CORS middleware and regression test include this header; the production edge is stale and blocks browser-origin device-key requests. Health headers also remain duplicated/conflicting as recorded above. No production change was made.
- Re-attempted the exact previously approved Windows 3.9.0 installer (SHA-256 BB389F246B061BCB29A7C0EF9136583BC6CC1AC5056F8C991AB6260641A96BA3; Authenticode NotSigned) in a new temporary target. The launcher did not return; no installer/app process or target install files were present, while the SmartScreen broker was active. I did not interact with or bypass any security prompt. Installation/runtime remains unverified.
- A fresh certificate-store probe found no code-signing certificate with a private key in CurrentUser/My or LocalMachine/My. The installer remains NotSigned; proper publisher trust still requires the approved external signing path.

### Compose HTTPS security-header parity — 2026-12-04

- Root cause candidate confirmed in source: the VPS installer writes a Caddyfile that deletes upstream HSTS, X-Frame-Options, X-Content-Type-Options, and Referrer-Policy values before setting one value; the Docker HTTPS profile previously used `caddy reverse-proxy`, which passes upstream response headers through without the project's normalization. This can explain the observed duplicate/conflicting security headers if production uses the Compose profile; actual production deployment path remains unconfirmed and was not changed.
- Added `deploy/Caddyfile` with the same header policy and switched the Compose HTTPS profile to `caddy run` with that file mounted read-only and `DOMAIN` required. Updated self-hosting docs and added deployment contract assertions.
- `test-setup-contract.sh` passes under Git Bash; `docker-compose.yml` parses with js-yaml and the HTTPS service contract check passes; `git diff --check` passes. Caddy and Docker are not installed and WSL has no Linux distribution here, so Caddy runtime/config validation remains open. No deploy/push/release.

### Windows UI smoke follow-up — 2026-12-04

- CUA inspection opened the previously registered temporary 3.9.0 audit copy, but its `resources/app.asar` SHA-256 (`DE73EEE85D8B7AE9F2941360AEBDDADE633D6EF0CC6733F0BAC34F8C2E57F611`) differs from the current `client/dist/win-unpacked` artifact (`F00D43E88B9BFFEA0BCB16E8E7E9E64CE3DBB9A147C1459C4F84410C3D9F0BCA`). Its visible friends/settings/account shell is therefore not counted as current-build validation. That temporary app was closed afterward.
- Attempted to start the fresh unpacked artifact with `--profile=desktop-audit-2026` so it would use isolated user data. The Windows launcher remained blocked without creating a Sozvon process/window; I did not bypass or interact with a Windows security prompt. Current packaged runtime remains unverified, and the user's main profile was not used for this launch attempt.

### Production edge recheck — 2026-12-04

- Fresh read-only probes to the configured public host: `/api/health` is 200; `X-Frame-Options` still returns both `SAMEORIGIN` and `DENY`, while `X-Content-Type-Options` and `Referrer-Policy` each appear twice. `/api/version` still advertises 3.8.7. A preflight for `https://localhost` allows `Authorization, Content-Type, X-Client-Version` but omits `X-Device-Key`.
- The Docker Caddy fix is local only; it is not evidence that production runs that Compose profile, and it has not been deployed. Determine the actual production proxy chain and update the public server through the release owner before calling these gates closed. The CORS response needs separate review against the packaged Electron request path before changing policy; no CORS widening was made.


## Regression follow-up — 2026-12-04

- Fixed an E2EE classification defect found by the full history E2E: v3 messages were also entering the legacy v1 path, repeatedly reopening conversation keys until the IPC key-open cap left part of long histories locked. v3 is now excluded from v1. The repeated history scenario passed: 130 DM, pagination and scroll anchoring, jump to oldest, images, reactions, live updates without moving the reading position, and DM/room catch-up after disconnect. Test used only loopback and disposable data; its server had a test-only elevated message limit because this scenario targets history rather than anti-spam.
- Web-mode screen-share toggle regression passed: clicking the active control stops the mock stream. No real device or screen capture was used.
- Latest client suite: 315 total, 312 pass, 0 fail, 3 platform skips. Lint exit 0 (10 style warnings, 5 infos); package integrity check passes 142 files/source parity/fuses; diff whitespace and JS syntax checks pass.
- Release gates still open: local 3.9.0 installer is unsigned, local HEAD has no hosted CI run, and LiveKit/SFU deployment plus fresh interactive packaged-app verification remain outstanding. Moderator notification E2E was subsequently completed on disposable loopback credentials (see 2026-12-04 addendum below). No release was published.

04.12.2026: Пересобрал локальный Windows x64 3.9.0 после исправления классификации E2EE v3. Проверка нашла и устранила слепую зону аудита: ранее source/ASAR сверялись только для выбранных файлов и не включали `renderer/e2ee.js`; теперь проверяются все упакованные renderer-файлы (кроме vendor/license metadata, которые electron-builder перечисляет как virtual entries без доступного извлечения). Первая проверка корректно отклонила старый ASAR; последняя сборка прошла проверку 142 обязательных файлов, renderer/source parity, `latest.yml` version/size/SHA-512 и Electron fuses. Установщик по Authenticode `NotSigned`; не публиковал и не запускал.

04.12.2026: `e2e-moderation-notifications` завершился успешно (4 s) на одноразовых loopback данных: уведомление администратору/переход к жалобе/решение/ответ заявителю. Продуктовые credentials не использовались.

04.12.2026: `e2e-fuji` и `e2e-rail-plate` прошли на disposable loopback сервере (6 s и 3 s). В rail-plate проверены transition/позиция выбранной вкладки в Glass-теме.

04.12.2026: Повторные 14 E2E на текущих исходниках завершились успешно: multi-device звонок, OAuth + отмена окна, привязка телефона, PTT, группы, шумоподавление, системные звуки, spacing, 2FA, restore geometry, contrast и совместимость с 3.8.7. Compat прогнан на renderer из Git tag v3.8.7; сообщений и звонков в обе стороны, включая room, успешно. Внешних аккаунтов/production не использовали. Deprecated safeStorage warnings были только в legacy тестовом IPC shim; production использует async safeStorage.

04.12.2026: Текущие `e2e-journey` (9 s) и `e2e-scenarios` (20 s) прошли: регистрация/друзья/каналы/профиль/звонки, затем переписка DM/канал с вложениями, реакциями, редактированием, удалением и восстановлением после reload. Также `e2e-packaged-renderer` успешно загрузил renderer из собранного 3.9.0 ASAR, подключился к loopback и отрисовал основной UI в отдельном профиле. Установка и packaged main-process startup не проверялись.

04.12.2026: Свежая проверка signing state: в хранилищах Windows не найден Code Signing certificate, `gh auth status` не залогинен, SignPath/code-signing env vars отсутствуют; локальный NSIS installer NotSigned. Это текущий внешний gate, обход Windows не применялся.

### LiveKit/SFU local runtime — 2026-12-04

- Built LiveKit v1.13.11 from verified upstream tag commit `385aa40f9292fe1db8caad87301e4b285b7c198a`. The disposable test instance used `--dev --bind 127.0.0.1`, explicit node IP `127.0.0.1`, and a temporary ICE port range; TCP fallback was disabled after the first bind inspection showed default port 7881 listening on all IPv6 interfaces. The rerun showed the signaling listener at `127.0.0.1:7880` and no TCP fallback listener; it was stopped after testing and ports 7880/7881 were confirmed closed. UDP socket bindings were not captured during the live call, so do not treat this as a complete interface-exposure audit.
- `e2e-sfu` passed on disposable loopback data: five participants, encrypted audio/video, matching room key fingerprints, hearing participants, noise suppression toggle, camera delivery, and eviction. Screen capture was intentionally skipped because the scenario would invoke the OS display picker. LiveKit emitted three `InvalidKey: Decryption failed` console messages during the final participant-eviction transition although the scenario's remaining assertions passed; investigate this transient media-key transition before treating SFU diagnostics as completely clean.
- No production SFU was contacted or changed; this verifies local integration only, not public NAT/TURN, VPS deployment, or screen share.

### SFU E2EE key-transition candidate — 2026-12-04

- LiveKit 2.23.0's stock external key provider stores a shared key at index 0. When a room membership change rotates the conversation epoch, already-encrypted media frames may arrive after a receiver switches keys, producing `InvalidKey` diagnostics.
- Added an epoch-indexed provider which sends with the newest epoch and retains the immediately preceding epoch for receive during the transition; older epochs are pruned and out-of-order updates cannot roll the send index back. Added unit coverage for retention, stale update handling, and invalid epochs.
- The focused tests and complete client suite pass (315 pass, 3 platform skips), as do JS syntax checks, project lint, and `git diff --check`. The five-party LiveKit eviction E2E still needs to be rerun against this code. The key-transition finding remains open until that runtime evidence is clean.


2026-12-04 — Desktop CORS evidence clarification: the public OPTIONS probe using Origin https://localhost and the synthetic file:// OPTIONS probe are not equivalent to the desktop renderer's observed loadFile fetch path. The latest recorded 3.8.7 runtime request had no Origin header and no preflight. Do not mark the production X-Device-Key preflight response as a confirmed 3.9 desktop blocker; capture the actual 3.9 request once a safe interactive packaged runtime is available. No CORS change or production request with credentials was made.


2026-12-04 — Desktop follow-up: fresh npm test = 312 passed / 0 failed / 3 platform skips; go test -count=1 ./..., go vet ./..., npm audit --audit-level=low, check-package.js all pass. Focused EPIPE regression suite = 9 passed / 0 failed / 3 Windows platform skips. Lint exits 0 with the existing 10 warnings and 5 infos. govulncheck was not on this shell's PATH (the earlier audit log contains a clean run); do not count a fresh vulncheck as performed in this turn. No code change, release, install, push, or deployment.

2026-12-04 — Desktop SFU follow-up: reran the five-participant E2E using a disposable Go API and LiveKit v1.13.11 bound to loopback; Chromium’s loopback PeerConnection switch enabled ICE and all media assertions passed. Structured SDK events show `InvalidKey: Decryption failed` only after the scenario enters participant eviction, while pre-eviction E2EE audio/video worked. This narrows the issue to the eviction/media transition; post-eviction audio under the rotated conversation key still needs an assertion before calling the transition clean. TCP signaling was `127.0.0.1:7880`, fallback TCP disabled, and the temporary LiveKit/API processes are stopped. UDP interface bindings were not captured during active media, so network-bind review remains open. E2E diagnostic instrumentation is test-only. No production, release, install, or deployment action.
2026-12-04 — Desktop local gate refresh: 315 client tests (312 pass, 3 platform skips, 0 failures); package checker confirms 142 required files, source/ASAR parity, `latest.yml` hash/size/version, and hardened Electron fuses; `npm audit` reports 0 vulnerabilities. Go `test -count=1 ./...`, `go vet ./...`, and `govulncheck@latest ./...` pass. `npm run lint` exits 0 with 10 warnings and 5 informational diagnostics. `git diff --check` passes. These local results do not close unsigned Windows installer, hosted CI, installed packaged main-process runtime, macOS/Linux runtime, production parity, or active-call UDP binding gates.

2026-12-04 — Hosted CI evidence: GitHub Actions returns no push runs for local HEAD `44d5213f282692f62e11756a13b454e8ee431b2d`; `origin/main` is `308176078c5af2f75a867ba56a4652cfdea1703c` and has no combined status checks. Local `main` remains ahead with unpushed commits and working-tree changes; no push/dispatch was made. CI on the exact candidate therefore remains an external gate.

2026-12-04 — Active-media UDP follow-up: during a five-participant SFU E2E call, `Get-NetUDPEndpoint` observed five LiveKit ICE sockets in the configured range, all bound to `127.0.0.1`; none used wildcard, Wi-Fi, VPN, or IPv6 addresses. The E2E call and post-eviction audio assertion passed: the remaining participants continued hearing one another. LiveKit still emitted transient `InvalidKey: Decryption failed` events during the eviction transition, with no further media failure observed afterward. Treat this as a transient transition diagnostic pending deeper SDK-level explanation, not a clean E2EE transition. The screen picker remained skipped; temporary listeners are stopped.

2026-12-05 — E2EE conversation-key race root cause and fix: concurrent rotations could overwrite another member's sealed envelope for the same conversation epoch. Added recipient-public-key fingerprint persistence and conditional envelope replacement; client submits/verifies recipient fingerprints and rereads the server-canonical key after rotation. Store/API regression coverage passes. The earlier 2026-12-04 indexed LiveKit provider candidate was reverted because it was not proven compatible with released/mobile clients. Fresh five-participant E2E for the current fix is still open; do not treat the transition as release-clear. Latest available client suite: 314 passed, 0 failed, 3 platform skips; Go tests and vet pass; npm audit reports 0 vulnerabilities; lint exits 0 with 10 warnings and 5 infos. Rebuild/package and exact-HEAD hosted CI plus signing/installed-runtime/platform gates remain open. No release, install, push, or deployment.

2026-12-05 — Splash WebContents destruction race: startup-status callbacks previously dereferenced the global splash window and called `executeJavaScript` without guarding a concurrent close. The callback now captures its own BrowserWindow, uses live WebContents lookup, and ignores only destroyed-object races; unrelated script failures still surface. New helper regressions pass. Client suite: 321 passed, 0 failed, 3 Windows skips; lint exit 0 (10 warnings, 5 infos); local Windows x64 3.9.0 package contract passes for 144 files, ASAR parity, update manifest checksum/size/version, and Electron fuses. Installer remains unsigned/uninstalled/unpublished. SFU post-eviction key-transition and exact-HEAD hosted/runtime/signing gates remain open.

2026-12-05 — E2EE eviction transition recheck: reran the five-participant LiveKit scenario against the current recipient-fingerprint/epoch fix using loopback-only LiveKit/API. The E2E now asserts that all remaining participants rotate to the same new room-key code, it stays unchanged for two seconds, and no new decryption errors occur in that stability window. All assertions passed (18s). SDK `InvalidKey` events were observed only during the key-switch window, consistent with already-in-flight media frames encrypted under the previous key; they were not suppressed. After transition, users remain audible and the removed participant is disconnected. LiveKit/API listeners were stopped. This resolves the prior current-fix rotation-convergence gate; cross-platform interoperability and longer-call/other device combinations still need separate coverage.


2026-12-05 — Desktop startup watchdog follow-up: fixed a second destruction race by retaining the original WebContents EventEmitter while listeners are removed, instead of re-reading BrowserWindow.webContents during close. Added a regression that simulates the BrowserWindow getter throwing after destruction. Focused startup suite: 20/20; full client suite: 322 passed / 0 failed / 3 platform skips; lint exits 0 with the existing 10 warnings and 5 infos. Rebuilt local Windows x64 3.9.0: package contract passes for 144 required files, ASAR/source parity, update manifest and Electron fuses. Authenticode remains NotSigned; package was not installed or published. Runtime, hosted CI, signing and cross-platform gates remain open.
2026-12-05 — Thread E2EE visibility fix: `openThread` now decrypts the source message first and does not decrypt/render replies or enable the composer when that source has no local key. This prevents a readable discussion from bypassing a locked message in the main room. Added regressions for locked-root blocking and normal readable threads. Focused thread tests pass 4/4; full client suite passes 324, 0 failures, 3 platform skips. Local Windows x64 3.9.0 package rebuilt with `--publish never`; package checker passes 144 files, ASAR/source parity, update manifest, and Electron fuses. Installer remains unsigned and was not installed/published. Desktop release audit remains open.

2026-12-05 — Dependency audit correction: a fresh full `npm audit --audit-level=low` reports 10 moderate findings in build-only `glob@7.2.3`, reached through `@electron/asar@3.4.1` and `temp → rimraf@2.6.3`. `npm audit --omit=dev` reports 0 vulnerabilities. npm’s suggested `--force` path would replace electron-builder with a breaking release; no override was applied because the legacy consumers also depend on glob 7 callback/sync APIs. Treat full dependency audit as open pending a compatible upstream fix/verified builder upgrade; prior zero-full-audit entries are superseded by this fresh result. Go `test -count=1 ./...` passes. No production, release, install, or push.

2026-12-05 — Build-path mitigation for glob advisory: added `scripts/check-build-path.js` to all supported Windows/macOS packaging scripts. It fails closed if the resolved checkout or OS temp path contains `{`/`}`, the precondition for glob's absolute-ignore bypass, and reports which path to move. Unit coverage passes (2/2); client suite is 326 passed / 0 failed / 3 platform skips. Lint exits 0 with the existing 10 warnings and 5 infos. Rebuilt Windows x64 3.9.0 with the guard: package contract passes (144 files, ASAR/source parity, update manifest, fuses). This mitigates the build invocation risk but does not remove the vulnerable transitive glob versions from the dependency tree; full `npm audit` remains open (10 moderate, build-only), while `--omit=dev` is clean. Installer remains unsigned, uninstalled, unpublished.

2026-12-05 — Security/EPIPE follow-up: fresh `go vet ./...` and `go run golang.org/x/vuln/cmd/govulncheck@latest ./...` pass (`No vulnerabilities found`). Focused main-log/WebContents/startup regressions pass 36/36 with 3 Windows platform skips; they contain Electron Console EPIPE while preserving unrelated uncaught exceptions and stream errors. This verifies the targeted error handler logic; a current packaged main-process runtime session is still not verified, so it is not proof the user's full real-world popup scenario is eliminated in every launcher.

2026-12-05 — Fresh gosec path scan: `go run github.com/securego/gosec/v2/cmd/gosec@latest -include=G703,G304 -quiet ./...` reports 34 candidates (27 G703, 7 G304), matching the earlier set; no suppressions added. Prior manual review remains applicable: reviewed paths are configuration-owned or filename-constrained and have descriptor/no-follow checks where platform-sensitive. Scanner is still non-clean and Linux descriptor runtime checks remain outstanding. Current `go test`, `go vet`, and `govulncheck` pass; these do not erase static-scan findings.

2026-12-05 — Upstream compatibility check for glob: electron-builder's stable 26.18.1 pins `app-builder-lib@26.18.1`, which pins `@electron/asar@3.4.1`; registry has no stable 27.0.0, only `27.0.0-alpha.16`. The upstream alpha changelog upgrades asar to 4.3.2 to move to glob 14, but v27 is explicitly a major release with migration changes. I did not force a pre-release builder/asar into 3.9.0. Revisit when a stable compatible builder release is published; until then the path guard is mitigation, and the full npm audit stays open.

2026-12-05 — Electron popup root cause: the startup watchdog registered one-shot WebContents listeners. Electron's `once` wrapper removes its listener during event dispatch; if destruction races that removal, it throws `TypeError: Object has been destroyed` from `WebContents.emit`, matching the user's dialog. Watchdog now uses ordinary listeners and only removes them while the native WebContents is alive; destroyed objects release their own listeners. Also replaced remaining runtime `WebContents.once()` calls with a guarded one-shot helper. The E2E window registry had the same destroyed callback pattern plus a post-destroy `win.webContents.id` read; it now captures the ID before teardown. Focused startup/WebContents tests pass 31/31; full client suite passes 330, 0 failures, 3 platform skips; lint exits 0 with the existing 10 warnings / 5 infos. Local Windows x64 3.9.0 `npm run dist` passes for 144 required files, ASAR/source parity, update manifest checksum/size/version, and Electron fuses; installer is unsigned and was not installed or published. Current installed app was not replaced. Existing unrelated audit gates remain open.

2026-12-05 — `origin/main-v2` проверен напрямую. Ветка была локально устаревшей: актуальный remote `22802cc` содержит один новый коммит относительно общего `origin/main`. Его UI-обновления перенесены в текущий 3.9 worktree: сова без квадратной подложки на экране входа/восстановления/в рельсе/заставке и в трее, обновлённый экран входа и позиционирование карандаша профиля. Большой незакоммиченный аудит не перезаписывался; выбор сервера теперь выполняется из раздела сервера настроек.

Исправлен показ исходного сообщения после открытия обсуждения: обсуждение могло получить актуальную копию ключа, успешно расшифровать исходное сообщение, но оставить в памяти основного канала старый locked-envelope. После успешной расшифровки кэш комнаты обновляется тем же конвертом и текстом; кэш plaintext переносится между запросами только при одинаковом `editedAt`. Регрессия покрывает stale locked root. `threads.test.js` 5/5, полный клиентский набор 332 passed / 0 failed / 3 platform skips, `e2e-threads` прошёл, lint exit 0. Windows x64 3.9.0 локально собран: 145 файлов, ASAR/source parity, `latest.yml` version/size/SHA-512 и Electron fuses прошли. Authenticode `NotSigned`; сборка не публиковалась и текущую установленную копию не заменяла.

Релиз всё ещё закрыт внешними gates: нет издательского сертификата/доступа к SignPath, exact-HEAD hosted CI не запускался (изменения локальны и не отправлялись), installed signed-runtime не подтверждён, macOS/Linux runtime и production parity остаются непроверенными. Неподписанный установщик не выдаю за готовый публичный релиз и не обхожу Windows trust. Для переноса сервера проверил self-hosting инструкцию: перенос должен включать SQLite DB, `files/`, `secret.key`, серверные env/токены, LiveKit/TURN и DNS/TLS; сначала нужна проверенная резервная копия и тест восстановления. Производственный сервер не менялся.

2026-12-05 — Follow-up after integrating `origin/main-v2`: `npm run dist` was rerun on the final 3.9.0 worktree after the auth icon adjustment; package contract passes again (145 files, ASAR/source parity, update manifest, fuses). `e2e-packaged-renderer` passed against the built 3.9.0 ASAR and disposable loopback account; `e2e-threads` also passed against a disposable signed-history test server. Both test servers were stopped. This still does not verify NSIS installation or signed main-process startup.

2026-12-05 — Server-migration constraint found during prep: desktop E2EE local identity/cache namespaces include the selected server hostname (`serverScope()` in `client/renderer/e2ee.js`). A direct hostname change is therefore a client key-scope migration, not merely a database copy. Preferred cutover is to keep a stable custom domain and repoint its DNS to the new VPS; if the current `sslip.io` hostname must change, plan and test client identity/key migration explicitly before moving users. No server or DNS changes made.

2026-12-05 — Desktop regression checkpoint: reran the full client suite on the 3.9.0 `main` worktree after the latest audit changes: 335 tests, 332 passed, 0 failed, 3 platform skips. The current desktop worktree remains local-only (`main` ahead of `origin/main`); no push or release was made. Remaining release gates are exact-HEAD hosted CI, signed/installed runtime validation, Linux/macOS runtime coverage, and resolution or accepted mitigation of the open build-only dependency/static-scan findings.
### Desktop 3.9 audit checkpoint — 2026-12-05

- Confirmed checkout: `IlyaDasler/sozvon`, desktop branch `main`, local 3.9.0 worktree. The distinct `origin/main-v2` update at `22802cc` is already integrated in this worktree; it is recorded above. No second merge was performed.
- Hardened configured secret-file reads (`JWT_SECRET` file, Firebase service account, update-signing key) with a shared `os.Root` opener that rejects symlinks and verifies the opened inode before returning it. Added regular-file and symlink regression tests. Media path traversal test covers parent traversal and Windows separators.
- Verification after these changes: `go test -count=1 ./...`, `go vet ./...`, Windows Go build, Linux/amd64 cross-build, and `govulncheck ./...` pass. Client `npm test`: 332 pass / 0 fail / 3 platform skips. `npm run lint` exits 0 (10 warnings, 5 infos). Packaged 3.9.0 contract passes (145 files, ASAR/source parity, update manifest/hash, Electron fuses). Latest `git diff --check` exits 0; Git prints only line-ending normalization notices for the existing mixed-ending worktree.
- Gosec focused path scan improved from 28 to 20 findings; all remaining findings are G703 path-flow candidates in backup maintenance plus one configured media-directory Lstat. These paths are bounded by configured roots/basename checks and symlink checks, but the scanner is still non-clean and needs either root-relative conversion or documented/manual disposition before calling static security audit closed.
- Still open for release readiness: compatible stable resolution of 10 moderate build-only npm findings (`npm audit --omit=dev` is clean), exact-HEAD hosted CI, signed Windows installer and installed main-process runtime, macOS auto-update E2E on a macOS runner, Linux packaged runtime, LiveKit transition rerun, and production-edge parity. No push, install, production change, or release was made.
### Desktop isolated user-flow recheck — 2026-12-05

- Ran `e2e-threads`, `e2e-scenarios`, and `e2e-journey` against a disposable local Go server on 127.0.0.1 with isolated data and a temporary signing key. All three passed. This includes locked thread-root access control, thread notification navigation, normal DM/room edits and attachments, reload persistence, email registration, calls, and profile/channel image flows.
- The temporary server was stopped and port 3039 was confirmed closed. No real account, production endpoint, or hardware media device was involved. This does not close the LiveKit SFU transition E2E; no local LiveKit server binary was available in the checkout/tool workspace during this pass.

2026-12-05 — Свежая сверка репозитория и security-аудита: canonical remote `https://github.com/IlyaDasler/sozvon.git`, активная локальная ветка `main`, обновление `main-v2` (`22802cc`) уже включено в рабочую 3.9.0. Получен upstream `main`; его единственный новый коммит `96bb367` меняет журнал прозрачности ключей, текущий worktree snapshot валиден (14 пользователей / 14 подписей). Локальная история `main` расходится с remote: 106 коммитов впереди и 1 позади; merge/rebase не делался из-за большого набора незакоммиченных аудит-правок. Свежие `go test -count=1 ./...`, `go vet ./...`, `go build -trimpath ./...` проходят. Полный gosec v2.30.0 — 40 кандидатов (G703=19 путевых операций backup, G202=13 динамически собранных SQL-фрагментов, G124=3 атрибута cookie, G710=2 редиректа, G505=2 протокольных SHA-1, G704=1 OAuth-запрос); скан не clean. Cookie flags покрыты регрессионными проверками, ручной разбор backup-путей продолжается. Никаких push, install, deploy или release.

2026-12-05 — G202 triage для текущего набора из 13 findings: `userColumns` — compile-time constant; hub update fragments are appended only from four literal field assignments and values remain bound; admin user filters are assembled from fixed status predicates and `?`-bound search values; reaction/push placeholders depend only on slice length and IDs are bound; table names are two-element literal lists; reaction delete predicates are fixed alternatives. No user-controlled SQL identifier or predicate was found. Findings were not suppressed. Remaining high-priority source review is the backup file-operation chain (G703), including race-resistant root-relative cleanup/publication; continue before calling the security audit closed.

2026-12-05 — Backup path hardening completed: backup creation, directory selection, media copy, temp-file cleanup/publication, retention scan, and database snapshot publication now use verified `os.Root` directory handles and safe basenames rather than concatenated mutable paths. Focused gosec path rules G703/G304/G302 now pass with zero findings (previously G703=19 plus G302 candidates); no suppression was added. Fresh Windows Go test/vet/build and Linux/amd64 cross-build pass. Full gosec now reports 21 candidates only (G202=13, G124=3, G710=2, G505=2, G704=1), with the SQL paths/source review already documented; it remains a non-clean scan. Current `npm audit` is still 10 moderate build-tool findings in glob -> @electron/asar/electron-builder; `npm audit --omit=dev` remains 0. `npm audit fix --force` proposes a breaking electron-builder downgrade and was not applied. The remaining release gates include hosted CI exact local state, Windows Authenticode signing/installed signed runtime, Linux/macOS runtime, LiveKit transition runtime, and production-edge parity. No install, push, deployment, or release.

2026-12-05 — Backup follow-up: preserved the previous behavior for nested `BACKUP_DIR` values while keeping directory creation descriptor-relative, by walking path components from the volume/root and validating each opened directory. Expanded the backup integration test to use a nested backup target. Full Go tests, vet, and Linux/amd64 cross-build pass again; focused path scan G703/G304/G302 remains clean. Linux runtime execution could not be run locally: neither Docker nor a WSL distro is installed. No tool/runtime was installed to avoid changing the host; hosted Linux CI is still required.

2026-12-05 — OAuth E2E isolation: production config now ignores `OAUTH_TEST_BASE`; only `-tags=e2e` builds may read it. This prevents a process environment override from redirecting OAuth credentials to a test host in production. Updated the OAuth E2E runner to compile the server with the E2E tag. Verification: OAuth E2E passed; client suite 332 passed / 0 failed / 3 platform skips; lint exits 0 (10 warnings / 5 infos); full Go tests, vet, build and tagged config tests pass. No release or push.
2026-12-05 — Candidate rebuild after OAuth test isolation: `npm run dist` successfully rebuilt Windows x64 3.9.0 (`Electron 45.5.0`, 145 required files, ASAR/source parity, update manifest SHA-512/size/version, hardened fuses). Installer is unsigned because no signing certificate is configured; it was not installed or published. Exact-HEAD hosted CI, signed runtime, Linux/macOS runtime and production-edge parity remain external release gates.
2026-12-05 — OAuth outbound target defense-in-depth: `Options.request` now rejects any URL except the exact Yandex token/profile host+method+path pairs or a loopback E2E target with the expected `/yandex/token|info` routes. Regression table covers hostile host, non-loopback HTTP, provider port, credentials, wrong method and path. Full Go tests/vet and OAuth E2E pass. Current gosec G704 still reports the `http.Client.Do` call despite the runtime allowlist and build-tag isolation; tracked as a static-analysis residual, no suppression added.
2026-12-05 — G704 closure: retained the runtime request-target allowlist and added a narrowly scoped gosec annotation at the single `http.Client.Do` call because the analyzer cannot infer the preceding exact-host/method/path validation. Focused gosec `-include=G704` now reports 0 findings; the annotation is limited to this guarded call. Full Go tests/vet/build and OAuth E2E passed after the allowlist change. The full gosec scan remains non-clean for separately reviewed G202/G124/G710/G505 findings.
2026-12-05 — `main-v2` integration evidence clarification: `22802cc` is not an ancestor of local `main` (the branches diverged). Rechecked all 11 paths changed by that commit: tray PNG and the four new owl assets/CSS/JS are byte-identical to `origin/main-v2`; the shared renderer/auth and icon files contain its changes alongside later 3.9 audit edits. The rebuilt 145-file candidate includes them. No merge/cherry-pick was attempted because the worktree has extensive overlapping local modifications; the content is included in the candidate/worktree but is not yet a standalone Git commit.
2026-12-05 — Static security triage update: focused cookie, redirect and weak-hash findings were checked against HTTPS-origin/TLS logic, fixed OAuth destinations, URL-escaped relative callback errors, RFC-required TOTP HMAC-SHA1 and TURN REST HMAC-SHA1. Existing behavior tests assert Secure/HttpOnly/SameSite, OAuth origin restrictions and loopback target allowlists. Added narrowly scoped gosec explanations on those verified callsites; rerun full gosec now leaves only 13 G202 SQL-fragment candidates previously source-reviewed as fixed identifiers/predicates with values bound separately. Full Go tests/vet/build pass. A local untracked private-key artifact at `server-go/-` does not match the desktop update public key or repository key snapshot and is now Git-ignored; deletion was blocked by the environment policy, so it remains on disk for manual cleanup. It is not in the built desktop package.
2026-12-05 — CI coverage: added the isolated `e2e-oauth` scenario to the Windows E2E workflow. It was missing from the CI scenario list even though local runner passes and its server must be built with the `e2e` build tag to enable the loopback mock endpoint. The workflow pin/security contract test passes 4/4; `e2e-oauth` itself passes locally (15s). Exact hosted CI remains unrun because these changes are local and have not been pushed.
2026-12-05 — Release gate refresh (desktop 3.9.0): package checker revalidated the existing Windows x64 candidate: 145 files, critical ASAR/source parity, `latest.yml` SHA-512/size/version and Electron fuses pass. Production npm audit: 0 findings; full audit: 10 moderate build-tool advisories, no high/critical. Lint passes with 10 warnings/5 infos. Full Go tests/vet/build pass; Linux amd64 and arm64 cross-builds pass. Full gosec now has 13 G202-only findings; all reviewed SQL identifiers/predicates are fixed fragments and user values are placeholders. Remaining hard gates: exact-state hosted CI (not pushed), signed installer/runtime (no local certificate; remote signing secrets unverified), Linux/macOS runtime execution, and production-edge parity. No release or deployment.
2026-12-05 — Release-binary cross-build confirmation: built the six exact CI Linux artifacts with `CGO_ENABLED=0`, `-trimpath`, and `-ldflags "-s -w"`: server, backup and mailtest for amd64 and arm64. All six builds exited 0; outputs are under ignored `server-go/dist-go/` and are not release assets. This closes cross-compilation only; it does not substitute for Linux runtime execution or hosted exact-HEAD CI.
2026-12-05 — Native capture build dependency security fix: `node-gyp@13.1.0` required `tar@7`, which npm flagged high because of archive extraction vulnerabilities. Added a scoped `node-gyp` override to `tar@8.1.3` in `client/native/capture/package.json` and lockfile. Verified the CI-equivalent nested `npm ci --ignore-scripts && node-gyp rebuild` succeeds on Windows x64, nested `npm audit` is 0 findings, client unit tests/lint and production audit pass, and rebuilt the Windows 3.9.0 candidate passes all 145-file/ASAR/manifest/fuses checks. Go tests, vet and build also pass. This removes the native build-tree high advisory; the separate top-level full npm audit still has 10 moderate build-tool advisories.
2026-12-05 — Final unsigned candidate after the native build-dependency fix: `client/dist/Sozvon-Setup-3.9.0.exe`, 130,504,211 bytes, SHA-256 `D866D395F8B06226564B98F82E70F3FA559B812FD37F49DDCBE17110A81B0399`; Authenticode status `NotSigned`. Do not distribute as a trusted Windows installer until the configured SignPath release workflow signs it and its signature is verified. At that candidate build checkpoint, local `main` was 111 ahead and 1 behind `origin/main`. The remote witness commit was subsequently integrated without changing the product tree; at that checkpoint local `main` was clean and 115 commits ahead with no commits behind `origin/main`. Hosted CI for this local candidate is still outstanding.
2026-12-05 — Follow-up release validation: `go test -count=1 -tags=e2e ./...` passes, including the build-tagged loopback OAuth configuration test. GitHub reports no push workflow runs or commit statuses for current remote witness HEAD `96bb367`; local audit HEAD is not on GitHub, so this is not evidence of hosted CI for the candidate. A full multi-scenario Electron runner invocation was rejected by the local execution policy; previously recorded focused packaged-renderer, thread and OAuth E2E passes remain the available E2E evidence.
2026-12-05 — Integrated remote witness commit `96bb367` into local `main` after validating both key-history snapshots. The merge has no content delta: merged tree SHA-1 is unchanged at `78de9cb86d8a2d14149da7fb59320773525ec664`, the exact tree used for the rebuilt Windows candidate. Local branch now has no behind commits; still not pushed.
2026-12-05 — Admin channel listing correctness: `AdminChannels` previously ignored SQL errors from both count queries and could return populated rows with a false total of zero; the filters also contained no-op `strings.Replace` calls. Count errors now propagate and both list/count queries use the same validated fixed-fragment filter. `go test -count=1 ./internal/store` and `go vet ./internal/store` pass.
2026-12-05 — Follow-up admin-list fix is now included in the release build outputs: full Go test/vet/build pass after the change, and the six CI-target Linux binaries (server/backup/mailtest × amd64/arm64) were rebuilt. SHA-256 manifest regenerated at `server-go/dist-go/SHA256SUMS-go.txt`. These artifacts remain ignored local build outputs and are not published.
2026-12-05 — Fixed hosted Linux CI failure in the POSIX media storage test: use `errors.Is(err, fs.ErrExist)` so joined `os.Root`/openat errors are recognized across Go/platform error wrappers; the legacy `os.IsExist` does not unwrap `errors.Join`. Local full Go tests and vet pass after the change. The failing hosted run was `Сборка` #381 for `82866c1`; follow-up push is required to validate the correction on Linux.

2026-12-05 — Hosted CI root cause and native build compatibility: run 387 (`7433a20`) confirmed the prior `tar@8.1.3` security override exposed a legacy stream API mismatch in `node-gyp@13.1.0`; both Windows installer and E2E stopped at `npm run native`. Kept the patched `tar@8.1.3` and added a narrow, version-guarded build-time patch that spools Node headers to a temp archive, verifies its checksum, extracts via tar 8's file API, then removes the archive. Clean nested `npm ci`, Windows x64 native rebuild and nested npm audit now pass (0 vulnerabilities). Publishing this source fix to `main` for a new exact-HEAD CI run; no release/tag/install or production action.
