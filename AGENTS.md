# AGENTS.md

## Mission and authority
Build a lightweight, video-first, system-agnostic virtual tabletop for casual RPG groups. The game master (DM) is the primary user; guests join without accounts. Self-hosting by strangers is the primary distribution goal. Sell hosting later, not restricted core features.

Read `docs/PRODUCT.md`, `docs/ARCHITECTURE.md` and `docs/ROADMAP.md` before implementing a milestone. These documents define the approved scope. Explicit maintainer instructions supersede them; update affected documentation when decisions change. If requirements conflict or a consequential decision is unresolved, ask rather than silently expanding scope.

## Non-negotiable constraints
- Go backend, React + TypeScript frontend, SQLite, LiveKit, Docker Compose, AMD64 and ARM64.
- Modular monolith; separate media infrastructure only. Server-authoritative shared state; REST and application WebSockets independent of media.
- Multiple private DM accounts; CLI-only installation administration and password recovery. Accountless guests use shared revocable invitations.
- Three display modes: conversation, tabletop, static image presentation. Audio continues across modes; local display choices belong to participants.
- Uploaded maps, bundled and uploaded tokens, persistent campaigns and scenes, rectangular visibility window, generic dice. All visible tokens movable by guests; synchronize final drag position.
- Client-side map clipping is visual concealment, not confidentiality. Never send hidden token records or unpublished assets to unauthorized guests.
- No game rules, character sheets, dedicated handout system, map construction, grid snapping, initiative, HP, conditions, text chat, screen sharing, notes, measurement, drawing, music, multiple DMs per campaign or recording.
- No required SaaS, telemetry, billing, distributed infrastructure or public registration. AGPL-3.0-only application; bundled artwork must permit redistribution and commercial use.

## Working agreement
1. Inspect existing code and documentation; identify the current milestone and acceptance criteria. Propose a short plan for substantial work.
2. Implement small vertical slices. Keep the application runnable; avoid speculative abstractions, empty packages and unrelated refactors.
3. Ordinary implementation dependencies are allowed. Explain their purpose and check licenses. Obtain approval for new infrastructure, major frameworks, architecture changes, scope changes or licensing changes.
4. Treat all client inputs as untrusted. Enforce authorization on every resource access and mutation, including WebSocket messages and media token issuance. Test cross-campaign isolation. Never log credentials or commit secrets.
5. Add regression tests for fixes and tests for new behavior. Run relevant checks before reporting completion. Do not claim tests passed unless executed; distinguish automated, manual and unverified checks.
6. Update docs, migrations, configuration examples and operational instructions alongside behavior changes. Preserve existing user data; never silently perform destructive migrations.
7. Do not commit, push, publish images or deploy externally unless authorized. Do not overwrite unrelated maintainer changes.

## Engineering standards
Use gofmt, go vet, golangci-lint, standard Go tests, structured slog logging; strict TypeScript, ESLint, Prettier, Vitest and Playwright. Commit dependency lockfiles. Use versioned migrations and parameterized SQL. Maintain HTTP OpenAPI and typed WebSocket contracts as endpoints evolve. Prefer accessible controls, keyboard navigation and responsive layouts. Keep secrets outside source control. Use GitHub Actions for CI; provide local equivalents via Makefile. Do not require arbitrary coverage percentages; prioritize security, persistence, reconnection and core workflows.

## Completion reporting
For each task report implemented behavior, files changed, tests actually run and results, remaining limitations and next steps. A milestone is complete only when its relevant criteria in `docs/ROADMAP.md` are demonstrated. Do not mark the MVP released until all approved acceptance criteria have evidence.
