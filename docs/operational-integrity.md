# Operational integrity test plan

This is the shared test catalogue for the five Remote Code repositories. It covers implemented account, pairing, relay, application-window, terminal, browser, Android, and extension behavior. Tests verify observable output and application effects; they do not inspect an assistant's private reasoning. Dedicated assistant APIs, high-frame-rate video, an APK download service, and multi-instance routing are outside the current implementation.

No finite suite proves every OS, application, or network condition works. **Automated** below means executable regression coverage exists. **Manual / pending** means a reproducible acceptance case has been specified but is not reported as passing. A phone-sized Chromium run is browser coverage, not native Android runtime coverage. Extension command mocks are not a real VS Code extension host.

## Verification recorded on 2026-12-13 (redesign, named computers, waiting items)

Local Linux checks: **156 server, 209 agent, 218 browser (109 cases on desktop and phone viewports), 164 Android and 40 extension tests passed**. One agent test was skipped (isolated X11) and the two `AGENT-HICCUP` cases failed, as they did before this change. The VSIX and the Android Hermes export built, and the workspace scenario below passed. The Android screens were also reviewed as screenshots rendered with React Native for Web, which is not Android. No APK was built, no phone or emulator was used, and the native Windows, macOS, X11 and Wayland workflows were not run.

## Verification recorded on 2026-12-12 (unattended reliability)

Local Linux checks passed: **141 server, 179 agent, 108 browser (54 cases on desktop and phone viewports), 117 Android, 23 extension, 7 installer, and 10 Wayland Python tests**. The agent's optional isolated-X11 capture test was skipped. The VSIX and Android Hermes export built. The workspace scenario below also passed. Native Windows, macOS, X11 and Wayland workflows were **not** run for this change, and no physical phone was used; the manual cases remain pending.

## Workspace scenario

`npm run test:workspace` in the server repository mocks nothing. It starts this server, the built agent CLI, a private tmux server and a phone-sized Chromium, then checks: account creation and connecting a named computer; that computer seen online without sharing, renamed, and seen going offline; two sessions shared at once from one workstation; follow-ups reaching only the selected terminal; recovery after the server is killed and restarted; recovery after the server freezes without closing connections; stopping one share without affecting the other; and immediate loss of access on revocation. It needs the agent and web repositories beside the server with dependencies installed, plus tmux and Chromium.

## Verification recorded for the native desktop change

Local checks on 2026-12-11 passed: **84 server, 62 agent (including isolated X11 and tmux), 50 browser, 74 Android logic, 19 extension command, and seven Wayland Python tests**. Builds, Android Hermes export, VSIX packaging, and the native X11 fixture passed. Native platform/portal CI evidence is linked below. Counts include parameterized boundary cases and desktop/phone browser repetitions; they are not counts of distinct end-to-end product workflows.


Repeated CI exposed macOS text substitution during synthetic Unicode typing. The adapter now pastes literal text through the built-in `pbcopy` utility, while key/text adapter completion is awaited before submission. Four clipboard cases cover exact UTF-8/whitespace, command-looking literal text, missing utility, early failure and forced timeout cleanup; four completion cases cover delayed/rejected operations, focus revalidation and Enter ordering. CI repeats the macOS fixture three times. Both macOS and X11 paste replace workstation clipboard contents. See the [agent PR checks](https://github.com/Leanstix/remote-code-agent/pull/2/checks) for exact-revision platform results. All real-environment acceptance cases below remain pending unless separately recorded; the automated native fixture does not certify arbitrary editors, Android devices, DPI settings or permission dialogs.


## Reproduce the automated checks

Use the matching branch/revision in all repositories, Node.js 24+, and `npm ci` in each checkout. Each repository has its own lockfile. Never run native input tests on a desktop containing unrelated work.

| Repository | Command | What it actually executes |
| --- | --- | --- |
| server | `export TEST_DATABASE_URL=...; npm run build && npm test` | Real Fastify HTTP and WebSocket connections, PostgreSQL persistence, protocol boundaries, and router tests with controlled timers/backpressure |
| agent | `npm run build && npm test` | Configuration, input validation, native-driver failure ports, live agent/WebSocket transport, real tmux when installed; optional X11 test otherwise skips |
| agent native | `REMOTE_CODE_NATIVE_TESTS=1 node --test test/native-desktop.test.mjs` | Real Electron fixture and OS capture/input; requires a graphical session, window manager, and platform permissions |
| agent Wayland unit | `/usr/bin/python3 -m unittest discover -s test/wayland -p 'test_*.py'` | Portal input and clipboard failure/cleanup contracts with real GLib bindings |
| agent Wayland integration | `dbus-run-session -- bash test/wayland/session.sh` | Isolated GNOME/KDE compositor, PipeWire, portal picker, real application effects; provision dependencies as in the workflow |
| web | `npm run build && npm run test:e2e` | Chromium browser, desktop and 390×844 touch-capable phone viewport, real components, mocked HTTP/relay peers |
| Android | `npm run typecheck && npm test && npm run export:android` | Actual React relay hook with socket port, message decoder, API/store recovery, and Android Hermes bundle export |
| VS Code | `npm test && npm run package` | Compiled extension commands in a VM with VS Code/exec ports, then VSIX packaging |

For web tests install Chromium with `npx playwright install --with-deps chromium`, or point `CHROMIUM_PATH` at an installed compatible Chromium. Failure traces and screenshots are retained in `test-results/`.

The native Actions matrix runs Windows, macOS, and Ubuntu X11; the Wayland matrix runs GNOME and KDE. X11 needs `xdotool`, `xclip`, `x11-utils`, and a window manager. `tmux` is required for terminal integration. To include the optional legacy X11 check, set `REMOTE_CODE_TEST_DISPLAY` and `DISPLAY` to the same isolated display. CI uses `ELECTRON_DISABLE_SANDBOX=1` only inside its disposable Xvfb test desktop. Keep the normal sandbox for workstation usage.

## Automated server cases

Read the named test files in `test/` for exact payloads and assertions. The HTTP tests use temporary/in-memory databases; no production accounts are touched.

| Case / file | Trigger and checks | Required outcome |
| --- | --- | --- |
| AUTH-BOUNDARIES / auth-boundaries | Missing/null/nonstring email or password; invalid email; email >254; password <12 or >256 | HTTP 400; no session issued |
| AUTH-IDENTITY / auth, auth-boundaries | Register mixed-case, padded email; sign in with normalized identity; duplicate registration | One normalized account; correct login; duplicate rejected |
| AUTH-SESSION / auth-boundaries | Create two account sessions, log out one, reuse both; repeat logout | Logged-out bearer fails; independent session stays valid; logout idempotent |
| AUTH-BEARER / auth-boundaries | Missing, malformed or wrong-case authorization syntax | No authenticated API access |
| AUTH-STORAGE / auth-boundaries | Restart with same PostgreSQL schema and inspect stored credentials; expire a saved token | Account survives restart; password/session stored as hashes; expired token fails |
| HTTP-LIMIT / auth-boundaries | Exceed body limit and 60 requests/minute | HTTP 413 and 429 respectively; health remains available after normal limits reset |
| PAIR-NAME / pairing-lifecycle | Empty, nonstring, or >80 character workstation name; exact 80 boundary | Invalid names rejected; valid boundary accepted |
| PAIR-RACE / pairing-lifecycle | Concurrent approval of one pairing code; padded/lowercase code | Exactly one approval succeeds; code normalization works; code cannot be reused |
| PAIR-ROLES / pairing-lifecycle | Use device credential for account route and account credential for agent route | Credential roles remain separate |
| PAIR-OWNER / pairing-lifecycle | Foreign account attempts revocation; owner revokes twice | Other owner's device remains; owner revocation is idempotent |
| PAIR-EXPIRY / pairing-lifecycle | Restart with expired pending pairing and inspect persistent secret | Expired pairing cannot approve; plaintext token absent |
| WS-AUTH / relay-boundaries | Invalid JSON, input before auth, unknown role/token, swapped credential roles | Close 1008; no forwarding; server remains healthy |
| WS-DEADLINE / relay-boundaries | Silent connection reaches five seconds; separately authenticate successfully then advance time | Unauthenticated socket closes; authenticated socket survives handshake deadline |
| WS-HEARTBEAT / relay-boundaries | Authenticated peer stops answering pings | Dead connection terminates on next heartbeat check |
| WS-LIMIT / relay-boundaries | Payload >1,100,000 bytes; >100 messages in ten seconds | Oversize closes 1009; burst closes 1008 |
| WS-OWNER / relay | Subscribe to another owner's source; stream owner-only media | Cross-account access denied; media delivered only to authorized subscription |
| WS-FORGERY / relay-boundaries | Second workstation sends an acknowledgment using another agent's routing ID | Forgery cannot settle request; original agent's result maps to original client ID |
| WS-DISCONNECT / relay-boundaries | Replace agent while command is pending | Old agent closes; delivery reported unknown; command never replayed |
| WS-VIEWONLY / relay-boundaries | Send input to view-only window and terminal | Rejected before reaching agent |
| WS-PRIVATE / relay-boundaries | Log out one of two subscribed account sessions, then emit media and pending result | Logged-out session receives neither; remaining session continues |
| WS-REVOKE / relay-boundaries | Revoke workstation while input is pending; reconnect with its old token | Agent closes; source withdrawn; pending result unknown; old token rejected |
| ROUTER-TIMEOUT / router-recovery | Advance 30 seconds without agent result; deliver late acknowledgment | Exactly one unknown result; late result ignored |
| ROUTER-CAP / router-recovery | Queue 16 requests, attempt 17th, expire pending requests | Cap enforced; timeout restores capacity |
| ROUTER-CORRELATION / router-recovery | Two clients use same request ID | Each receives only its own result; internal IDs differ |
| ROUTER-BACKPRESSURE / router-recovery | Client buffered amount >=256KB, then >1MB | Drop live image at lower threshold; retain latest cache; close slow socket at upper threshold |
| ROUTER-CACHE / router-recovery | Withdraw source or change window into terminal | Clear incompatible cached media; close unavailable subscription; reject incompatible pointer input |
| ROUTER-SOURCES / router-recovery | Duplicate source IDs, unpublished media, agent attempting client input | Reject invalid routing operations |
| SETTINGS, STARTUP / settings | Invalid port or proxy, missing database directory, occupied port, unusable path, SIGTERM | Readable failure and exit code 1; private directory created; clean exit |
| PROXY / proxy | Many users behind a trusted proxy; forged forwarding headers | Separate limits per real client; forged addresses ignored |
| HTTP-ERROR / errors | Storage failure during a request; malformed requests | Generic 500 with server-side log; no database details or secrets exposed; specific 4xx kept |
| PAIR-ROLLBACK / pairing-rollback | Storage fails during approval | Code stays pending and can be approved later |
| MULTI-SHARE / multi-share | Several sharing processes on one workstation; reconnect, duplicate IDs, cap, revocation | Independent sessions; only the same process is replaced; correct input routing; all closed on revoke |
| CLOSED-* / closed-source | Select or send to a closed, missing or foreign source | Connection stays open; `source.closed` or refused result; identical answers for foreign and missing sources |
| HEARTBEAT / heartbeat | Ping before and after authentication, after logout, in bursts | Answered only for authorized peers and within message limits |
| WS-STORAGE, SHUTDOWN / close-codes, shutdown | Database failure or server stop with live peers | Closed as temporary, never as a rejected credential |
| PROTO-* / protocol-boundaries | Exact minimum/maximum and one-over text, JPEG, frame ID/dimensions, source count, key/modifier, drag/path/duration, coordinate and scroll limits | Accept valid boundaries; reject unsupported types, control characters, nonfinite/out-of-range values |

## Automated agent and desktop cases

| Case / file | Trigger and checks | Required outcome |
| --- | --- | --- |
| CONFIG-ORIGIN / config-integrity | Remote HTTP, credential-bearing URL, path/query/fragment, deceptive localhost name; HTTPS and explicit loopbacks | Unsafe origin rejected; supported origins accepted |
| CONFIG-ATOMIC / config-integrity | Save credentials twice and inspect directory, contents and POSIX modes | Latest credentials load; no temporary files; file 0600, newly created parent 0700 on POSIX |
| CONFIG-RECOVERY / config-integrity | Invalid JSON, null/missing fields, malformed token, insecure saved URL | Clear pairing guidance before connection attempt |
| AGENT-HANDSHAKE / agent-relay | Connect, authenticate, receive ready; send duplicate ready | One source announcement and capture loop; duplicate ready closes without timer leak |
| AGENT-ACCESS / agent-relay | Input before ready, to wrong source, or view-only source | Negative acknowledgment; native input port untouched |
| AGENT-SERIALIZE / agent-relay | Second command arrives while first is unresolved | Reject overlap; acknowledge original once |
| AGENT-ERROR / agent-relay | Source input throws >200 character error, then subsequent input succeeds | Bounded failure; connection remains usable |
| AGENT-REVOKE / agent-relay | Relay closes with 1008 | No reconnect; source closes; signal handlers removed |
| AGENT-CAPTURE / agent-relay | Capture throws after ready | Withdraw source, stop connection, release resources |
| AGENT-CLEANUP / agent-relay | Source cleanup itself throws | Process handlers still removed; failure surfaces |
| AGENT-RECONNECT / agent-relay | Relay restarts after completed or uncertain command | Reauthenticate after one second, then at most every five; republish source/media; never replay command |
| AGENT-HEARTBEAT, AGENT-DEADLINK / agent-heartbeat | Silent link, relay never ready, late input on an abandoned link, Ctrl+C on a dead link | Reconnect automatically; late input never delivered; prompt exit |
| AGENT-BACKPRESSURE / agent-backpressure | Final terminal change occurs while the link is congested | Latest screen delivered once after recovery |
| AGENT-HICCUP / agent-capture-recovery | Temporary capture failures, isolated or continuous | Sharing continues; source withdrawn after 30 consecutive failures |
| PAIR-* / pair | Dropped connections, 429, 5xx, proxy and captive-portal pages, expiry, clock difference | Same code survives interruptions; credential saved once and never printed |
| CAPTURE-STALL, CAPTURE-SLEEP / stall | Helper stops producing images; workstation sleeps for hours | Real stalls reported; waking does not end sharing |
| JPEG-* / jpeg, test_capture.py | Detailed window exceeds the image limit | Lower quality instead of stopping |
| HELPER-* / desktop-worker | Corrupt output, exit, timeout, out-of-order results | Correct correlation; explicit unknown delivery; failures stop input |
| WINDOW-*, TERMINAL-* / share-window, share-terminal | Complete sharing flow with a stand-in portal helper or real tmux | Correct source, media, input and withdrawal; terminal program keeps running |
| X11-* / x11-input | Stand-in X11 tools: focus loss, covered window, moved window, replaced window, clipboard failure | No input to the wrong window; held button released; text never in process arguments |
| TMUX-LOCALE, TMUX-STALL / tmux-environment | C locale, unresponsive or missing tmux | Panes and Unicode intact; temporary failures distinguished |
| CLI / cli | Unknown options, missing or conflicting targets | Readable message, exit code 1 |
| NATIVE-COORDINATES / native-controls | Negative monitor coordinates, normalized edges, NaN/infinite/out-of-range input | Correct selected-window pixel mapping; invalid point never reaches OS |
| NATIVE-RELEASE / native-controls | Mouse-down failure, focus loss, geometry movement/resize during drag | Abort operation; release held mouse button in cleanup |
| NATIVE-FOCUS / native-controls | Window closes or focus changes between text and Enter | Stop unsafe continuation; do not send final Enter elsewhere |
| NATIVE-ORDER / native-controls | Delayed/rejected native text or key completion, focus lost while waiting | Await adapter completion; no premature result, final Enter, or success after failure |
| CLIPBOARD / clipboard | Exact Unicode/whitespace via stdin, nonexistent utility, premature exit, nonresponding process | Literal bytes preserved; no shell evaluation; clear error; hung process killed after five seconds |
| INPUT-* / desktop-input, window-input | Platform primary modifier, legacy interrupt, line-ending normalization, unsupported controls, bounded drag/scroll | Correct platform keys/text and deterministic validation |
| TMUX-IDENTITY / tmux | Replace tmux server/pane after selection | Old identity cannot capture or receive input |
| TMUX-PASTE / tmux | Send Unicode multiline text/tabs without Enter and primary shortcut | Exact bracketed-paste bytes and key bytes; temporary paste buffer removed |
| NATIVE-PIXELS / native-desktop | Capture already running native application | Nonempty JPEG with visible contrast; selected window present in inventory |
| NATIVE-INTERACTION / native-desktop | Click answer, type repeated Unicode/multiline/CJK, replace via primary shortcut, submit multiline text with final Enter, scroll both axes, shortcut, drag/drop | Real fixture DOM/events reflect each action; no silent character loss |
| NATIVE-FRAMES / support/native-share | Real agent and socket; tap using image older than five seconds, image from before resize, unknown image ID | All rejected; answer button remains untouched |
| NATIVE-LIFECYCLE / native-desktop | Close selected app; on Windows maximize then focus | Closed app rejects input; maximized window preserves bounds |
| WAYLAND-CLIPBOARD / test/wayland | Permission denial, UTF-8 transfer, newline/tab preservation, descriptor lifecycle | No paste without permission; exact bytes; owned descriptors/signals cleaned up |
| WAYLAND-INPUT / test/wayland | Failed key/drag, normalized edges and scroll axes | Release modifiers/buttons even on failure; valid portal calls only |
| WAYLAND-NATIVE / Wayland workflow | GNOME selected-window picker, PipeWire image, click, multiline paste+Enter, shortcuts, scroll and drag | Real application changes and capture artifacts; only selected window shared |
| WAYLAND-KDE / Wayland workflow | KDE 5.27 interactive flow returns a monitor instead of one window | Explicitly reject unsupported fallback before media or input |

## Automated client and extension cases

| Case / file | Trigger and checks | Required outcome |
| --- | --- | --- |
| ACCOUNT-REGISTER / web accounts | Invalid registration fields, corrected values, successful registration, reload | Browser validation prevents request; correct payload; session memory only; reload requires sign-in |
| ACCOUNT-ERROR / web accounts | Login 401 then change form mode | Server error visible; controls reenabled; old error cleared |
| ACCOUNT-PAIR / web accounts | Approve workstation; cancel then accept revocation confirmation | Correct authenticated API calls; canceled revoke sends nothing; confirmed revoke refreshes inventory |
| ACCOUNT-LOGOUT / web accounts | Logout request fails | Client returns to sign-in and closes relay anyway; server expiry/revocation remains authoritative |
| WEB/MOBILE-PENDING / relay tests | Two same-turn sends, unknown result, late result from previous source | One in-flight send; only matching request clears it; no automatic retry |
| WEB/MOBILE-SUBSCRIBE / relay tests | Select different source/device; delayed subscription ack or old media arrives | No ready state/media until matching subscription succeeds |
| WEB/MOBILE-CLOSE / relay tests | Source removed, source.closed, or socket disconnects | Clear pixels/output and readiness; disable application input |
| WEB/MOBILE-RECONNECT / relay tests | Temporary close versus 1008 policy close | Retry/resubscribe only for temporary disconnect; no replay; policy closure requires sign-in |
| MOBILE-ACCOUNT / relay | Rotate bearer while old callbacks are queued | Clear previous account state; old socket callbacks cannot change new state |
| WEB/MOBILE-WIRE / decoder tests | Null/array, malformed JSON/schema, wrong version, invalid fields/media/results | Close safely; clear state; protocol failure does not create retry loop |
| WEB/MOBILE-INVENTORY / decoder tests | >32 total sources across different workstations | Valid aggregate accepted; per-agent inbound limit does not incorrectly cap account inventory |
| WEB-CONTROLS / controls | Click, application wheel scroll, drag, multiline send with Enter off, combined shortcut, preview pan mode | Correct bounded messages; pan mode sends no application click |
| WEB-TOUCH / relay-resilience | Actual Chromium touchscreen tap at phone viewport; explicit context click | One normalized left pointer per tap; right button only when requested |
| WEB-DRAG / relay-resilience | Leave image during gesture; new frame arrives during drag | Cancel outside gesture; retained drag-start frame reference |
| MOBILE-GESTURES / relay | Scroll and drag with newer frame available; invalid coordinate | Correct frame IDs; invalid input rejected by hook |
| WEB/MOBILE-HEARTBEAT, DEADLINK, HANDSHAKE / heartbeat | Network change leaves a dead socket; relay never becomes ready | Window pictures cleared and text kept; reconnect and resubscribe within a minute; no replay |
| WEB/MOBILE-WEAK / weak-network | Only what is new arrives; connection or computer gone for a while; changes to another screen | Same content as sent in full; everything stays readable and the draft kept; only what is new is asked for; nothing sent meanwhile |
| DICTATION / web and Android dictation | Connection or computer gone while someone speaks, refused microphone, leaving the app, five minutes | Every piece counted once; text lands in the composer and is never sent by itself; microphone released |
| TERMINAL-*, MOBILE-UNDELIVERED / terminal, undelivered | Refused or uncertain message, disconnect, switching sessions | Text returns to the composer, never resent or carried into another session |
| API-FAILURE, API-REVOKE / web api-failures | Proxy pages, offline, timeout, failed removal | Readable reason; workstation stays listed when removal fails |
| SHORTCUT-*, WINDOW-ZOOM / web shortcuts | Every quick action, custom modifiers, maximum zoom | Supported keys only; correct application position |
| SCREEN-* / Android screens | Real screens rendered with stand-in native primitives | Sign-in, restore, sign-out, sessions, composer, keys, shortcuts and gestures behave correctly |
| SIGNOUT / Android sign-out | Locked storage, offline, hung server | Signed out only if the credential is erased or revoked |
| API-ORIGIN / Android api | Production HTTP, URL credentials/path/query/hash, development emulator loopback | Strict origin validation; public HTTP denied; explicit dev loopback supported |
| API-HTTP / Android api | GET, Unicode JSON POST, 204, 401/403/429/500/503, dropped POST response | Correct method/headers/body; preserve status; no retry of uncertain POST |
| SESSION-* / Android session | Empty/corrupt store, invalid saved origin/token, 401, offline/503/429, keystore read/delete failure | Validate before networking; remove invalid/rejected credentials; retain valid session on transient failures; startup completes |
| SESSION-IDENTITY / Android session | Server returns updated account identity | Restored user comes from authenticated response |
| EXT-GUIDANCE, EXT-MULTI / VS Code commands | No tmux session; several shares | Specific guidance; one named terminal per session |
| EXT-REGISTER / VS Code commands | Activate/dispose extension | Both commands register and dispose correctly |
| EXT-WINDOW / VS Code commands | Valid native/portal ID, access choice, selection/access cancellation | Exact CLI arguments with explicit opt-in; cancel launches nothing |
| EXT-INJECTION / VS Code commands | Shell fragments or malformed window/pane IDs | Reject before terminal command construction |
| EXT-TMUX / VS Code commands | Existing panes, unsafe display title, canceled/empty list, exec failure | Use pane ID only; no shell title injection; actionable guidance on failure |
| BUILD / CI | Build all packages, Android export, VSIX package | Typechecks pass; usable generated artifacts; CI failure stops the job |

## Real environment acceptance cases — manual / pending

For every case record the five commit SHAs, OS/build and scaling, editor/app/version, phone model/API level, portal backend/version, network profile, observed behavior, logs, and screenshot/video. Use test accounts and disposable applications. Mark **pass**, **fail** with a defect link, or **blocked** with the reason. An unexecuted row stays pending.

Baseline: HTTPS relay, browser account A and separate account B, two paired workstations, an Android device signed into A, one read-only and one interactive application window, a live tmux pane, and visible nonselected windows to detect unintended input. Native Windows/macOS/X11 fixture CI is established; the following variations extend that coverage.

| ID | Setup and steps | Expected acceptance result |
| --- | --- | --- |
| E2E-01 | Fresh browser registration → pair CLI → sign in Android → choose running editor → answer a real assistant choice | Same account sees selected output; answer reaches intended application once; assistant's normal response visible |
| E2E-02 | Repeat with Codex, Copilot, Claude Code and Antigravity/editor windows using their normal UI | Window sharing independent of assistant vendor; document app-specific paste/shortcut behavior |
| E2E-03 | Share terminal instead of editor; send multiline follow-up and Ctrl+C | Exact terminal text; interruption only selected pane; no new assistant session created |
| E2E-04 | Two phones and browser observe same source; send concurrent commands | Request results isolated; busy/unknown outcomes understandable; no replay or mixed recipients |
| E2E-05 | Open same-named source on two workstations; switch rapidly during output | Device identity unambiguous; correct machine alone receives input |
| E2E-06 | Remove and readd selected source while clients remain connected | Old pixels disappear; explicit valid resubscription restores media; old pending actions not reapplied |
| E2E-07 | Stop CLI sharing while assistant keeps running | Remote media/input stops; underlying app/assistant continues |
| E2E-08 | Sign in as B and attempt A's device/source identifiers over HTTP and WSS | No A inventory, pixels, text, input access or acknowledgment details |
| AND-01 | Install a real development/release build on minimum supported Android API and current API | Launch, login, secure-store persistence and workspace UI work on both; record exact supported API from native build |
| AND-02 | Rotate phone while output and a draft are present; open/close keyboard repeatedly | Usable layout; no duplicate send; document whether unsent draft survives |
| AND-03 | Tap, long-press right-click, pan/zoom, explicit drag mode, both scroll axes | Intended action reaches selected window; preview panning never manipulates app |
| AND-04 | Compose emoji, accents, CJK, RTL and multiline text with Gboard and another IME | Submitted bytes/line breaks preserved; no unexpected Enter submission |
| AND-05 | Background app for 1, 10 and 60 minutes; lock/unlock phone and return | Visible reconnect/auth state; stale pixels not treated as live; no command replay |
| AND-06 | Start offline with valid saved session, then restore connectivity | Credentials retained; reconnect works without forced re-pairing/login |
| AND-07 | Start with revoked/expired saved token and with temporarily locked keystore | Rejected session cleared; keystore read failure does not erase valid data |
| AND-08 | Kill app during a pending command, restart and select source | No replay; inspect application to establish uncertain delivery |
| AND-09 | Force storage-full/secure-store write failure during login/logout | Recoverable error shown; never pretend credentials were saved or removed when write failed; file defect if current UI is insufficient |
| AND-10 | Uninstall/reinstall, restore backup, and upgrade an installed build | Verify documented token persistence/backup behavior; never expose plaintext credentials in general app storage |
| AND-11 | TalkBack, large font, landscape, small screen, high contrast | Sign-in, source choice, delivery state and input controls remain reachable/labeled |
| AND-12 | Validate APK signing, install/update, download checksum and website link | Pending release/distribution feature; never substitute a JS export for an installable APK |
| IDE-01 | Install generated VSIX in clean real VS Code and run both commands | Commands discoverable; terminal starts paired CLI with chosen existing target |
| IDE-02 | Deny/cancel each picker, remove agent binary, stop tmux, corrupt pane list | No unwanted sharing; guidance names missing prerequisite |
| IDE-03 | Run extension through Remote SSH and WSL | Agent/display on intended host; no accidental local window control |
| IDE-04 | Reload/deactivate extension while sharing terminal exists | No duplicate registrations; sharing lifecycle and stop instructions clear |
| DESK-01 | Windows standard user, elevated target/UAC secure desktop | Unsupported privilege/secure-desktop interaction fails clearly; no bypass or wrong-window input |
| DESK-02 | macOS deny Accessibility and Screen Recording independently, then grant/restart | Capture/input obey permissions; actionable recovery; no blank frame presented as success |
| DESK-03 | Move target between monitors at 100/150/200% scaling and negative origins | Normalized edge/corner taps land inside selected target; stale geometry rejected |
| DESK-04 | Minimize, restore, maximize, resize and move target while sharing | Correct pixels or explicit stopped state; stale coordinates do not hit another app |
| DESK-05 | Modal dialog covers target, another app steals focus, local user moves pointer during drag | Unsafe input aborted; held buttons/modifiers released; nonselected window not changed |
| DESK-06 | Close/reopen same app and deliberately reuse a window/pane identifier | New application instance requires fresh selection; old identity rejected |
| DESK-07 | Lock/sleep workstation, wake, switch desktop/session/user | No input to lock screen or different user session; explicit reconnect/reselect if needed |
| DESK-08 | Disconnect capture helper, GPU reset, capture permission revoked mid-session | Source withdrawn; clients clear media; helper exits and resources released |
| DESK-09 | Paste into editor chat, terminal emulator, rich-text field, password field | Document application semantics; no unwanted submission; X11/Wayland clipboard replacement disclosed |
| DESK-10 | Remove xclip/xdotool/Python/portal/GStreamer runtime one at a time | Actionable dependency error; no input reported successful without delivery |
| DESK-11 | Repeat text near 8,000 chars and drag/scroll maximum bounds in real apps | No truncation, stuck keys or unbounded input; uncertain delivery never automatically retried |
| DESK-12 | macOS keyboard layouts and Windows non-US layout/IME; dead keys and compose | Unicode preserved; shortcuts map as documented; record app/layout exceptions |
| WAY-01 | Cancel portal picker; deny pointer, keyboard or clipboard independently | No unauthorized media/input; clear permission failure |
| WAY-02 | Close portal session while stream/input is active | Sharing stops; input session and clipboard resources released |
| WAY-03 | GNOME resize/move selected app while PipeWire buffer dimensions remain fixed | Old coordinate mapping must be rejected or explicitly updated; this variation remains unverified and is a release gate |
| WAY-04 | GNOME fractional scaling, multiple monitors and selected-window border | Correct logical-coordinate mapping; no monitor-wide capture |
| WAY-05 | Test newer KDE, wlroots and additional portal backends | Claim support only after selected-window and permission checks pass; monitor fallback remains rejected |
| NET-01 | Wi-Fi→cellular→Wi-Fi with output and pending input | Reconnect/resubscribe; no replay; current delivery status visible |
| NET-02 | 500ms RTT, 5% packet loss, 256kbps link and burst outage | Bounded memory/backpressure; commands resolve success/failure/unknown; no duplicate action |
| NET-03 | Drop connection immediately before/after OS applies input and before result reaches phone | User told delivery unknown; automatic retransmission absent |
| NET-04 | TLS expired/untrusted certificate, wrong host, blocked upgrade, reverse proxy idle timeout | Connection fails clearly; no HTTP downgrade or token in URL |
| NET-05 | Revoke workstation or log out account during active output and queued result | No further private output/input after authorization loss; other sessions unaffected |
| NET-06 | Device offline for hours; expire seven-day account token; restart relay | Account session reauthentication required as appropriate; valid workstation credential persists; explicit sharing required after process exit |
| OPS-01 | Back up PostgreSQL with pg_dump or provider snapshots, restore into separate host and verify test account/device | Consistent account/device data; restored revocations/expiries honored; backup access restricted |
| OPS-02 | Read-only/full database disk, permission failure, corrupt database and port collision at startup | Process fails visibly or request returns controlled error; no false successful registration/pairing |
| OPS-03 | Kill/restart server with active sockets and pending requests | Clients reconnect without replay; durable accounts/devices remain; transient snapshots not promised durable |
| OPS-04 | Six-hour then 24-hour soak with idle and active source/device churn | No crash/stuck input; record RSS/CPU/FDs/reconnects/latency; no monotonically growing retained resources |
| OPS-05 | Establish target concurrent agents/subscribers and load at 1×, 2× and burst | Record throughput, p95 latency and resource ceilings; fail on cross-account leaks, lost controls or unbounded queue growth; set product capacity from evidence |
| OPS-06 | Inspect logs, traces, process arguments, crash reports and deployment artifacts | No passwords/account/device tokens; traces containing test media handled as private artifacts |
| OPS-07 | Clean installs on supported platforms from lockfiles, network loss during install and disabled package scripts | Reproducible install or clear prerequisite/runtime recovery; no reliance on developer-local packages |
| OPS-08 | Confirm reverse proxy origin/CORS, HTTPS/WSS and deployment credentials | Authorized origins work; invalid origins do not obtain authenticated browser data; secrets outside source control |

## Release decision and evidence

Every automated job must pass on the exact proposed revision. A skipped platform check is not a pass. Run the high-risk manual cases for the supported release matrix: end-to-end phone workflows, Android lifecycle and secure storage, real extension host, permission denial, scaled displays, target-app paste/shortcut semantics, Wayland geometry changes, and disconnect during input. Known unsupported backends must remain explicitly unsupported.

Use a release evidence record:

```text
Case IDs:
Date / tester:
Five repository SHAs:
OS / desktop / scaling / portal versions:
Phone / API / app build:
Editor / assistant / version:
Network profile:
Result: pass | fail | blocked
Observed output and intended application effect:
Evidence paths / CI URLs:
Defects and follow-up owner:
```

Automated runs in this change use disposable accounts, databases, sockets, tmux servers, profiles and native fixture windows. CI artifacts capture fixture pixels and diagnostics. Do not upload personal workstation screenshots or production bearer tokens as test evidence.
