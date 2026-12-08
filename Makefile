# Local equivalents of the CI checks. Run `make help` for a summary.

SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
# Forward slashes so the path also works in Git Bash on Windows (no-op elsewhere).
GOBIN := $(subst \,/,$(shell go env GOPATH))/bin
GOLANGCI_LINT ?= $(shell command -v golangci-lint 2>/dev/null || echo $(GOBIN)/golangci-lint)
GOLANGCI_LINT_VERSION := v2.15.0
GITLEAKS ?= $(shell command -v gitleaks 2>/dev/null || echo $(GOBIN)/gitleaks)
BINARY := bin/gaming-table
NPM := npm --prefix web

.PHONY: help
help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

## ---- Setup ----

.PHONY: setup
setup: hooks ## Install frontend dependencies, the Playwright browser and Git hooks
	$(NPM) ci
	cd web && npx playwright install chromium

.PHONY: tools
tools: ## Install golangci-lint and gitleaks (pinned versions) into GOPATH/bin
	curl -sSfL https://golangci-lint.run/install.sh | sh -s -- -b "$(GOBIN)" $(GOLANGCI_LINT_VERSION)
	scripts/install-gitleaks.sh "$(GOBIN)"

.PHONY: hooks
hooks: ## Enable the repository's Git hooks (.githooks/pre-commit)
	git config core.hooksPath .githooks

## ---- Development ----

.PHONY: env
env: ## Create .env (if missing) and generate LiveKit credentials (never printed)
	scripts/generate-env.sh

.PHONY: dev-server
dev-server: ## Run the Go server on :8080 (API only; pair with dev-web; media if dev-livekit runs)
	scripts/dev-server.sh

.PHONY: dev-livekit
dev-livekit: env ## Run only LiveKit from Compose, for dev-server
	ip="$$(scripts/node-ip.sh)" && GT_LIVEKIT_NODE_IP="$$ip" docker compose up -d livekit

.PHONY: dev-web
dev-web: ## Run the Vite dev server on :5173 (proxies /api to :8080)
	$(NPM) run dev

.PHONY: run
run: build ## Build everything and run the server with the compiled frontend on :8080
	GT_LOG_FORMAT=text GT_COOKIE_SECURE=false GT_WEB_DIR=web/dist ./$(BINARY) serve

.PHONY: dm-create
dm-create: ## Create a DM account in ./data (prompts for username and password)
	@read -rp "Username: " u && go run ./cmd/gaming-table dm create "$$u"

## ---- Build ----

.PHONY: build
build: build-web build-server ## Build the frontend and server binary

.PHONY: build-web
build-web:
	$(NPM) run build

.PHONY: build-server
build-server:
	CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o $(BINARY) ./cmd/gaming-table

## ---- Checks ----

.PHONY: check
check: secrets lint test test-hooks build e2e ## Run everything CI runs (except the Docker image build)

.PHONY: secrets
secrets: ## Scan the full Git history and working tree for secrets (gitleaks)
	"$(GITLEAKS)" git --redact --no-banner .
	"$(GITLEAKS)" dir --redact --no-banner .

.PHONY: test-hooks
test-hooks: ## Run the pre-commit hook regression tests
	scripts/test-pre-commit.sh

.PHONY: lint
lint: lint-go lint-web ## Run all formatters (check mode) and linters

.PHONY: lint-go
lint-go:
	@unformatted="$$(gofmt -l cmd internal)"; if [ -n "$$unformatted" ]; then echo "gofmt needed:"; echo "$$unformatted"; exit 1; fi
	go mod tidy -diff
	go vet ./...
	"$(GOLANGCI_LINT)" run ./...

.PHONY: lint-web
lint-web:
	$(NPM) run format:check
	$(NPM) run lint
	$(NPM) run typecheck

.PHONY: fmt
fmt: ## Format Go and frontend sources
	gofmt -w cmd internal
	"$(GOLANGCI_LINT)" fmt ./...
	$(NPM) run format

.PHONY: test
test: test-go test-web ## Run unit and integration tests

.PHONY: test-go
test-go:
	go test -race -count=1 ./...

.PHONY: test-web
test-web:
	$(NPM) test

.PHONY: e2e
e2e: build-web ## Run Playwright end-to-end tests (starts a throwaway LiveKit if Docker is available)
	scripts/e2e.sh

## ---- Docker ----

.PHONY: docker-build
docker-build: ## Build the container image for the local platform
	docker build --build-arg VERSION=$(VERSION) -t gaming-table:dev .

.PHONY: up
up: env ## Build and start the Compose stack (local, or the remote install if enabled in .env)
	ip="$$(scripts/node-ip.sh)" && GT_VERSION=$(VERSION) GT_LIVEKIT_NODE_IP="$$ip" docker compose up --build -d --wait

.PHONY: down
down: ## Stop the Compose stack (data volume is kept)
	docker compose down

.PHONY: logs
logs: ## Follow Compose logs
	docker compose logs -f

.PHONY: clean
clean: ## Remove build output and test artifacts (keeps data/)
	rm -rf bin web/dist web/playwright-report web/test-results web/.e2e-data
