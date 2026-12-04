# Decision log

Implementation decisions delegated to implementers by
[ARCHITECTURE.md](ARCHITECTURE.md). Each records context and consequences.
Decisions marked *needs maintainer confirmation* are provisional.

## M0: Project foundation (2026-12-04)

**D1. Working name `gaming-table`.** No product name has been chosen. The repository
name is used for the Go module (`github.com/chryzmo/gaming-table`), the binary,
the image, the SQLite file (`gaming-table.db`) and the `GT_` environment variable
prefix. The UI shows "Gaming Table". Renaming later is mechanical, but changing
the database file name or env prefix after release needs a migration note.
*Confirmed by maintainer 2026-12-04 as a working name.* Rename before the first
public release (M7), while no installations depend on the file name or env prefix.

**D2. One binary with subcommands.** `gaming-table serve | healthcheck | version`.
The architecture's "cmd/server and CLI" is satisfied by one binary, so
operators run admin commands with `docker compose exec app /app/gaming-table ...`
(DM administration arrives in M1). `healthcheck` exists because the distroless
runtime image has no shell or curl.

**D3. Pure-Go SQLite driver (`modernc.org/sqlite`, BSD-3-Clause).** It avoids CGO,
so the build stays static and cross-compiles to ARM64 without emulation. The trade-off
is somewhat slower SQLite than the C driver, which is acceptable at the intended scale
(eight participants per session).

**D4. SQLite connection policy.** Every pooled connection sets `foreign_keys=ON`,
`journal_mode=WAL`, `synchronous=NORMAL` and a 5 s `busy_timeout`.
Transactions begin `IMMEDIATE` to avoid lock-upgrade deadlocks. Startup
verifies these settings and fails if they are not in effect.

**D5. Home-grown migration runner.** It is about 100 lines, so no extra dependency.
Migrations are embedded, forward-only and contiguous, and each runs in a transaction.
Startup fails on any error. The runner refuses a database whose recorded history is
newer than or different from the binary's, which protects against downgrades and
divergent builds. No migrations exist yet; the first schema is M1 work.

**D6. Frontend served from a directory, not embedded.** The Go server serves
`GT_WEB_DIR` (the container sets `/app/web`) through `os.Root`, which confines
file access even against symlinks. Go builds and tests therefore never depend on
a frontend build. In development, Vite serves the UI and proxies `/api`.
Unknown extension-less paths return `index.html` (SPA routing). Unknown files
return 404. Hashed `assets/*` are cached immutably and everything else is `no-cache`.

**D7. Security headers from day one.** A same-origin CSP (no inline script or style),
`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (protects future
invitation URLs), COOP `same-origin` and a Permissions-Policy that allows only
camera and microphone for this origin. M2 must add the LiveKit origin to `connect-src`.
HSTS is left to the HTTPS reverse proxy (M7).

**D8. Access logs omit query strings** so invitation secrets can never reach logs.

**D9. Container image: distroless `static-debian13:nonroot`.** It runs as UID 65532,
has no shell and is about 25 MB. Compose runs it with a read-only root filesystem, a
tmpfs `/tmp`, all capabilities dropped and `no-new-privileges`. Data lives in the
named volume `app-data` at `/data`. The port binds to loopback by default.

**D10. Multi-arch builds without QEMU.** Build stages use `$BUILDPLATFORM` and
cross-compile. The final stage only copies files. CI builds amd64 and arm64 but
does not push: publishing images requires authorization (M7).

**D11. Compose scope in M0.** `compose.yaml` is a local dev/evaluation stack with
the app only. LiveKit is added in M2, and Caddy/HTTPS and production hardening
(pinned image digests, backups) in M7.

**D12. TypeScript 6.0, not 7.0.** typescript-eslint 8.x supports TypeScript up to
6.0 only. Revisit when typescript-eslint supports TS 7.

**D13. Node 24 LTS for CI and image builds.** Locally, any Node version allowed by
`web/package.json` `engines` works.

**D14. GitHub Actions pinned to major version tags.** Pinning to commit SHAs
(with automated update PRs) is a hardening step for M7.

**D15. `web/go.mod` stub module.** Some npm packages ship Go source files, and
`./...` includes `web/node_modules` unless `web/` is a separate module. The
clean-checkout check found this (golangci-lint flagged `flatted`). The stub keeps
Go tooling, including `go mod tidy`, out of the frontend tree. Do not delete it.

**D16. Copyright holder.** "Copyright (C) 2026 Chris Moore", shown in the
README. *Decided by maintainer 2026-12-04.* `LICENSE` keeps the unmodified
AGPL-3.0 text, as the FSF requires. Per-file notices are optional and not added.

**D17. Media connectivity: LiveKit's embedded TURN, with a domain required for
remote use.** *Decided by maintainer 2026-12-04; to be implemented in M2 and
hardened in M7.* LiveKit's built-in TURN server (UDP, plus TURN over TLS for
guests behind restrictive firewalls) is used instead of a separate coturn
service, so there is one fewer service to configure. Remote installations
require a public DNS name and a publicly trusted TLS certificate. Browsers
need HTTPS for camera and microphone outside localhost anyway. Caddy obtains
and renews Let's Encrypt certificates automatically. Localhost and LAN
development need no domain. IP-only installs with self-signed certificates are
not supported. Docs and examples use `example.com` placeholders (for example
`table.example.com`, `livekit.example.com`, `turn.example.com`). Open M2 work:
decide how the TURN/TLS listener gets its certificate (shared with Caddy, or
routed through Caddy), document required ports, and test calls across distinct
real networks.

## Post-M0 tooling (2026-12-04)

**D18. Plain-shell Git hooks with gitleaks.** Hooks live in `.githooks/` and are
enabled with `git config core.hooksPath` (`make hooks`). This avoids adding a
hook framework (pre-commit/Python, husky, lefthook) for a few checks. gitleaks
(MIT, pinned, checksum-verified installer) scans staged changes. CI scans the
full history, so `--no-verify` cannot quietly land a secret. Text that must
never be committed but is itself private (such as maintainer hostnames) goes
in the untracked `.git/info/forbidden-patterns`, which both hooks enforce.
The hooks have regression tests (`scripts/test-pre-commit.sh`) that run in CI.

## Open questions for the maintainer

- Final product name (see D1); due before the first public release (M7).
- Contribution / relicensing policy. *Deferred by maintainer 2026-12-04.*
  External code contributions are not accepted until it is decided.
