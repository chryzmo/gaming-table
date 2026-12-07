# Virtual tabletop (working title)

A lightweight, video-first, self-hostable virtual tabletop for casual tabletop RPG groups. Bring your own rules, maps and imagination. The game master prepares scenes; friends join through a browser invitation without accounts.

## Project status
Early development. Milestones M0 (project foundation) and M1 are complete: DM accounts managed from the CLI, DM sign-in, campaigns, shared invitation links that let players join without accounts, and a live waiting room from which the game master starts the session. Voice and video (M2) and the tabletop come next. It is **not ready for real use or public deployment**. Planned deployment: Docker Compose on AMD64 and ARM64, using Go, React/TypeScript, SQLite and LiveKit. No mandatory paid services.

## Planned features
Voice/video, private campaigns, reusable maps and tokens, static image presentation, rectangular visibility window and generic dice. No character sheets or rules automation.

## Quick start (development)
Requires Go 1.27+, Node.js 22.22+/24.15+, GNU Make and, optionally, Docker with Compose v2.

```sh
make tools setup   # golangci-lint, npm dependencies, Playwright browser
make check         # lint, unit tests, build, end-to-end tests
make dm-create     # create a game master account (there is no web sign-up)
make run           # serve the app on http://localhost:8080 (no voice/video)
# or, in containers, with voice and video (LiveKit):
make up            # generates .env with LiveKit keys, then Docker Compose on http://localhost:8080
```

See the [development guide](docs/DEVELOPMENT.md) for hot-reload development, configuration and conventions.
To run it on a server for players anywhere, with HTTPS and voice/video, see the
[remote install guide](docs/REMOTE-INSTALL.md).

## Contributing to the codebase
Read [AGENTS.md](AGENTS.md), the [product specification](docs/PRODUCT.md), [architecture](docs/ARCHITECTURE.md), [roadmap](docs/ROADMAP.md) and [decision log](docs/DECISIONS.md). Implement milestones in order. Dependencies and their licenses are listed in [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md).

## License
Copyright (C) 2026 Chris Moore.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, version 3 only (AGPL-3.0-only). It is distributed WITHOUT ANY WARRANTY; see [LICENSE](LICENSE) for details.

Bundled artwork will have separate documented licenses. External code contributions are not accepted yet, because the contribution policy hasn't been decided. Issues and feedback are welcome. Optional managed hosting may be offered in the future.
