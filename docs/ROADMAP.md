# Roadmap and release gates

Implement in vertical slices. Keep each milestone runnable and tested. Do not interpret the sequence as permission to expand scope.

| Milestone | Deliverable | Evidence |
|---|---|---|
| M0 | Repo, Go/React build, Compose dev environment, CI | Clean checkout builds and checks run |
| M1 | CLI DM administration, authentication, campaigns, shared invites, waiting room | Integration tests for isolation, revocation and guest onboarding |
| M2 | LiveKit voice/video and conversation mode | Real five-person call across networks; camera/mic controls and reconnect |
| M3 | Uploads, tabletop, token placement and final drag synchronization | Multi-browser E2E and permission tests |
| M4 | Rectangular visibility and static presentation | Recipient-filtered state tests; uninterrupted audio during transitions |
| M5 | Persistent scene and asset libraries, offline preparation | Restart and migration tests; reusable assets |
| M6 | Generic dice tray and expressions | Parser bounds, audience and history tests |
| M7 | Production Compose, multiarch, backup/restore, documentation and release validation | Fresh install, restore drill, browser matrix and four-hour call |

Prioritize real media connectivity early. Do not wait until M7 to discover NAT/TURN issues. No time estimate is a release commitment.

## Approved MVP acceptance criteria
All criteria below are mandatory and initially unverified. Record evidence (commit, test command/result, environment, date and known limitations) before checking each item.

- [ ] A new administrator can deploy the application using the documented Docker Compose instructions. (Manual clean-host install.)
- [ ] A DM can create and manage multiple private campaigns. (E2E and isolation tests.)
- [ ] Four guests can join using a shared invitation without creating accounts. (Multi-browser E2E.)
- [ ] Five participants can maintain a four-hour voice and video session. (Real media soak test, record interruptions and recovery.)
- [ ] Participants can independently control microphones, cameras and local display modes. (Real media and E2E.)
- [ ] The DM can upload maps, images and custom tokens. (E2E plus malformed upload tests.)
- [ ] The DM can prepare and save multiple scenes before a session. (E2E.)
- [ ] Players can move visible tokens and see synchronized final positions. (Multi-client E2E.)
- [ ] The DM can resize and reposition a rectangular visibility window. (E2E and filtering tests.)
- [ ] The DM can present a static image without interrupting audio. (Real media test.)
- [ ] Participants can roll generic dice expressions and see authorized results. (Unit and multi-client integration.)
- [ ] Campaign state survives application restarts. (Integration and restore drill.)
- [ ] Disconnected participants can reconnect and recover current state. (Network interruption tests.)
- [ ] Guests cannot access other campaigns or unpublished assets. (Negative HTTP, WebSocket and media authorization tests.)
- [ ] No mandatory paid services, telemetry or external accounts are required. (Configuration/dependency audit and self-hosted deployment.)
- [ ] Bundled artwork has documented redistribution and commercial-use rights. (Asset manifest audit.)

## Additional engineering validation
Design for eight participants and six-hour sessions; the approved release gate is five participants for four hours. Check Chrome, Firefox, Edge, Safari and representative tablets; phones best effort. Validate AMD64 and ARM64 images, upgrades, CLI password reset, invitation revocation, guest removal and backup restore. Record actual results; do not claim untested platform support. Test concurrent token moves, stale revisions, invalid coordinates, private dice and hidden token leakage. Document active-map clipping limitation prominently.

## Milestone evidence

### M0: Project foundation (2026-12-04)
- **Commit:** none yet; uncommitted working tree on `main` (the repository had no commits).
- **Environment:** WSL2 Ubuntu (x86_64), Go 1.27.4, Node 22.23.1, Docker 29.9.3 / Compose 5.8.0, golangci-lint 2.15.0, Playwright Chromium 159.
- **Clean checkout:** copied exactly the non-ignored files into an empty directory and ran `make setup && make check`. Exit 0: gofmt, go vet and golangci-lint (0 issues); Prettier, ESLint, tsc; `go test -race` (4 packages pass); Vitest (4 pass); production build; Playwright (4 pass against the real Go server).
- **Containers:** from the clean copy, `docker compose up --build --wait` reported healthy; `/api/health` returned `{"status":"ok"}` and `/` served the UI. A multi-platform `buildx` build for linux/amd64 and linux/arm64 succeeded, and the arm64 image contains a static aarch64 binary. The arm64 image was **not executed** (no emulator or ARM host).
- **Other checks:** actionlint found no problems in the CI workflow; `redocly lint` found `api/openapi.yaml` valid (2 accepted warnings).
- **CI on GitHub:** commit `3bf7b93` pushed to `main`. GitHub Actions run 47421501507 passed all four jobs (Go, frontend, Playwright E2E, amd64+arm64 image build with Compose smoke test).
- **Status:** M0 evidence complete. Known limitations: the arm64 image has been built but not executed, and only Chromium is covered by E2E.
