#!/usr/bin/env bash
# Runs the Go server for development (make dev-server). When .env holds
# LiveKit credentials (make env) it enables media against the LiveKit
# container started by `make dev-livekit`.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi
if [[ -n "${GT_LIVEKIT_API_KEY:-}" ]]; then
  export GT_LIVEKIT_URL="${GT_LIVEKIT_URL:-ws://localhost:7880}"
  export GT_LIVEKIT_API_URL="http://127.0.0.1:7880"
fi
export GT_LOG_FORMAT=text GT_COOKIE_SECURE=false
exec go run ./cmd/gaming-table serve
