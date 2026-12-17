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
camera and microphone for this origin. Since M2, `connect-src` also allows the
configured LiveKit origin (D31).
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

**D43. Development on native Windows through Git Bash (2026-12-08).** Linux
(including WSL) and native Windows are both supported development platforms.
Windows uses the same Makefile, scripts and hooks under Git Bash, with GNU
Make on `PATH`; there is no parallel PowerShell or cmd tooling to keep in
sync. The shared tooling avoids POSIX-only assumptions instead: tool paths are
quoted (home directories may contain spaces), `make tools` installs the
Windows builds of gitleaks and golangci-lint, and Playwright starts its server
through `bash scripts/e2e-server.sh` rather than the platform shell. On Docker
Desktop (no Linux host networking), `scripts/e2e.sh` publishes LiveKit's ports
on loopback and sends webhooks via `host.docker.internal`. On a Linux engine
it behaves as before. CI stays Linux-only.

## M1: Accounts, campaigns, invitations, waiting room

Product decisions by the maintainer (2026-12-04):

**D19. Admission.** When the DM starts a session, everyone in the waiting room is
admitted. Guests with a valid invitation or guest credential who arrive while the
session is live are admitted directly. The DM can remove any guest. The shared
invitation is the gate; there is no per-guest approval step.

**D20. Invitation revocation.** Revoking (or regenerating) the shared invitation
blocks new joins only. Guests who already joined keep their identity and can
return until the DM removes them individually, which revokes their credential.

**D21. Camera/microphone test.** The pre-join device test arrives in M2 together
with LiveKit and camera/mic controls. The M1 waiting room has no media.

Implementation decisions:

**D22. DM authentication.**
- **Passwords:** Argon2id (`golang.org/x/crypto`) with OWASP baseline parameters
  (19 MiB, t=2, p=1) and at most four hashes at once, which bounds memory on small
  hosts. Parameters are stored in the hash, and outdated hashes are upgraded on the
  next successful sign-in. Passwords need at least 12 characters (1 KiB maximum).
  Unknown usernames are checked against a dummy hash, so response timing doesn't
  reveal which accounts exist.
- **Sessions:** a 256-bit random secret in an HttpOnly, SameSite=Strict cookie,
  named `__Host-gt_dm` with `Secure` (or `gt_dm` when `GT_COOKIE_SECURE=false`).
  The database stores only its SHA-256 hash. Sessions expire after 30 days, with no
  sliding renewal. Every request rechecks the session against the database, so
  logout, CLI disable and password reset take effect immediately.
- **Sign-in throttling:** in memory, counting failures over 15 minutes: 10 per
  username, 30 per client address. Forwarded headers are not trusted yet;
  trusted-proxy support comes with the production reverse proxy (M7). Until then,
  clients behind one proxy share its address limit.
- **Cross-site request protection:** the standard library's
  `http.CrossOriginProtection`, which checks Sec-Fetch-Site and Origin against
  Host, plus a mandatory `application/json` content type on request bodies. No
  public-URL setting is needed.
- **Sign-in state:** `GET /api/auth/session` returns 200 with `{"dm": null}`
  when signed out. Asking whether you're signed in is not an error, and a 401 here
  would log a console error on every signed-out page load. Protected endpoints
  still return 401.
- **Logging:** failed sign-ins log the client address but not the username,
  because people sometimes type a password into the username field.

**D23. Identifiers and storage conventions.** IDs are random 128-bit values
encoded as 26 lower-case base32 characters. They are never relied on as secrets.
Timestamps are stored as Unix milliseconds in `INTEGER` columns. Resources owned
by someone else return 404, so responses never confirm that an ID exists.

**D24. Frontend routing.** `react-router` (MIT) in declarative mode. Server data is
typed `unknown` until validated by small hand-written guards.

**D25. Campaigns.** Names are trimmed, 1-80 characters, with no control characters.
They don't need to be unique. Lists are ordered by name, ignoring case. Each DM can
have at most 200 campaigns, enforced inside the insert transaction so concurrent
requests can't exceed it. Deletion is permanent and cascades to everything the
campaign owns; the UI requires an explicit confirmation dialog. Ownership is
checked in every SQL statement (`WHERE id = ? AND dm_id = ?`), not only at the
route level.

**D26. Invitations and guest identity.**
- **One shared link per campaign.** `/join#<secret>`, where the secret is 256 bits
  and only its SHA-256 hash is stored on the server. The server returns the secret
  only at creation (see D52 for same-tab reloads). The secret stays in the URL fragment, which browsers never
  send to the server; the join page strips it from the address bar immediately
  and sends it only in POST bodies, so it can't reach access logs or Referer
  headers. Creating a new link revokes the previous one.
- **Revocation** blocks new joins only (D20). A revoked link answers exactly like
  an unknown one and doesn't reveal the campaign name, except to a browser that
  already holds an identity in that campaign.
- **Guest identity** is campaign-scoped: a 256-bit credential in an HttpOnly,
  SameSite=Strict cookie named per campaign (`__Host-gt_g_<campaignId>`), stored
  hashed. The cookie lives 400 days (the browser maximum) and is renewed on each
  visit, so returning players are recognized without accounts. Lookups always
  match both campaign and credential hash, so a credential can't be replayed
  against another campaign. Rejoining from a recognized browser keeps the
  identity and may change the display name.
- **Removal** deletes the guest row, which revokes the credential at once. A
  removed player can rejoin only through a currently active link, as a new identity.
- **Limits:** display names are 1-32 characters with no control characters; at
  most 50 guests per campaign. Per client address: 30 invalid link attempts per
  15 minutes (throttling guessing; after that even valid links are refused for
  that address), and 20 new identities per hour. The in-memory counters moved to
  a shared `internal/ratelimit` package. `last_seen_at` is written at most hourly.
- **Deleting a campaign** cascades to its invitations and guests.

**D27. Live sessions and the application WebSocket.** Protocol in
[api/realtime.md](../api/realtime.md).
- **Library:** `github.com/coder/websocket` (ISC, no dependencies). Its
  `Accept` rejects cross-origin handshakes, which protects against cross-site
  WebSocket hijacking with the user's cookies.
- **One endpoint per campaign:** `/api/campaigns/{id}/live`. The owning DM
  connects as DM; anyone else needs the campaign's guest cookie. A refused
  handshake is a 404, the same as a campaign that doesn't exist.
- **Live state** (whether the session is live, and who is connected) is in
  memory, owned by one hub in the single application process. Restart ends live
  sessions; connections close with 1001 and clients reconnect.
- **Admission is derived, not stored:** a guest is admitted exactly while the
  session is live. This implements D19 (start admits everyone waiting; later
  arrivals go straight in) without per-guest state. Ending the session returns
  guests to the waiting room. A DM disconnection never ends a session.
- **Snapshots:** every change sends each recipient a complete snapshot built for
  them, with a monotonic `rev`. Live state is tiny, so incremental events aren't
  needed yet; M3 can add events alongside snapshots. Waiting guests receive only
  their own status.
- **Authorization:** re-checked on every DM command (sign-out, disabling and
  deletion take effect) and on every reconnect. Removing a guest or deleting the
  campaign closes the affected connections at once (4001/4002), through hooks
  from the guest and campaign handlers.
- **Bounds:**
  - 4 KiB per message and 30 messages per 10 s per connection;
  - a 64-message send queue, with slow consumers disconnected rather than
    waited for;
  - 100 connections per campaign;
  - pings every 25 s.

  Read contexts are never cancelled, because cancelling one makes the library drop
  the connection without a close frame; connections end through an explicit close
  handshake.

## M2: Voice/video and conversation mode

Decisions by the maintainer (2026-12-07):

**D28. Remote test install in M2.** Optional HTTPS for Compose (Caddy with
automatic Let's Encrypt certificates) is added in M2. Real calls across
networks need HTTPS, and connectivity problems should surface early.
Production hardening (pinned digests, backups, the full guide) stays in M7.
Implemented in slice 4 (guide: `docs/REMOTE-INSTALL.md`):
- **Override file, not a profile:** `compose.remote.yaml`, enabled with
  `COMPOSE_FILE=compose.yaml:compose.remote.yaml` in `.env`. A profile can only
  add services; the remote install must also change the app's and LiveKit's
  settings and ports.
- **One domain:** Caddy serves the app and proxies LiveKit's signalling
  (`/rtc*`), so operators need one DNS record and one certificate.
- **Host networking for all services**, as LiveKit recommends. Through Docker's
  port mapping, TURN-relayed media can't reach the media server. The app (8080)
  and LiveKit's signalling and API (7880) bind to loopback; only 80, 443, 7881,
  3478/UDP and 50000-50100/UDP are public. Caddy's admin API is off, because on
  the host network any local process could use it.
- **`GT_LIVEKIT_NODE_IP` must be the public IPv4 address**, set by the operator.
  `make up` refuses to guess it for a remote install: cloud servers often have
  only a private address on their interface.
- **Caddy** `caddy:2.11.9` (Apache-2.0), with HSTS, HTTP/1.1 and HTTP/2 only (no
  UDP 443), read-only root filesystem and only `NET_BIND_SERVICE`.

**D29. TURN for M2: UDP TURN plus WebRTC over TCP 7881.** This resolves D17's open
question for now. TURN over TLS on 443, for very restrictive networks, needs a
layer-4 proxy (a custom Caddy build) or a separate hostname and certificate. It
is deferred to M7 and decided with real-network results. Implemented in
slice 4 with LiveKit's built-in TURN server on UDP 3478, which also answers STUN
(D35). Its credentials are short-lived and issued with each LiveKit join, and
it refuses to relay to private addresses. TURN-only relaying is therefore
verified on a server with a public address (`docs/M2-NETWORK-TEST.md`), not on
a development machine.

**D30. LiveKit integration with the standard library only.**
- **Approach:** LiveKit's Go SDK would pull in a large WebRTC dependency tree.
  The server needs only three things: signing HS256 tokens, three Twirp JSON
  calls (DeleteRoom, RemoveParticipant, ListRooms), and verifying webhooks.
  `internal/media` does this in about 300 lines.
- **Tested against LiveKit v1.13.11:**
  - our participant tokens pass `/rtc/validate`, and tokens signed with the wrong
    secret fail;
  - our admin calls succeed;
  - LiveKit's webhooks verify.
- **Frontend:** uses `livekit-client` (Apache-2.0) only, without LiveKit's UI kit.

Implementation decisions:

**D31. Media authorization.**
- **No media before admission:** `POST /api/campaigns/{id}/media-token` issues
  tokens only while the session is live, and only to the owning DM or a guest of
  the campaign.
- **Per-session rooms:** each session gets a new room (`gt-<campaign>-<random>`),
  so tokens from earlier sessions are useless.
- **Token scope:**
  - valid for 60 seconds;
  - one room only;
  - publishing camera and microphone only, so no screen sharing (excluded);
  - no data channel (no chat);
  - participants can't change their own metadata.
- **Identities:** `dm:<id>` and `guest:<id>`, so a second tab replaces the
  first media connection. The DM appears as "Game master" (DM usernames are
  login names and are not shown to guests).
- **Enforcement in LiveKit:**
  - Ending a session, deleting a campaign or shutting down deletes the room.
  - Removing a guest removes them from it.
  - These calls run outside the hub lock and are logged on failure.
- **Webhooks as a second check:** LiveKit refreshes tokens for connected
  participants, so a removed guest could reconnect with a refreshed token.
  Every `participant_joined` webhook is therefore checked against current
  authorization, and unauthorized participants are removed. Rooms that belong
  to no live session are deleted.
- **Startup:** stale `gt-` rooms are deleted at startup (with retries while
  LiveKit starts), because a restart must end live sessions.
- **Content-Security-Policy:** `connect-src` allows the configured LiveKit
  origin (ws(s) and http(s)); `media-src` allows `blob:`.
- **Remaining window:** a DM disabled from the CLI keeps an existing media
  connection until the session ends.

**D32. LiveKit in Compose.**
- **Image:** `livekit/livekit-server:v1.13.11`.
- **Hardening:** runs as UID 65532 with a read-only filesystem, all capabilities
  dropped and `no-new-privileges`.
- **Configuration:** passed in `LIVEKIT_CONFIG`; keys in `LIVEKIT_KEYS`.
- **Credentials:** `make env` (`scripts/generate-env.sh`) generates the API key
  and a 256-bit secret into `.env` (mode 600) and never prints the secret.
  Compose refuses to start without them.
- **Media ports:** UDP 50000-50100 instead of LiveKit's default 10,000. That's
  ample for one table, and Docker publishes it quickly.
- **Advertised address (revised in slice 3):** browsers don't send WebRTC media
  to loopback addresses, so advertising 127.0.0.1 made calls fail even on the
  same machine. LiveKit now advertises `GT_LIVEKIT_NODE_IP`, and the media
  ports (7881/TCP and the UDP range) are published on that address. `make up`
  and `make dev-livekit` detect the machine's own address when it's unset
  (`scripts/node-ip.sh`). Signalling (7880) and the app stay on loopback. Media
  is authenticated per session (ICE credentials and DTLS).
- **Webhooks** go to `http://app:8080/api/livekit/webhook` on the Compose network.
- **Media is optional:** without `GT_LIVEKIT_*` the app runs with media disabled
  (the token endpoint returns 503 `media_unavailable`). A partial configuration
  refuses to start.

**D33. Pre-join camera and microphone check (implements D21).**
- **Where:** shown in the guest waiting room, and in the DM's live-session
  panel before the session starts.
- **Starts only on request:** a button starts the check, so no permission
  prompt appears unprompted. The check asks only for the kinds of device that
  exist, so a laptop without a camera still tests its microphone.
- **Local only:** it runs entirely in the browser with standard APIs
  (`getUserMedia`, and an `AnalyserNode` driving a native `<meter>`). Nothing
  is sent to the server, so there is still no media before admission.
- **Preferences:** the chosen camera, the chosen microphone, and whether to
  join with each one on. They are stored in this browser's `localStorage`
  only. A saved device that is no longer present falls back to the default.
- **Failures:** a blocked permission, missing devices, a device busy in another
  app, or an unsupported browser each get a specific explanation, and the
  guest can still join and listen.
- **Releasing devices:** the preview stops when the check is closed or the
  session starts.

**D34. Conversation mode and the call client.**
- **Client:** `livekit-client` 2.26.2 (Apache-2.0; dependencies MIT, BSD-3-Clause
  and 0BSD), without LiveKit's component kit.
- **When:** an admitted participant joins the call while the session is live and
  leaves when it ends or they're removed. Tokens are fetched for each
  connection, because they're valid for only a minute.
- **Joining:** the camera, microphone and on/off choices come from the pre-join
  check (D33). A saved device that's gone falls back to the default. A blocked
  or missing device is explained, and the participant stays in the call to
  listen.
- **Layout:** a grid of 16:9 tiles that grows to 1, 2, 3 or 4 columns for 1, 2-4,
  5-9 or more people (at most 2 on narrow screens). The game master comes
  first, then everyone in joining order. Each tile shows the name, a
  microphone-off badge and a speaking outline (also announced as text to
  screen readers). Without a camera, initials are shown. The self-view is
  mirrored, and your own microphone is never played back.
- **Controls:** mute/unmute and camera on/off buttons. In-call device switching
  is not included yet.
- **Reconnection:** LiveKit resumes brief interruptions itself. After a full
  disconnection the client fetches a new token and rejoins with backoff (0.5 to
  10 s), then republishes the camera and microphone. A refused token (not
  admitted) keeps retrying quietly until the live session ends admission.
- **Sound blocked by the browser:** a "Turn on sound" button appears.
- **Isolation:** media failures stay inside the call component; the session,
  and later the tabletop, keep working.

**D35. No third-party STUN servers.** By default LiveKit sends every browser to
Google's and Twilio's public STUN servers, which reveals each participant's IP
address to third parties. That contradicts "no required SaaS or telemetry". The
LiveKit configuration therefore always sets `rtc.stun_servers` to our own host
(port 3478, served by LiveKit's TURN in the remote install; locally nothing
needs STUN). An end-to-end test checks that browsers receive only the media
server's own address.

**D36. Voice/video end-to-end tests.** `make e2e` (`scripts/e2e.sh`) starts a
throwaway LiveKit with one-off credentials, which are never written to disk,
and removes it afterwards. It uses host networking on loopback ports that don't
clash with the development stack, so LiveKit's webhooks reach the test server.
Without Docker the voice/video tests are skipped locally; CI requires them.
Chromium's fake camera supplies video, and its fake microphone loops a
generated steady tone (the default beeps are too short for speaker detection).

**D37. Trusted reverse proxies (brought forward from M7).** Behind Caddy, every
request comes from the proxy, so per-client throttling (sign-in, invitation
guessing, new guests) would become global: one attacker could lock everyone
out. `GT_TRUSTED_PROXIES` (IP addresses or CIDR prefixes, empty by default)
names proxies whose `X-Forwarded-For` is believed. Only requests whose TCP peer
is trusted are rewritten. The header is read from the right, skipping trusted
proxies, and the first other address is the client; entries further left are
client-supplied and ignored. A malformed entry keeps the proxy's address. The
remote install sets `127.0.0.1` (Caddy on the same host).

## UI foundation, before M3 (2026-12-08)

**D38. Visual design and screen structure.** The M2 smoke test found the UI
read as stacked management panels rather than a table to play at. Approved by
the maintainer from clickable mockups:

- **Look.** Neutral, modern and dark, with one warm amber accent for a hint of
  evening at the table. Inter for text and Space Grotesk for headings, bundled
  with the app (`@fontsource-variable`, OFL-1.1) so no page loads anything from
  a third party. Colours and sizes are tokens at the top of `index.css`.
- **Preparation and play are separate screens.** The campaign page is for
  preparation: session status, invitation and players, with rename and delete
  in a "⋯" menu. The live session runs on a full-screen table
  (`/campaigns/{id}/table` for the DM, `/play/{id}` for players) with a slim
  top bar (campaign, live status, people, start/end) and a call control bar.
- **Joining.** The join page and waiting room show the camera and microphone
  check beside the invitation, so players check their devices first.
- **Leaving.** Leave takes the DM back to the preparation page and the session
  continues. A player who leaves stays connected and can rejoin; a new session
  puts them back in the call.
- **Shared content uses modals (M3, M4).** The battle map and shown images
  open as large modals over the call, leaving the control bar usable, so audio
  never changes with the view. Sharing opens the modal for everyone; each
  participant can close it and reopen it from a top-bar button that marks
  unseen shared content. The battle map modal keeps small video tiles at its
  side.

## M3: Tabletop (2026-12-08)

**D39. Image library.** Uploads belong to the DM, not a campaign, so one map
or token can be used in any of their campaigns (PRODUCT: "reuse assets across
their campaigns"). Scenes (later slices) refer to library images, so reusing a
map never shares tokens or visibility.

- **What is accepted.** PNG, JPEG and WebP only, identified from the file's
  bytes, never its name or declared type; SVG and everything else is refused.
  At most `GT_MAX_UPLOAD_MB` (default 20 MB) and 8192 pixels on each side
  (read from the header without decoding the pixels). Each DM has a storage
  quota (`GT_STORAGE_QUOTA_MB`, default 1 GB) and at most 2000 images; uploads
  are limited to 120 per DM per hour and four at a time per server.
- **Privacy.** Before storing, metadata that could identify people or places
  is removed: JPEG EXIF (location, camera, dates), XMP, IPTC and comments; PNG
  text, EXIF and timestamps (only display-relevant chunks are kept); WebP EXIF
  and XMP. A JPEG's orientation is kept, re-written as a minimal EXIF segment,
  so phone photos stay upright. Pixels are never re-encoded, so quality is
  unchanged.
- **Storage.** Files live in `GT_DATA_DIR/assets/` under generated IDs; no
  client-supplied name reaches the filesystem. A file is written under a
  temporary name and renamed once recorded; leftover temporary files are
  removed at startup. Files without a database record are left alone (a
  restored backup could otherwise lose images).
- **Delivery.** `GET /api/assets/{id}/file` serves the stored type with
  `nosniff`, a sandboxing CSP, `Cache-Control: private, no-cache` and a strong
  ETag: browsers may keep a copy but revalidate, so ended access takes effect
  at once while repeat loads stay cheap. For now only the owner can fetch;
  players get images shared with them in a live session (next slices).
- **No thumbnails.** The library shows full images with lazy loading.
  Generating thumbnails would mean decoding up to 8192×8192 pixels on the
  server, too heavy for small hosts.

**D40. The tabletop is drawn with HTML and CSS, not canvas.** Decided by the
maintainer on 2026-12-08, replacing ARCHITECTURE's suggested react-konva. The
map is an `<img>` inside an element moved and scaled with a CSS transform;
tokens (slice 3) will be elements on the same surface. Reasons:

- **Accessibility.** Tokens can be real focusable buttons with names that
  screen readers announce and keyboards can move; a canvas would need all of
  that rebuilt.
- **No new dependency**, about 150 kB less for the call screen.
- **Tests** find a token by name rather than clicking at pixel coordinates.
- **Enough at this scale.** A map and tens of tokens are far below where the
  browser's layout becomes a bottleneck. Canvas mostly pays off for drawing
  tools, which are out of scope.

Positions are stored in the map image's pixels, independent of rendering, so
moving the surface to canvas later would be a contained change.

**D41. Scenes and sharing a map.** A scene belongs to a campaign and shows one
image from the DM's library; one image may back several scenes, which share
nothing else (PRODUCT). Scenes are prepared over REST (create, rename,
delete); a library image cannot be deleted while a scene uses it.

- **Sharing** is a WebSocket command (`shareScene`, `stopSharing`). The
  shared scene is live-session state held in memory: it is cleared when the
  session ends, the scene is deleted or the server restarts. The DM can share
  before starting; guests see it once admitted. Protocol version 2 adds it to
  snapshots (`scene`).
- **Image access.** Guests fetch the shared map from
  `/api/campaigns/{id}/assets/{assetId}/file`, allowed only while that scene
  is shared in the live session and their guest credential is valid; every
  request is checked again (`no-cache` makes the browser revalidate). The
  bytes a browser already received cannot be recalled (ARCHITECTURE).
- **Each participant's view is their own.** Pan and zoom never leave the
  browser. Sharing opens the map for everyone (D38); anyone can close it and
  reopen it from the top bar, and it closes when sharing stops. The DM can
  look at any scene privately while another is shown.
- **Layout.** The map takes the call's stage, with the video tiles in a strip
  beside it (below it on phones); the call itself is untouched, so audio
  continues.
- The hub reads the scene from SQLite while holding its lock when sharing, so
  a concurrent delete cannot leave a deleted scene shared. Sharing is rare,
  so the short global lock is acceptable; revisit if token moves (slice 3)
  make the lock busy.

**D42. Tokens.** A token belongs to a scene and is stored in map pixels:
centre (`x`, `y`) and diameter (`size`). It shows a coloured disc with its
label's initials (eight named colours), or an image from the DM's library.
No grid, rotation or ownership (PRODUCT).

- **Limits.** Label 1–32 characters; centre on the map, edges included; size
  from 4 pixels to the map's longer side; 200 tokens per scene. The client
  offers Small, Medium, Large and Huge as 3, 5, 8 and 12% of the map's
  shorter side, and places new tokens at the centre of the DM's view.
- **Who changes what.** The DM adds, edits (label, colour, size, hidden) and
  removes tokens over REST, on any scene; edits to the shared scene reach
  everyone. Moving is a WebSocket command (`moveToken`) for anyone admitted:
  guests may move any visible token, the DM any token. The DM moves tokens on
  unshared scenes over REST.
- **Synchronisation.** Only the final position is sent, when a drag ends; a
  keyboard move is sent 400 ms after the last arrow key, so holding a key stays
  within the message rate. The hub validates, stores, then broadcasts; moves
  are applied in arrival order and the last accepted wins, with no per-token
  revision (concurrent drags of one token are rare and harmless). The mover
  keeps its local position until the reply arrives, then shows the server's.
- **Hidden tokens** are filtered from guests' snapshots entirely (no IDs or
  labels), and guests may fetch only visible tokens' images. Revealing a
  token sends it; hiding it removes it, though a guest who already saw it
  may remember it.
- **Images** used by tokens cannot be deleted from the library.
- **Accessibility.** Tokens are buttons named by their label (hidden ones say
  so, for the DM); arrow keys move a focused token (Shift for larger steps),
  Enter selects it for the DM's tools.

**D44. Starter tokens: in-project silhouettes, CC0 (2026-12-08).** Decided by
the maintainer: the bundled token art is twelve generic silhouettes drawn in
this project (fighter, spellcaster, archer, rogue, cleric, beast, dragon,
undead, goblin, giant, ghost, spider), released under CC0 1.0 rather than the
application's AGPL-3.0-only, so anyone may reuse them. Existing CC0 packs were
considered; drawing our own avoids any provenance question.
- **Files.** One-colour SVGs in `web/public/tokens/`, served as static files
  at `/tokens/<name>.svg`. They are the same for everyone and reveal nothing,
  so they need no authorization. Tests keep them inert (no scripts, links or
  external references) and keep the server's list (`tabletop.Arts`) and the
  client's (`tokenArts`) equal to the files.
- **Storage.** A token has an optional `art` name (migration 0007) beside the
  optional library image; the two are exclusive, and both are fixed when the
  token is created. The server accepts only names from its list.
- **Drawing.** The silhouette masks a pale fill on the token's coloured disc,
  so the colour still tells tokens apart. The add-token dialog offers the art
  first, previewed in the chosen colour, and names the token after it unless
  the DM typed a name.
- **Hidden tokens** are filtered as before, art included.
- **Protocol.** `art` is a new field in the token object, so the protocol
  version stays 2; clients treat a missing or unknown `art` as none.

**D45. The visibility window (2026-12-08).** Each scene may limit what players
see to one rectangle in map pixels, or reveal the whole map (the default).
- **Storage.** Four nullable columns on `scenes` (migration 0008), all set or
  all null. A window is at least 1 pixel each way and within the map.
- **Rule.** Guests receive a token only if it is not hidden and its centre is
  inside the window, edges included. The same rule decides which token images
  a guest may fetch and which tokens a guest may move; guests cannot move a
  token out of the window. The DM sees and moves everything.
- **Changing it.** Over REST (`PUT`/`DELETE …/scenes/{sceneId}/visibility`)
  for any scene, or the `setVisibility` WebSocket command for the shared
  scene. The command names the scene, so a command sent just before the DM
  shared another scene is refused rather than applied to the new one. Either
  way, a change to the shared scene re-sends everyone's state.
- **Protocol version 3.** Older clients would show players the whole map, so
  the version changes and they reload. Clients refuse a snapshot whose window
  they cannot read rather than fall back to the whole map.
- **Concealment, not confidentiality.** Players still receive the whole map
  image; the window hides tokens from them but only clips the map visually
  (ARCHITECTURE).
- **DM interface (M4 slice 2).** The DM always sees the whole map; the area is
  outlined and the rest dimmed, tokens outside included. "Limit what players
  see" starts with the middle half of what the DM is looking at, ready to
  adjust: drag the area to move it or a corner to resize it, or focus either
  and use the arrow keys (Shift for larger steps); Escape stops adjusting.
  Only the final rectangle is sent, rounded to whole map pixels, over REST
  for any scene. "Reveal whole map" clears it.
- **Players' interface.** Only the area of the map image is drawn (CSS
  `clip-path`); fitting, zooming and panning work on the area rather than the
  map, and a player's token drag stops at its edge. A player who has zoomed
  keeps their zoom when the area changes, brought back to the new area.
- **Presentation (M4 slice 3).** Decided by the maintainer: a presented image
  covers the shared map for everyone; stopping it returns to the map.

**D46. Presenting an image (2026-12-09).** The DM shows everyone one image
from their library, e.g. a portrait or a world map; there is no handout
management (PRODUCT).
- **Over the map.** Decided by the maintainer: the image covers the shared
  scene for everyone, the DM included; stopping it returns to the map. The
  scene stays shared underneath. Like the map, it is a card over the call, so
  audio and video carry on, and each person may close it on their own screen
  and reopen it from the top bar. A new image opens again for everyone.
- **Live state only.** `present` and `stopPresenting` are WebSocket commands
  (DM). The presentation is held in memory, not stored: it ends when the DM
  stops it, the session ends or the image is deleted from the library. It may
  be started before the session, like sharing a scene; guests see it once
  admitted.
- **What guests get.** The image's ID and size, not its library name (the
  DM's labels can give things away), and access to that one image while it is
  presented in the live session. Any image kind may be presented; the picker
  lists images uploaded as "Image" first.
- **Protocol.** `presentation` is a new snapshot field and `assetId` a new
  command field, so the version stays 3: an older client ignores the
  presentation, which reveals nothing. Clients treat a missing
  `presentation` as none.
- **Audio continuity** is tested end to end with a real LiveKit: the call
  component stays mounted while the stage switches between conversation,
  map and image.

**D47. Preparing scenes from the campaign page (2026-12-09).** Scenes are
prepared outside the table, with or without a session (M5).
- **Where.** The campaign page lists the campaign's scenes in a "Scenes" card.
  Each scene, and "Prepare scenes", opens a full-screen page
  (`/campaigns/:id/scenes`) with the same scene editor as the table: new
  scene, rename, delete, tokens, the visibility window, and showing a scene to
  players. No call is joined there, so the DM can prepare in the middle of the
  week without being seen as present. Opening a scene from the list selects
  it.
- **No second editor.** The page reuses the table's map panel over REST, and
  the live connection for showing scenes, so the two cannot drift apart.
  Duplicating a scene and a separate preparation area beyond the campaign
  page are out of scope unless asked for.
- **Kept while shown.** What the DM shows before the session (a scene or an
  image) is held in memory by the campaign's room. The room used to be
  dropped once nobody was connected and the session was not live, so moving
  from this page to the table, or reloading, lost it. The room is now kept
  while it shows something, and dropped once nothing is shown and nobody is
  connected. Still not stored: a server restart forgets it (as in D46).

**D48. Where an image is used (2026-12-09).** One library image can be the
map of many scenes, in several campaigns, and appear on tokens; each scene
keeps its own tokens and visible area (D39, D41).
- **Shown in the library.** Every image carries `uses`: the scenes of the
  DM's campaigns that show it, as their map or on tokens, with campaign and
  scene names. The library card says "Used in N scenes" and lists them, each
  opening the scene on the preparation page (D47); unused images say so, to
  help tidy the library.
- **Deleting stays refused while in use** (D41, D42): nothing is removed
  from scenes silently. The library explains what to delete first instead of
  offering to delete, and a refusal (a scene started using the image
  meanwhile) is a 409 `asset_in_use` naming a scene, with every use in
  `uses`.
- **Computed, not stored.** Uses are read from scenes and tokens when the
  library is listed, limited to the DM's own campaigns. No migration.

**D49. Dice (2026-12-09).** Generic dice with no rules automation (PRODUCT).
- **Expressions.** Dice `NdS` and `d%`, keeping the highest or lowest `K`
  (`2d20kh1`, `4d6kl3`), integer modifiers, joined by `+` and `-`. A
  hand-written parser (`internal/dice`) accepts only this grammar, within
  bounds: 100 characters, 10 terms, 100 dice, 2–1000 sides, modifiers up to
  10000. Nothing is evaluated as code. Among equal dice, the earlier one is
  kept.
- **Rolled on the server** with `crypto/rand` (`rand.Int`, without modulo
  bias), during a live session only, by anyone admitted. 20 rolls per
  participant per minute, across their connections.
- **Audiences.** `public` (everyone admitted), `dm` (the roller and the DM)
  and `private` (the roller only, not even the DM, as PRODUCT says). A guest's
  rolls reach all of that guest's connections. Rolls are sent only to their
  audience: others receive no snapshot at all, and snapshot revisions are now
  counted per connection, so nobody can tell that someone else rolled in
  private.
- **History in memory**, per live session: the last 100 rolls, each
  recipient seeing theirs on reconnect, cleared when the session ends (and by
  a restart, which ends it). Not stored.
- **Protocol.** `roll` is a new command and `rolls` a new snapshot field, so
  the version stays 3: older clients ignore rolls.
- **Tray (M6 slice 2).** A "Dice" button in the top bar, for the DM and
  players while the session is live, opens a tray docked beside the call (a
  sheet over the bottom of the table on phones). Each participant opens it on
  their own. Quick buttons add a d4–d100 to the expression, which can also be
  typed. The audience is a choice of Everyone, Me and the game master, or
  Only me; the DM has Everyone or Only me. The history, newest first, shows
  each die, with dropped ones struck through. With the tray closed, someone
  else's roll shows for a few seconds as a notice in the corner, and the
  button gets a dot. Rolls already in the history when the page loads are not
  announced.

**D50. Reconnection (M7 slice 1, 2026-12-09).** No protocol change: a
reconnecting client already receives a full snapshot, filtered for it, and the
server keeps everything a live session shows (scene, tokens, visible area,
presentation, dice history) while participants come and go.
- **Dead connections.** A participant whose network vanishes sends no close
  frame. The server notices when a ping goes unanswered (25 s interval, 15 s
  wait) and now drops the connection at once instead of attempting a closing
  handshake with a peer that is gone, which kept them listed for seconds
  more. The timings are handler fields so tests can shorten them.
- **Testing.** Go tests cover abrupt disconnects (no close frame) of a player
  and of the DM, and a peer that stops answering pings. The browser test cuts
  each browser's TCP connection to the application through a relay; it does
  not use Chromium's offline emulation, which keeps open WebSockets alive
  (they even answer pings) and does not disturb the call's media at all. The
  call is therefore not cut in automated tests: the LiveKit client's own
  reconnection after a real network loss is a manual check.

**D51. Production hardening (M7, 2026-12-09).**
- **Pinned images.** Every third-party image is pinned by tag and digest
  (multi-architecture index, amd64 and arm64): the Dockerfile's base images
  (`node:24-alpine`, `golang:1.27-alpine`,
  `gcr.io/distroless/static-debian13:nonroot`) and the Compose services
  (`livekit/livekit-server:v1.13.11`, `caddy:2.11.9`). An install builds what
  was tested, even if a tag is moved. `scripts/e2e.sh` and CI read the
  LiveKit and Caddy images from the Compose files, so there is one place to
  update. The backup guide names `busybox:1.37`, a one-off tool, by tag only.
- **Dependabot** (`.github/dependabot.yml`) opens weekly pull requests for Go
  modules, npm, the Dockerfile, the Compose files and GitHub Actions, with
  minor and patch updates grouped per ecosystem. Each goes through CI and
  review; none merges automatically. It is a GitHub feature of the
  repository, not something installations depend on.
- **HSTS** was already sent by Caddy (`max-age` one year, D28's remote
  install). `includeSubDomains` and preload are left out: they would affect an
  operator's other subdomains.
- **Operations guide.** `docs/REMOTE-INSTALL.md` now covers backup (stop,
  archive the data volume, start; keep `.env`), restore and upgrade (back up,
  `git pull`, `make up`; the database upgrades itself on start, and an older
  build refuses newer data). The commands were checked on throwaway volumes;
  the restore drill on a fresh host is part of the M7 release validation.

## Deployment feedback

**D52. DMs can copy an invite after reloading its creation tab.** The browser
keeps the secret in session storage, not local storage. The owner-only status
API returns the active invitation's non-secret ID so a reload cannot restore
an old link after replacement or revocation. Explicit sign-out clears cached
links in that tab. Links created before this change or in a different tab
cannot be recovered from the server; if lost, the DM can replace them without
removing players who already joined.

**D53. The live table has a private Library view.** Its top-bar button changes
only the DM's stage, not the URL, application connection or LiveKit room.
Leaving the table for the separate preparation pages still leaves the call.

**D54. PDF maps are raster imports.** The browser lazily loads PDF.js and a
same-origin worker. The DM chooses the pages to import (a one-page PDF imports
without asking; up to 20 pages at a time, each its own map, named
"<file> page N"), rendered without interactive annotations
to a PNG with a longest edge of at most 4096 pixels (or the server's limit, if
lower). File-size limits apply before and after conversion. Password-protected
or unsupported PDFs must be exported to an image first. Only the PNG is sent
through the existing asset API. No server PDF parser or new infrastructure. Two or more pages go by default into a folder named after the file (D56), reusing a folder of that name if it exists; the DM can turn that off.

**D56. Library folders are one level deep and belong to the DM.** Approved by
the maintainer to keep a large library manageable without nesting. A folder
holds images of any kind; an image is in one folder or none. Folders are per DM
and shared across their campaigns, like the images. Names are 1-40 characters
and unique per DM ignoring case; a DM can have 100. Deleting a folder never
deletes images: they return to "no folder" (`ON DELETE SET NULL`). Existing
images start with no folder. The server checks that a folder named in a request
belongs to the caller, and answers the same for another DM's folder as for one
that does not exist. Folder data appears only in the DM's own library API, never
in guest payloads.

## Contributions and commercial model

**D55. AGPL-only contributions; sell managed hosting, not a closed tabletop.**
Approved by the maintainer. External code and documentation patches use the
same AGPL-3.0-only license as the application. Contributors retain copyright;
no copyright assignment, CLA, or mandatory sign-off is required. The
[contribution guide](../CONTRIBUTING.md) records the right-to-submit confirmation
and third-party provenance requirements. No special proprietary relicensing
rights are sought.

A future paid hosting service would operate the same fully functional open
application available to self-hosters, without gating core features or moving
them into closed extensions. Keep hosting operations such as billing and
provisioning separate. If the hosted application is modified, prominently
offer all remote users its Corresponding Source at no charge as required by
AGPL section 13. This
sets policy, not a schedule or approval to build hosting infrastructure.

## Notes for future managed hosting

Recorded 2026-12-08 at the maintainer's request; not scheduled. ARCHITECTURE
keeps distributed tenancy out of the product, so these apply only if hosting
runs one application instance per DM with one LiveKit shared between them.

1. **Room prefix per instance (application change).** Each instance deletes
   every LiveKit room named `gt-…` that is not one of its live sessions at
   startup (`Hub.CleanupStaleMediaRooms`). On a shared LiveKit a restart would
   end other instances' calls. Add an optional setting (e.g.
   `GT_MEDIA_ROOM_PREFIX`, default `gt-`) used when naming, cleaning up and
   accepting webhooks for rooms. Do this before the first shared deployment.
2. **Webhook routing (hosting layer).** LiveKit sends every event to one list
   of URLs. A router in the hosting setup forwards each event to the instance
   owning the room prefix. Webhooks are defense in depth here, so a missed
   event is not harmful.
3. **Media credentials (hosting layer, later).** LiveKit API keys are not
   limited to rooms: any instance holding a key can join or administer any
   tenant's room. Acceptable at first while every instance runs the same
   trusted image (use a separate key per instance so each can be revoked).
   For stronger isolation, keep the secret out of tenant instances and have a
   small central service issue tokens and room calls only for that tenant's
   prefix. That is an architecture change needing review.

## Open questions for the maintainer

- Final product name (see D1); due before the first public release (M7).
