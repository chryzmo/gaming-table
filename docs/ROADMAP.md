# Roadmap and release gates

Implement in vertical slices. Keep each milestone runnable and tested. Do not interpret the sequence as permission to expand scope.

| Milestone | Deliverable | Evidence |
|---|---|---|
| M0 | Repo, Go/React build, Compose dev environment, CI | Clean checkout builds and checks run |
| M1 | CLI DM administration, authentication, campaigns, shared invites, waiting room | Integration tests for isolation, revocation and guest onboarding |
| M2 | LiveKit voice/video and conversation mode | Real five-person call across networks; camera/mic controls and reconnect |
| UI | Visual design foundation (D38): theme, preparation page, full-screen table, join flow | Updated unit and browser tests; maintainer review of the running app |
| M3 | Uploads, tabletop, token placement and final drag synchronization | Multi-browser E2E and permission tests |
| M4 | Rectangular visibility and static presentation | Recipient-filtered state tests; uninterrupted audio during transitions |
| M5 | Persistent scene and asset libraries, offline preparation | Restart and migration tests; reusable assets |
| M6 | Generic dice tray and expressions | Parser bounds, audience and history tests |
| M7 | Production Compose, multiarch, backup/restore, documentation and release validation | Fresh install, restore drill, browser matrix and four-hour call |

Prioritize real media connectivity early. Do not wait until M7 to discover NAT/TURN issues. No time estimate is a release commitment.

## Release validation order

The core tabletop is implemented. M7 release validation is in progress; M2's real-network call is still outstanding. Book the five participants now while preparing the build and test host. Work through this sequence before tagging the first public release:

1. **Prepare the validation build.** The deployment feedback landed in PR #36. Include the follow-up scene-preparation test fix, run `make check` or the equivalent CI checks, and record the `main` commit to use for validation.
2. **Rehearse installation and recovery.** On a clean host, follow the [remote install guide](REMOTE-INSTALL.md) as written. Verify HTTPS and a call from a separate network; run the [relay-only check](M2-NETWORK-TEST.md#turn-only-automated-check). Back up a populated test campaign, restore it on a fresh installation, and verify accounts, invitations, scene state and uploaded assets. Exercise an upgrade and CLI password reset. Run the Compose stack on both AMD64 and ARM64; a build alone is not runtime evidence.
3. **Validate real play.** Use the [M2 call checklist](M2-NETWORK-TEST.md) with one DM and four accountless guests across distinct networks. Verify admission, independent mic/camera and display controls, real media recovery, invitation revocation and guest removal. Use the short call to find blockers before the separate four-hour voice/video playtest. Record browser and device coverage, including Chrome, Firefox, Edge, Safari and a representative tablet; schedule follow-up checks for anything the group can't cover. Record interruptions and recovery in the four-hour run. Decide whether TURN over TLS on port 443 is needed for release (D29); don't claim support for HTTPS-only networks while it is unavailable.
4. **Close the audits.** Review negative HTTP, WebSocket and media authorization evidence against the release build. Audit configuration and runtime dependencies for mandatory paid services, telemetry or third-party accounts. Review all bundled artwork and its redistribution and commercial-use rights against the [asset manifest](DEPENDENCIES.md#asset-manifest). These reviews can start while the playtest is being arranged.
5. **Close the release gates.** Settle the public name (D1), record evidence for every criterion below, and update the install guide and release notes with verified platform support and known limitations. Keep the pre-release status until all mandatory evidence is recorded. Tag or publish only with maintainer approval.

## Approved MVP acceptance criteria
All criteria below are mandatory. Record evidence (commit, test command/result, environment, date and known limitations) before checking each item.

- [ ] A new administrator can deploy the application using the documented Docker Compose instructions. (Manual clean-host install.) *Partial (M2 slice 4): remote install guide (`docs/REMOTE-INSTALL.md`) with HTTPS and TURN, verified on a development machine; clean-host install pending (M2 network test, M7). M7 hardening, 2026-12-09: images pinned by digest, Dependabot, backup, restore and upgrade instructions in the guide (D51); commands checked on throwaway volumes, restore drill pending.*
- [x] A DM can create and manage multiple private campaigns. (E2E and isolation tests.) *Evidence: M1 below.*
- [ ] Four guests can join using a shared invitation without creating accounts. (Multi-browser E2E.) *Partial (M1): joining, waiting room and admission demonstrated with four guest browsers. M2 slice 3: admitted guests join the voice/video call (multi-browser E2E with a real LiveKit, two guests).*
- [ ] Five participants can maintain a four-hour voice and video session. (Real media soak test, record interruptions and recovery.)
- [ ] Participants can independently control microphones, cameras and local display modes. (Real media and E2E.) *Partial (M2 slice 3): microphone and camera controls in multi-browser E2E with a real LiveKit; real-network test pending. M3 slice 2: each participant opens, closes, pans and zooms the shared map independently (multi-browser E2E).*
- [x] The DM can upload maps, images and custom tokens. (E2E plus malformed upload tests.) *Evidence: M3 slices 1 and 3, 2026-12-08: `web/e2e/library.spec.ts` (upload, metadata removal, SVG refused, cross-DM and anonymous access) and `web/e2e/tokens.spec.ts` (an uploaded map used as a scene); malformed and adversarial images in `internal/asset/image_test.go` and `asset_test.go`, including a fuzz target (30 s, 775k inputs, no failures). Chromium only.*
- [x] The DM can prepare and save multiple scenes before a session. (E2E.) *Evidence: M5 slice 1, 2026-12-09: `web/e2e/prepare.spec.ts` (with no session, the DM prepares two scenes with tokens and a visible area from the campaign page, leaves, reopens one from the campaign's scene list and shows it; after starting the session at the table a player sees that scene with its token and clipping, and the DM keeps editing both scenes from the campaign page during the session, while the player never receives the other scene); `internal/session/scenes_test.go` (what is shown before a session survives the DM disconnecting). Scenes were first prepared from the table in M3 slice 2. Chromium only; other browsers in M7.*
- [x] Players can move visible tokens and see synchronized final positions. (Multi-client E2E.) *Evidence: M3 slice 3, 2026-12-08: `web/e2e/tokens.spec.ts` (DM and two players in separate browsers: mouse drag and keyboard moves reach everyone, hidden tokens absent from players' pages, positions recovered after a reload); `internal/session/tokens_test.go` (hidden-token filtering, image access, invalid and concurrent moves, persistence). Chromium only; other browsers in M7.*
- [x] The DM can resize and reposition a rectangular visibility window. (E2E and filtering tests.) *Evidence: M4 slices 1–2, 2026-12-09: `web/e2e/visibility.spec.ts` (DM and a player in separate browsers: the DM creates, moves by keyboard and resizes by mouse the area; the player's map is clipped to it, tokens outside never reach the player's page, the player cannot push a token past its edge, revealing the whole map and a reload behave); `internal/session/visibility_test.go` (what players receive, fetch and may move; authorization). Chromium only; other browsers in M7.*
- [x] The DM can present a static image without interrupting audio. (Real media test.) *Evidence: M4 slice 3, 2026-12-09: `web/e2e/presentation.spec.ts` (a DM and a player through a real LiveKit: conversation → shared map → presented image → the player closing and reopening it → back to the map → conversation; incoming audio on both sides never paused for 1 s, with the same audio tracks, peer connections and `<audio>` elements throughout); `internal/session/presentation_test.go` (who may present, what guests receive and fetch). Chromium only; other browsers in M7.*
- [x] Participants can roll generic dice expressions and see authorized results. (Unit and multi-client integration.) *Evidence: M6, 2026-12-09: `internal/dice` (parser bounds and malformed input, keep-highest/lowest, uniformity, fuzzing); `internal/session/dice_test.go` (each audience reaches exactly its recipients across connections, history on reconnect, limits); `web/e2e/dice.spec.ts` (a DM and two players in separate browsers). Chromium only; other browsers in M7.*
- [ ] Campaign state survives application restarts. (Integration and restore drill.) *Partial (M5 slice 3, 2026-12-09): `cmd/gaming-table/restart_test.go` restarts the real server twice on the same data directory: campaigns, scenes, visible areas, tokens of every kind, images (byte for byte), the invitation and players are kept, DMs and players stay signed in, a live session then runs on the restored data, and a token moved during it keeps its position; `internal/storage/upgrade_test.go` upgrades a database from every earlier schema version without losing or changing a row. Restore drill pending (M7).*
- [x] Disconnected participants can reconnect and recover current state. (Network interruption tests.) *Evidence: M7 slice 1, 2026-12-09: `web/e2e/reconnect.spec.ts` (a DM and a player each reach the server through a TCP relay the test cuts, dropping connections without a close frame and refusing new ones: while the player is cut off the DM moves a token, narrows the visible area, presents an image and rolls public and private dice; back online the player sees all of it and nothing hidden, the DM lists them again and the call works; then the DM is cut off, the session stays live, the player is told and keeps moving tokens and rolling, and the DM recovers it all; repeated 3 times); `internal/session/reconnect_test.go` (abrupt disconnects of a player and of the DM; a peer that stops answering pings is dropped promptly, checked to fail without the fix). Losing the media path itself (the LiveKit client reconnecting after a real network loss) is not simulated: manual check on a real network (D50). Chromium only; other browsers in M7.*
- [ ] Guests cannot access other campaigns or unpublished assets. (Negative HTTP, WebSocket and media authorization tests.) *Partial: HTTP and WebSocket campaign isolation tested (M1); media tokens and LiveKit-side enforcement tested (M2 slice 1); assets: DM-only library access tested (M3 slice 1); guests fetch only the map shared in a live session, losing access when sharing stops, the session ends or they are removed (M3 slice 2, HTTP and multi-browser tests); hidden tokens and their images never reach guests (M3 slice 3), nor tokens outside the visibility window (M4 slice 1); guests fetch a presented image only while it is presented, and never another DM's image (M4 slice 3); dice rolls reach only their audience, with no trace of others' private rolls, not even in snapshot revisions (M6).*
- [ ] No mandatory paid services, telemetry or external accounts are required. (Configuration/dependency audit and self-hosted deployment.)
- [ ] Bundled artwork has documented redistribution and commercial-use rights. (Asset manifest audit.) *Partial (M3 slice 4, 2026-12-08): the twelve starter token silhouettes are original CC0 work (D44), listed with the favicon in the asset manifest in [DEPENDENCIES.md](DEPENDENCIES.md); `internal/tabletop/tokens_test.go` and `web/src/tokens.test.ts` keep the bundled files and the server's and client's lists in step, and keep the files inert. Final audit of everything bundled at release (M7).*

## Additional engineering validation
Design for eight participants and six-hour sessions; the approved release gate is five participants for four hours. Check Chrome, Firefox, Edge, Safari and representative tablets; phones best effort. Validate AMD64 and ARM64 images, upgrades, CLI password reset, invitation revocation, guest removal and backup restore. Record actual results; do not claim untested platform support. Test concurrent token moves, stale revisions, invalid coordinates, private dice and hidden token leakage. Document active-map clipping limitation prominently.

## Deployment feedback regression checks

2026-12-09, uncommitted changes, Linux amd64: `go vet ./...` and
`go test -race ./...` passed. Frontend lint, formatting, production build, and
92 Vitest tests passed. All 29 Chromium Playwright tests passed with a local
LiveKit v1.13.11. `library.spec.ts` checks that a first-page PDF import yields
an image usable in the live scene picker and doesn't close the application
WebSocket. `presentation.spec.ts` checks that the Library view keeps the same
incoming audio tracks, elements and peer connections with no pause of 1 s or
longer. `invitations.spec.ts` checks reload, replacement and revocation;
`dice.spec.ts` checks personal highlighting and unchanged roll audiences.
This is local browser evidence only, not external network or release validation.

2026-12-11, `0e10df7` plus a local test edit, Linux amd64: `npx --no-install playwright test e2e/prepare.spec.ts --repeat-each=3 --workers=1` passed all three Chromium runs with a native local LiveKit v1.13.11 server. The DM's camera and microphone are off in this test; it checks scene preparation and synchronization, not media recovery.

## Milestone evidence

### M0: Project foundation (2026-12-04)
- **Commit:** none yet; uncommitted working tree on `main` (the repository had no commits).
- **Environment:** WSL2 Ubuntu (x86_64), Go 1.27.4, Node 22.23.1, Docker 29.9.3 / Compose 5.8.0, golangci-lint 2.15.0, Playwright Chromium 159.
- **Clean checkout:** copied exactly the non-ignored files into an empty directory and ran `make setup && make check`. Exit 0: gofmt, go vet and golangci-lint (0 issues); Prettier, ESLint, tsc; `go test -race` (4 packages pass); Vitest (4 pass); production build; Playwright (4 pass against the real Go server).
- **Containers:** from the clean copy, `docker compose up --build --wait` reported healthy; `/api/health` returned `{"status":"ok"}` and `/` served the UI. A multi-platform `buildx` build for linux/amd64 and linux/arm64 succeeded, and the arm64 image contains a static aarch64 binary. The arm64 image was **not executed** (no emulator or ARM host).
- **Other checks:** actionlint found no problems in the CI workflow; `redocly lint` found `api/openapi.yaml` valid (2 accepted warnings).
- **CI on GitHub:** commit `3bf7b93` pushed to `main`. GitHub Actions run 47421501507 passed all four jobs (Go, frontend, Playwright E2E, amd64+arm64 image build with Compose smoke test).
- **Status:** M0 evidence complete. Known limitations: the arm64 image has been built but not executed, and only Chromium is covered by E2E.

### M1: Accounts, campaigns, invitations, waiting room (2026-12-07)
- **Delivered in five slices:** PR #2 (DM accounts, CLI, sign-in), #3 (campaigns), #4 (invitations and guest identity), #5 (WebSocket and live waiting room) and #6 (acceptance tests and this evidence). Each PR passed all five CI jobs before merge. Design records: D19–D27 in [DECISIONS.md](DECISIONS.md).
- **Environment:** WSL2 Ubuntu (x86_64), Go 1.27.4, Node 22.23.1, Docker 29.9.3 / Compose 5.8.0, golangci-lint 2.15.0, Playwright 1.65.2 (Chromium).
- **Automated checks:** `make check` exit 0 on branch `m1/acceptance`:
  - gitleaks: no leaks;
  - golangci-lint: 0 issues;
  - `go test -race`: 11 packages;
  - Vitest: 33 tests;
  - hook tests: 20;
  - production build;
  - Playwright: 16 tests against the real server.
- **Evidence for "integration tests for isolation, revocation and guest onboarding":**
  - **Guest onboarding:**
    - `e2e/m1-acceptance.spec.ts`: four separate browser profiles join through one shared link with display names only, wait, and are admitted together when the DM starts. Returning guests are recognized.
    - `e2e/waiting-room.spec.ts`: late arrivals are admitted directly, the session survives a DM reload, and ending it returns guests to the waiting room.
    - `internal/guest`, and `internal/session` over real WebSockets.
  - **Isolation:**
    - Go tests in `internal/campaign`, `internal/guest` and `internal/session` cover other DMs and anonymous callers, and guest credentials replayed or renamed across campaigns. A refused request gets the same 404 as a resource that doesn't exist.
    - The full-stack tests `cmd/gaming-table/isolation_test.go` and `guest_flow_test.go` repeat this against the real server.
    - Cross-origin WebSocket handshakes are refused.
    - In the browser, `e2e/m1-acceptance.spec.ts` checks that another DM and a guest of another campaign can't reach the campaign by page, REST or WebSocket.
  - **Revocation:**
    - Revoked and replaced links refuse newcomers without revealing the campaign, while existing guests keep access (D20).
    - Removing a guest revokes their credential, including a copied cookie, and closes their live connections (4001).
    - Deleting a campaign disconnects everyone (4002).
    - A DM who signs out, is disabled or has their password reset loses access, and live commands are refused (4003).
    - Covered in Go tests and in `e2e/invitations.spec.ts`, `waiting-room.spec.ts` and `m1-acceptance.spec.ts`.
  - **CLI administration:** `cmd/gaming-table/dm_test.go` covers create, list, disable, enable and reset-password, using stdin and a no-echo prompt.
- **Docker Compose:** with a throwaway project (`docker compose -p gt-e2e up --build --wait`, port 8099):
  - Created the DM accounts with `docker compose exec app /app/gaming-table dm create`.
  - Ran the whole Playwright suite against the container (`GT_E2E_BASE_URL=http://127.0.0.1:8099`): 16 passed.
  - After `docker compose restart app`: campaigns (9/9), the DM session, the guest identity and the active invitation all persisted.
  - `dm reset-password` signed the DM out immediately.
  - The container log contained no errors and no invitation secret.
- **Upgrades:**
  - Databases created by the previous release's binary were migrated by the next one and kept their data: slice 1 → 2, and `main` → slice 3. Slices 4 and 5 add no migrations.
  - CI builds amd64 and arm64 images for every PR.
- **Status:** M1 evidence complete. Known limitations:
  - E2E covers Chromium only.
  - The arm64 image is built but not executed.
  - Throttling uses the direct peer address (no trusted-proxy support until M7).
  - Live session state is in memory, so a restart ends live sessions by design.
  - A DM disabled from the CLI keeps an already open live panel until their next command.

### M3: Tabletop (2026-12-08)
- **Delivered in four slices:**
  - PR #13: the image library, with metadata removed from uploads;
  - PR #14: scenes and the shared battle map;
  - PR #15: tokens, with synchronised moves;
  - branch `m3/starter-tokens`: the bundled starter tokens and this evidence.

  Design records: D39–D42 and D44 in [DECISIONS.md](DECISIONS.md).
- **Environment:** native Windows 11 with Git Bash (D43), Go 1.27.0, Node 24.22.3, Docker Desktop 29.10.1 (Linux engine), golangci-lint 2.15.0, Playwright Chromium. Slices 1–3 were developed on WSL2 Ubuntu; CI runs on Linux for every PR.
- **Exit criteria: multi-browser E2E and permission tests.**
  - **Uploads:**
    - `e2e/library.spec.ts`: upload, metadata removal, SVG refused, and no access by another DM or an anonymous visitor.
    - `internal/asset`: malformed and adversarial images, including a fuzz target.
  - **Shared map:**
    - `e2e/battle-map.spec.ts`: the DM shows a map, and each player opens, pans and zooms it independently.
    - `internal/session/scenes_test.go`: guests fetch only the map shared in a live session. They lose access when sharing stops, the session ends or they are removed.
  - **Token placement and final drag synchronisation:**
    - `e2e/tokens.spec.ts`: a DM and two players in separate browsers. A mouse drag and keyboard moves reach everyone, and positions survive a reload. Hidden tokens, including their names and art, are absent from the players' pages. Starter art is drawn from the bundled silhouette.
    - `internal/session/tokens_test.go`: invalid and concurrent moves, hidden-token filtering, token images, starter-art validation, and the art players receive.
  - **Isolation:** other DMs, anonymous callers and guests of other campaigns are refused across HTTP and WebSocket, in the Go tests and E2E listed above and those from M1.
- **Automated checks:** `make check` exited 0 on branch `m3/starter-tokens` on 2026-12-08; see the PR for the counts.
- **Upgrade:** a database created by `main` (PR #15), holding a plain token and a hidden token with an image, was opened by this branch's binary:
  - migration 0007 applied;
  - both tokens kept every field and gained `"art": null`;
  - the DM's session survived;
  - a starter-art token could then be created.
- **Status:** M3's exit criteria are demonstrated. Known limitations:
  - E2E covers Chromium only; other browsers in M7.
  - Scenes can be prepared before a session only from the table; a preparation view outside it is M5.
  - A token's picture (starter art or image) can't be changed after creation; delete the token and add a new one.
  - Client-side map clipping is visual only, and the visibility rectangle is M4.

### M4: Visibility and presentation (2026-12-09)
- **Delivered in three slices:**
  - PR #19: the visibility window on the server (migration 0008, REST and WebSocket, recipient filtering);
  - PR #20: the visibility window in the DM's and players' map;
  - branch `m4/presentation`: presenting an image, the audio continuity test and this evidence.

  Design records: D45 and D46 in [DECISIONS.md](DECISIONS.md).
- **Environment:** as M3 (native Windows 11, Docker Desktop for LiveKit); CI runs on Linux for every PR.
- **Exit criteria:**
  - **Recipient-filtered state tests:**
    - `internal/session/visibility_test.go`: players receive, fetch the images of and move only tokens inside the window; moving the window hides what it no longer covers; who may set it, over REST and WebSocket.
    - `internal/session/presentation_test.go`: waiting guests learn nothing of a presentation; admitted guests get its image ID and size but not its library name, and may fetch only that image while it is presented; another DM's image or a guest of another campaign is refused; stopping, deleting the image and ending the session end it.
    - `web/e2e/visibility.spec.ts`: a token outside the window is absent from the player's page.
  - **Uninterrupted audio during transitions:** `web/e2e/presentation.spec.ts`, through a real LiveKit (see the criterion above). The check was confirmed to fail when the DM's microphone is muted for 2.5 s partway through.
- **Automated checks:** see each PR. Locally on Windows, `tokens.spec.ts` can time out when it runs alongside the four-guest test, also on `main`; it passes alone and on CI (PR #20).
- **Upgrade:** a database created by `main` before migration 0008 was opened by PR #19's binary: the existing scene read as `visibility: null` and could be windowed and revealed again.
- **Status:** M4's exit criteria are demonstrated. Known limitations:
  - E2E covers Chromium only; other browsers in M7.
  - The visibility window hides tokens; the map image is only clipped visually, and players receive all of it (D45).
  - A presented image is not stored: a server restart, which ends live sessions, ends it too.

### M5: Scene and asset libraries, offline preparation (2026-12-09)
- **Delivered in three slices:**
  - PR #23: preparing scenes from the campaign page, and keeping a scene or image shown before the session while the DM moves between pages;
  - PR #24: where each library image is used, and naming those scenes when deleting one in use;
  - branch `m5/restart-migrations`: the restart and upgrade tests and this evidence.

  Design records: D47 and D48 in [DECISIONS.md](DECISIONS.md).
- **Environment:** as M4 (native Windows 11, Docker Desktop for LiveKit); CI runs on Linux for every PR.
- **Exit criteria:**
  - **Restart test:** `cmd/gaming-table/restart_test.go` runs the real server on a data directory and prepares:
    - two images;
    - a campaign with an invitation and a player;
    - a scene with a visible area and four tokens (an image, a plain one, a hidden one, and starter art outside the area);
    - a second scene.

    After restarting on the same directory:
    - every REST view of that data reads the same, and the images are byte for byte identical;
    - the DM's and the player's sign-ins still work, and the invitation still admits a new player.

    A live session then runs: the player receives only the two tokens they may see, fetches the map, and moves a token. After a second restart the move is kept and the session has ended.
  - **Migration test:** `internal/storage/upgrade_test.go` builds a database release by release up to each earlier schema version (0001–0007), storing sample rows each could hold, then upgrades it:
    - the schema matches a new database;
    - every earlier row keeps every value, and added columns start empty;
    - rows of the newer versions can then be stored.

    Each migration must bring sample rows, so later ones are covered too. The test was confirmed to fail on a migration that rewrites stored names.
  - **Reusable assets:**
    - `internal/session/reuse_test.go`: one map in several scenes and campaigns shares no tokens or visible area; the library lists every use, and deleting a used image is refused, naming them; another DM learns nothing.
    - `web/e2e/reuse.spec.ts`: the same through the browser.
  - **Offline preparation:** `web/e2e/prepare.spec.ts` (see the criterion above).
- **Automated checks:** see each PR.
- **Upgrade:** M5 adds no migration; the migration test covers upgrades from every earlier version.
- **Status:** M5's exit criteria are demonstrated. Known limitations:
  - E2E covers Chromium only; other browsers in M7.
  - A scene or image shown before the session is held in memory: a server restart forgets it, as it ends live sessions.
  - Backup and restore are documented only as a volume copy in the remote install guide; the restore drill is M7.
  - Duplicating a scene is not offered.

### M6: Dice (2026-12-09)
- **Delivered in three slices:**
  - PR #26: dice on the server (parser, rolls, audiences, history);
  - PR #27: the dice tray for the DM and players;
  - branch `m6/evidence`: this evidence.

  Design record: D49 in [DECISIONS.md](DECISIONS.md).
- **Environment:** as M4 (native Windows 11, Docker Desktop for LiveKit); CI runs on Linux for every PR.
- **Exit criteria:**
  - **Parser bounds:** `internal/dice/dice_test.go`:
    - valid expressions and their canonical forms;
    - 31 refused inputs with their reasons: each bound (length, terms, dice, sides, modifiers, keep), malformed and injection-like strings, a NUL byte, full-width digits, and spaces joining numbers.

    `FuzzParse` checks that whatever is accepted is within bounds, that its canonical form parses to itself, and that every roll's total is within the expression's range. It ran for 120 s on 2026-12-09 with 8.9 million inputs and no failures.
  - **Rolls:**
    - keep-highest and keep-lowest, ties included;
    - negative terms;
    - `crypto/rand` results: a chi-squared check on 60,000 d6, and every face of a d1000 coming up.
  - **Audience tests:** `internal/session/dice_test.go`:
    - public rolls reach everyone admitted;
    - `dm` rolls reach the roller and the DM;
    - private rolls reach the roller only, not even the DM, in every tab of that guest;
    - a bystander receives no snapshot for others' hidden rolls: revisions count per connection, so they reveal nothing either;
    - rolls only during a live session; 20 per participant per minute across tabs; a removed guest can't roll.

    `web/e2e/dice.spec.ts` does the same through the browser, with a DM and two players. Hidden rolls are absent from the other pages' HTML.
  - **History tests:**
    - each participant recovers what they may see on reconnect (Go) and on reload (E2E);
    - the history is capped at the last 100 rolls and cleared when the session ends;
    - it is not stored.
- **Automated checks:** see each PR.
- **Upgrade:** M6 adds no migration.
- **Status:** M6's exit criteria are demonstrated. Known limitations:
  - E2E covers Chromium only; other browsers in M7.
  - Dice history is lost on restart, by design (session-only, ARCHITECTURE).
  - The tray's open state and audience choice are not remembered across reloads.
