# Virtual tabletop (working title)

A lightweight, video-first, self-hostable virtual tabletop for casual tabletop RPG groups. Bring your own rules, maps and imagination. The game master prepares scenes; friends join through a browser invitation without accounts.

## Project status
**Early-adopter testing; not yet an MVP release.** The core tabletop is implemented: voice and video, private campaigns, accountless guests with shared invitations and a waiting room, saved scenes and reusable assets, synchronized token movement, a rectangular visibility window, static image presentation, and generic dice. There are no character sheets or rules automation.

The supported deployment path is Docker Compose with Go, React/TypeScript, SQLite and LiveKit, with no mandatory paid services. AMD64 and ARM64 images have been built; ARM64 runtime validation is still pending. See the [release checklist](docs/ROADMAP.md#release-validation-order) for the remaining clean-host install, restore, browser and real-network call checks.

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
Issues, early-adopter reports, and small, in-scope pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report an issue and the AGPL-3.0-only contribution terms.

For development, read [AGENTS.md](AGENTS.md), the [product specification](docs/PRODUCT.md), [architecture](docs/ARCHITECTURE.md), [roadmap](docs/ROADMAP.md) and [decision log](docs/DECISIONS.md). Dependencies and their licenses are listed in [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md).

## License
Copyright (C) 2026 Chris Moore. Contributors retain copyright in their respective contributions.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, version 3 only (AGPL-3.0-only). It is distributed WITHOUT ANY WARRANTY; see [LICENSE](LICENSE) for details.

Bundled artwork has separate licenses documented in the [asset manifest](docs/DEPENDENCIES.md#asset-manifest). Optional paid managed hosting may be offered in the future, without restricting features for self-hosters.
