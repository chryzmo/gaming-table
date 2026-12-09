# Development guide

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Go | 1.27+ | Version pinned in `go.mod` |
| Node.js | 22.22+, 24.15+ or 26+ | CI and the container build use Node 24 |
| npm | bundled with Node | Lockfile: `web/package-lock.json` |
| GNU Make | any recent | Local equivalents of CI checks |
| golangci-lint | v2.15.0 | `make tools` installs it into `$(go env GOPATH)/bin` |
| gitleaks | 8.30.1 | Secret scanner; `make tools` installs it (checksum-verified) |
| Docker + Compose v2 | recent | Needed only for container builds and `make up` |

The application needs no CGO toolchain: SQLite uses the pure-Go
`modernc.org/sqlite` driver. `make test` runs Go's race detector, which does
need a C compiler (gcc). Linux distributions usually have one; see below for
Windows.

Linux (including WSL) and native Windows are both supported for development
(D43 in [DECISIONS.md](DECISIONS.md)).

First-time setup:

```sh
make tools   # golangci-lint and gitleaks (skip if already installed)
make setup   # Git hooks, npm ci, Playwright Chromium
```

Make sure `$(go env GOPATH)/bin` is on your `PATH`, or the hooks will not find
the tools.

On a fresh Linux machine Playwright may also need system libraries:
`cd web && sudo npx playwright install-deps chromium`.

### Native Windows

Run every `make` target and script from **Git Bash** (it comes with Git for
Windows). The Makefile, scripts and Git hooks are bash; PowerShell and cmd are
not supported for them. Install the prerequisites, for example with winget:

| Tool | How |
|---|---|
| Go, Git for Windows | Official installers |
| Node.js 24 | Official installer, winget `OpenJS.NodeJS.24`, or a version manager |
| GNU Make | `winget install ezwinports.make` |
| gcc (race detector) | `winget install BrechtSanders.WinLibs.POSIX.UCRT`, then see below |
| Docker Desktop | Linux containers (the default) |
| golangci-lint, gitleaks | `make tools`, from Git Bash |

Open a new terminal after installing so `PATH` updates. Install dependencies
with `npm ci` under Node 24: under an older Node, npm silently skips the native
Windows build of the bundler, and Vitest and Vite fail at startup.

MinGW's gcc cannot link from a path that contains a space. If your user name
has one (as in `C:\Users\First Last`), winget's install location fails with
`ld.exe: cannot find C:/Users/First`. Copy the toolchain's `mingw64` folder to
a path without spaces (a junction is not enough, because gcc resolves it), for
example `C:\tools\mingw64`, and put `C:\tools\mingw64\bin` on your `PATH`.

`make e2e` works with Docker Desktop: `scripts/e2e.sh` detects it and
publishes LiveKit's ports on loopback instead of using host networking.

## Running locally

**Option A: hot reload (recommended while coding).** Use two terminals:

```sh
make dev-server   # Go API on http://127.0.0.1:8080 (data in ./data)
make dev-web      # Vite on http://localhost:5173, proxies /api to :8080
```

Open http://localhost:5173. Restart `make dev-server` after Go changes.
You need a DM account to sign in; see below.

For voice and video, also run `make dev-livekit` (LiveKit in Docker, using the
credentials `make env` writes to `.env`). `make dev-server` enables media
whenever `.env` holds LiveKit credentials. LiveKit's webhooks target the Compose
app container, so in this mode they fail harmlessly; they are a second line of
defence, not needed for calls.

**Option B: production-like single process.**

```sh
make run          # builds web + server, serves both on http://localhost:8080
```

This runs without LiveKit, so voice and video are disabled.

**Option C: Docker Compose.**

```sh
make up                # creates .env with LiveKit credentials (make env), builds, starts
make logs
make down              # stops; the data volume is kept
```

The stack runs the app and LiveKit. The app (`127.0.0.1:8080`) and LiveKit's
signalling (7880) are published on loopback only. The media ports (7881/TCP and
50000-50100/UDP) are published on this machine's network address, which LiveKit
also advertises to browsers: browsers don't send media to loopback addresses.
`make up` detects the address (`scripts/node-ip.sh`); set `GT_LIVEKIT_NODE_IP`
in `.env` to choose it yourself. If your address changes (another network),
run `make up` again.

`make env` creates `.env` from `.env.example` if it is missing and generates
the LiveKit API key and secret. It never prints the secret and never overwrites
existing values. The stack is for local development and evaluation. To
run it on a server for players elsewhere, with HTTPS and TURN, see
[REMOTE-INSTALL.md](REMOTE-INSTALL.md). Browsers allow camera and microphone only in a secure context:
`localhost` qualifies, any other host needs HTTPS.

On WSL2 with a Windows browser, the detected address is the WSL VM's, which
Windows can reach directly.

To delete local Compose data: `docker compose down --volumes` (**irreversible**).

## DM accounts (administration)

There is no web registration or admin UI. DM accounts are managed only with
the `dm` command, run against the same data directory as the server. It is
safe to run while the server is running.

```sh
# Local (data in ./data):
make dm-create                                   # prompts for username and password
go run ./cmd/gaming-table dm list
go run ./cmd/gaming-table dm reset-password alice
go run ./cmd/gaming-table dm disable alice       # also signs alice out everywhere
go run ./cmd/gaming-table dm enable alice

# Docker Compose:
docker compose exec app /app/gaming-table dm create alice
docker compose exec app /app/gaming-table dm list
```

Passwords are prompted for without echo. For scripts, pass
`--password-stdin` and supply the password on the first line of standard
input. Passwords need at least 12 characters. Usernames are 3-32 characters
of `a-z 0-9 . _ -` and are case-insensitive. Disabling an account or
resetting its password takes effect immediately for every signed-in browser.

### Trying the guest flow locally

Sign in as a DM, open a campaign and choose **Create invitation link**. Open
the link in a private window or another browser profile (guests are identified
by a per-campaign cookie, so a window that shares cookies is the same guest),
enter a display name, and you land in the waiting room. The DM's campaign page
shows who is waiting; **Start session** admits them all at once, and players
who arrive later go straight in. **End session** returns everyone to the
waiting room. The DM can remove a player (disconnecting them immediately) or
revoke the link. Revoking stops new
joins only; players already in keep access (see D20 and D26 in
[DECISIONS.md](DECISIONS.md)).

## Configuration

Set through environment variables (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `GT_ADDR` | `:8080` | HTTP listen address |
| `GT_DATA_DIR` | `data` | Directory for the SQLite database and uploaded images (`assets/`) |
| `GT_WEB_DIR` | *(empty)* | Compiled frontend directory; empty serves the API only |
| `GT_COOKIE_SECURE` | `true` | Send cookies only over HTTPS. Set `false` only for plain-HTTP local use (`make dev-server`, `make run` and the local Compose stack do this). |
| `GT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `GT_LOG_FORMAT` | `json` | `json` or `text` |
| `GT_MAX_UPLOAD_MB` | `20` | Largest image upload, 1–200 MB |
| `GT_STORAGE_QUOTA_MB` | `1024` | Storage for each DM's image library, in MB |
| `GT_TRUSTED_PROXIES` | *(empty)* | Reverse proxies (IPs or CIDRs, comma-separated) whose `X-Forwarded-For` names the client, e.g. `127.0.0.1` |
| `GT_LIVEKIT_URL` | *(empty: media off)* | LiveKit WebSocket URL for browsers, e.g. `wss://livekit.example.com` |
| `GT_LIVEKIT_API_URL` | from `GT_LIVEKIT_URL` | LiveKit HTTP URL as reachable from the server, e.g. `http://livekit:7880` |
| `GT_LIVEKIT_API_KEY` | *(empty)* | LiveKit API key (`make env` generates one) |
| `GT_LIVEKIT_API_SECRET` | *(empty)* | LiveKit API secret, at least 32 characters (secret; never logged) |

Invalid values stop the server at startup with a clear message. The LiveKit
variables are all-or-nothing: none disables voice and video, and a partial set is an error.

## Git hooks

`make setup` (or `make hooks`) sets `core.hooksPath` to `.githooks/`.

**pre-commit** checks the staged changes, cheapest checks first, and blocks the commit on any failure:

1. Forbidden files: `.env` and variants (`.env.example` is allowed), SQLite
   databases, private keys and keystores, `data/`, `node_modules/` and build output.
2. Files over 1 MiB.
3. Whitespace errors and leftover merge-conflict markers.
4. Secrets, scanned with gitleaks. Findings show file, line and rule, with the
   value redacted.
5. Local forbidden patterns (see below).
6. If Go files are staged: gofmt, `go mod tidy`, `go vet`, golangci-lint and `go test ./...`.
7. If `web/` files are staged: Prettier and ESLint on the staged files,
   `tsc`, and Vitest tests related to the staged files (all tests if
   configuration or dependencies changed).

The Go and web checks run against the working tree. With a partially staged
file, they check your full working copy.

**commit-msg** rejects commit messages that match a local forbidden pattern.

**Local forbidden patterns.** List text that must never be committed in
`.git/info/forbidden-patterns`, one case-insensitive extended regular
expression per line (`#` starts a comment). Typical entries are personal
hostnames, internal URLs or names. The file lives inside `.git/` and is never
committed, so the protected text never reaches the repository.

**False positives.** If gitleaks flags something that is definitely not a
secret, add `gitleaks:allow` in a comment on that line. For test fixtures,
build secret-shaped strings at runtime instead (as `scripts/test-pre-commit.sh`
does). Never add a real secret to an allowlist. If a real credential was
committed, even locally, rotate it.

**Bypassing.** `git commit --no-verify` skips the hooks. CI repeats every check
and scans the full history for secrets, so bypassed problems still fail the
pull request.

`make test-hooks` runs the hook regression tests in a throwaway repository.
`make secrets` scans the full history and working tree.

## Checks

`make check` runs everything CI runs except the container build:

| Command | What it runs |
|---|---|
| `make secrets` | gitleaks over the full Git history and the working tree |
| `make lint` | gofmt check, `go mod tidy` check, `go vet`, golangci-lint, Prettier check, ESLint, `tsc` |
| `make test` | `go test -race ./...`, Vitest |
| `make build` | Vite production build, static Go binary in `bin/` |
| `make e2e` | Playwright against the real Go server serving `web/dist`, with a throwaway LiveKit (Docker) for the voice/video tests |
| `make test-hooks` | Regression tests for the Git hooks |
| `make docker-build` | Container image for the local platform |
| `make fmt` | Applies Go and frontend formatting |

CI (`.github/workflows/ci.yml`) runs a secret scan of the full history,
the hook tests, and Go, frontend and E2E jobs on every push to `main` and
every pull request. It also builds the image for
`linux/amd64` and `linux/arm64` (without pushing) and runs a Compose smoke test.

### Fake camera and microphone in end-to-end tests

Playwright starts Chromium with `--use-fake-ui-for-media-stream` and
`--use-fake-device-for-media-stream`. Permission prompts are granted
automatically and the camera shows a test pattern. The microphone loops a
steady tone that `playwright.config.ts` generates at startup, so the media
server's speaker detection hears it. Every browser context in a test gets these
devices.

### Voice/video end-to-end tests

`make e2e` runs `scripts/e2e.sh`. It starts a throwaway LiveKit container with
one-off credentials (never written to disk), on loopback ports 7890-7891 and
UDP 51000-51049 with host networking, runs Playwright, then removes the
container. Pass Playwright arguments through, for example
`scripts/e2e.sh e2e/call.spec.ts`. When tests fail it prints LiveKit's log; set
`GT_E2E_LIVEKIT_LOG_LEVEL=debug` for more detail. On a Linux Docker engine
(Linux, WSL, CI) LiveKit uses host networking. On Docker Desktop (Windows,
macOS) the script instead publishes its ports on loopback, advertises
`127.0.0.1` to browsers and sends webhooks to `host.docker.internal`. It also
runs one Playwright worker there: with two, tests that put several browsers in
a call at once overloaded the machine and timed out or dropped audio, and the
run was slower overall. Set `GT_E2E_WORKERS` to change it. Without
Docker, or with `GT_E2E_MEDIA=0`, the voice/video tests are skipped; in CI they
are required. Several other tests then fail as well, because they forbid
browser console errors and the media token request returns 503 when voice and
video are off.

### End-to-end tests against a Compose stack

Set `GT_E2E_BASE_URL` to run the Playwright suite against an installation that
is already running, instead of a server it starts itself. To test the container
without touching your own Compose data, use a separate project name and port:

```sh
export GT_HOST_PORT=8099 GT_LIVEKIT_NODE_IP="$(scripts/node-ip.sh)"
docker compose -p gt-e2e up --build --wait
for u in e2e-dm e2e-other-dm; do
  printf '%s\n' 'e2e only - not a real credential' |
    docker compose -p gt-e2e exec -T app /app/gaming-table dm create "$u" --password-stdin
done
(cd web && GT_E2E_BASE_URL=http://127.0.0.1:8099 GT_E2E_LIVEKIT_API_KEY=compose npx playwright test)
docker compose -p gt-e2e down --volumes   # removes only the gt-e2e test data
```

The accounts must match `web/e2e/fixtures.ts`. Their throwaway password is
used only for disposable test data. Setting `GT_E2E_LIVEKIT_API_KEY` to any
value enables the voice/video tests; the stack's own LiveKit serves them.
Stop any other LiveKit using port 7880 first.

## Repository layout

```
cmd/gaming-table/         Server binary; subcommands serve, dm, healthcheck, version
internal/auth/            DM accounts, password hashing, sign-in sessions
internal/campaign/        Campaigns (DM-owned)
internal/guest/           Shared invitations and accountless guest identities
internal/config/          Environment configuration
internal/httpapi/         JSON request/response helpers and error envelope
internal/ratelimit/       In-memory throttling counters
internal/session/         Live sessions: application WebSocket, presence, admission
internal/token/           Random IDs, secrets and hashing
internal/server/          HTTP handler: API routes, middleware, static frontend
internal/storage/         SQLite connection settings and migration runner
internal/storage/migrations/  Embedded, versioned SQL migrations
api/openapi.yaml          HTTP API contract (keep in sync with the handlers)
api/realtime.md           Application WebSocket protocol
.githooks/                Git hooks (pre-commit, commit-msg); enabled by make hooks
scripts/                  Tool installer, dev and e2e helpers, hook regression tests
web/                      React + TypeScript frontend (Vite)
web/src/                  Application source and Vitest unit tests
web/e2e/                  Playwright end-to-end tests
Dockerfile, compose.yaml  Container image and local Compose stack
docs/                     Product, architecture, roadmap, decisions, dependencies
```

Add new backend packages only when a milestone needs them, following the
boundaries in [ARCHITECTURE.md](ARCHITECTURE.md).

## Conventions

- **Go:** gofmt/goimports, `go vet` and golangci-lint must be clean. Log with
  structured `log/slog`, and never log credentials, invitation secrets or
  query strings. Use parameterized SQL only.
- **Migrations:** see `internal/storage/migrations/README.md`. They are
  forward-only, numbered contiguously and never edited after commit. The
  server refuses to start against a newer or divergent schema.
- **API:** errors use the envelope `{"error":{"code","message"}}`. Update
  `api/openapi.yaml` in the same change as any endpoint.
- **Frontend:** TypeScript strict mode (plus `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`), type-aware ESLint and Prettier. Treat all
  server data as `unknown` until validated.
- **Security headers:** every response carries a same-origin
  Content-Security-Policy, `nosniff`, `X-Frame-Options: DENY` and
  `Referrer-Policy: no-referrer`. The frontend must not need inline scripts
  or styles.
- **Dependencies:** commit lockfiles. Record new direct dependencies and their
  licenses in [DEPENDENCIES.md](DEPENDENCIES.md).

## Troubleshooting

- *Slow `npm` or Vitest on WSL:* keep the checkout on the Linux filesystem
  (e.g. `~/code`) rather than `/mnt/c`. Windows-mounted drives are much slower.
- *`GT_WEB_DIR ... has no index.html`:* run `make build-web` first.
- *Port already in use:* set `GT_ADDR=127.0.0.1:8081` (and
  `GT_DEV_BACKEND=http://127.0.0.1:8081` for `make dev-web`).
