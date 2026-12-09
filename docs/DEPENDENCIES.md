# Dependencies and licenses

The application is AGPL-3.0-only. Only dependencies under licenses compatible
with distribution under the AGPL are permitted. Update this file when adding or
removing a direct dependency. Lockfiles (`go.sum`,
`web/package-lock.json`) are the authoritative version record.

## Shipped in the container image

| Component | License | Purpose |
|---|---|---|
| `modernc.org/sqlite` | BSD-3-Clause | Pure-Go SQLite driver |
| └ `modernc.org/libc`, `mathutil`, `memory` | BSD-3-Clause | Driver runtime |
| └ `github.com/google/uuid` | BSD-3-Clause | Driver transitive dependency |
| └ `github.com/dustin/go-humanize` | MIT | Driver transitive dependency |
| └ `github.com/remyoudompheng/bigfft` | BSD-3-Clause | Driver transitive dependency |
| └ `golang.org/x/sys` | BSD-3-Clause | Driver transitive dependency |
| `golang.org/x/crypto` | BSD-3-Clause | Argon2id password hashing |
| `golang.org/x/term` | BSD-3-Clause | Hidden password prompt in the CLI |
| `golang.org/x/image` | BSD-3-Clause | Reading WebP image dimensions for upload checks |
| `github.com/coder/websocket` | ISC | Application WebSocket (no transitive dependencies) |
| Go standard library | BSD-3-Clause | Compiled into the binary |
| `react`, `react-dom` (+ `scheduler`) | MIT | UI; bundled into `web/dist` |
| `react-router` (+ `cookie`, `set-cookie-parser`) | MIT | Client-side routing; bundled into `web/dist` |
| `@fontsource-variable/inter` 5.3.1, `@fontsource-variable/space-grotesk` 5.3.1 | OFL-1.1 | Interface fonts (D38); bundled into `web/dist`, licence texts served from `/licenses/` |
| `livekit-client` 2.26.2 (+ `@livekit/mutex`, `@livekit/protocol`) | Apache-2.0 | Voice/video client; bundled into `web/dist` |
| └ `@bufbuild/protobuf` | Apache-2.0 AND BSD-3-Clause | LiveKit signalling messages |
| └ `webrtc-adapter` | BSD-3-Clause | Browser WebRTC compatibility |
| └ `events`, `jose`, `loglevel`, `machina`, `sdp`, `sdp-transform`, `typed-emitter` | MIT | LiveKit client internals |
| └ `tslib` | 0BSD | TypeScript runtime helpers |
| `pdfjs-dist` (Mozilla PDF.js) | Apache-2.0 | Browser-only rasterization of PDF maps; loaded on demand with its worker. License served from `/licenses/pdfjs-Apache-2.0.txt`; optional Node canvas binaries are not shipped. |
| `gcr.io/distroless/static-debian13` | Apache-2.0 plus Debian package licenses | Runtime base image |
| `livekit/livekit-server` v1.13.11 (separate container) | Apache-2.0 | WebRTC media server (SFU) and TURN |
| `caddy` 2.11.9 (separate container, remote install only) | Apache-2.0 | HTTPS with automatic Let's Encrypt certificates; reverse proxy |

## Development and build only (not shipped)

| Tool | License | Purpose |
|---|---|---|
| TypeScript 6.0 | Apache-2.0 | Type checking |
| Vite, `@vitejs/plugin-react` | MIT | Dev server and bundler |
| ESLint, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint-config-prettier`, `globals` | MIT | Linting |
| Prettier | MIT | Formatting |
| Vitest, jsdom, Testing Library (`react`, `dom`, `jest-dom`, `user-event`) | MIT | Unit tests |
| `@playwright/test` | Apache-2.0 | End-to-end tests |
| golangci-lint | GPL-3.0 | Go linting (external tool, not linked) |
| gitleaks 8.30.1 | MIT | Secret scanning in Git hooks and CI (external tool) |
| `golang`, `node` Docker images | BSD-3-Clause / MIT plus OS package licenses | Build stages only |

The transitive npm development tree (checked 2026-12-04) contains MIT, ISC,
Apache-2.0, BSD-2/3-Clause, BlueOak-1.0.0, MPL-2.0 (Lightning CSS, used by Vite at
build time) and CC-BY-4.0 (caniuse-lite browser data). None of these packages
are shipped in the built frontend.

## Bundled artwork

Bundled artwork must be CC0 or CC BY 4.0 (or otherwise permit redistribution
and commercial use), with its provenance recorded in this manifest.

### Asset manifest

| Files | What | Author and source | Licence | Added |
|---|---|---|---|---|
| `web/public/tokens/{archer,beast,cleric,dragon,fighter,ghost,giant,goblin,rogue,spellcaster,spider,undead}.svg` | Starter token silhouettes (D44) | Drawn for this project by its contributors; original work, not derived from other artwork | CC0 1.0 Universal, notice in `web/public/licenses/starter-tokens-CC0.txt` | 2026-12-08 |
| `web/public/favicon.svg` | Application icon | Drawn for this project | AGPL-3.0-only (with the application) | M0 |

Fonts are listed with the frontend dependencies above.
