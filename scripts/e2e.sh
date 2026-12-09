#!/usr/bin/env bash
# Runs the Playwright end-to-end tests (make e2e). Starts a throwaway LiveKit
# server for the voice/video tests, with one-off credentials that are never
# written to disk, and removes it afterwards.
#
# LiveKit runs with host networking on loopback-only ports that don't clash
# with `make dev-livekit` or `make up`, so it can deliver webhooks to the test
# server. That needs a Linux Docker engine (Linux, WSL, CI). Without Docker the
# voice/video tests are skipped locally; in CI they are required.
#
# Arguments are passed to Playwright (e.g. scripts/e2e.sh e2e/call.spec.ts).
set -euo pipefail
cd "$(dirname "$0")/.."

# The same pinned LiveKit image as the Compose stack (kept current by Dependabot).
image="$(sed -n 's/^ *image: *\(livekit\/livekit-server:.*\)$/\1/p' compose.yaml)"
[[ -n "$image" ]] || { echo "e2e: LiveKit image not found in compose.yaml" >&2; exit 1; }
name="gt-e2e-livekit-$$"
port="${GT_E2E_LIVEKIT_PORT:-7890}"
app_port="${GT_E2E_PORT:-4180}"

if [[ "${GT_E2E_MEDIA:-1}" != "0" ]] && docker info >/dev/null 2>&1; then
  key="e2e$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
  secret="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
  # Docker Desktop (Windows, macOS) runs containers in a VM, so host
  # networking does not reach this machine's loopback. There LiveKit's ports
  # are published on loopback instead, browsers are told to use 127.0.0.1,
  # and webhooks reach the test server through host.docker.internal.
  if [[ "$(docker info --format '{{.OperatingSystem}}' 2>/dev/null)" == "Docker Desktop" ]]; then
    bind="0.0.0.0"
    node_ip="
  node_ip: 127.0.0.1"
    app_host="host.docker.internal"
    network=(-p "127.0.0.1:${port}:${port}" -p "127.0.0.1:$((port + 1)):$((port + 1))"
      -p "127.0.0.1:51000-51049:51000-51049/udp")
    # Media through Docker Desktop's port forwarding is costly: with two
    # workers, tests with several live browsers overloaded the machine and
    # timed out or dropped audio. One worker passes reliably and is also
    # faster overall (about 2 minutes against 3-6 with two).
    export GT_E2E_WORKERS="${GT_E2E_WORKERS:-1}"
  else
    bind="127.0.0.1" node_ip="" app_host="127.0.0.1" network=(--network host)
  fi
  config="port: ${port}
bind_addresses: [${bind}]
rtc:
  tcp_port: $((port + 1))
  port_range_start: 51000
  port_range_end: 51049
  use_external_ip: false${node_ip}
  # Never hand browsers third-party STUN servers (LiveKit's default).
  stun_servers: [127.0.0.1:3478]
webhook:
  api_key: ${key}
  urls: [http://${app_host}:${app_port}/api/livekit/webhook]
logging:
  level: ${GT_E2E_LIVEKIT_LOG_LEVEL:-warn}"
  trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
  # MSYS_NO_PATHCONV stops Git Bash on Windows rewriting /tmp into a Windows
  # path; it has no effect elsewhere.
  MSYS_NO_PATHCONV=1 LIVEKIT_KEYS="${key}: ${secret}" LIVEKIT_CONFIG="$config" \
    docker run -d --rm --name "$name" "${network[@]}" --user 65532:65532 \
    --read-only --tmpfs /tmp --security-opt no-new-privileges --cap-drop ALL \
    -e LIVEKIT_KEYS -e LIVEKIT_CONFIG "$image" >/dev/null
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:${port}/" >/dev/null 2>&1; then break; fi
    sleep 0.5
  done
  if ! curl -fsS "http://127.0.0.1:${port}/" >/dev/null 2>&1; then
    docker logs "$name" >&2 || true
    echo "e2e: LiveKit did not start" >&2
    exit 1
  fi
  export GT_E2E_LIVEKIT_URL="ws://127.0.0.1:${port}"
  export GT_E2E_LIVEKIT_API_KEY="$key"
  export GT_E2E_LIVEKIT_API_SECRET="$secret"
elif [[ -n "${CI:-}" ]]; then
  echo "e2e: Docker is required in CI for the voice/video tests" >&2
  exit 1
else
  echo "e2e: Docker not available; voice/video tests will be skipped" >&2
fi

cd web
status=0
npx playwright test "$@" || status=$?
if [[ $status -ne 0 && -n "${GT_E2E_LIVEKIT_URL:-}" ]]; then
  echo "e2e: tests failed; LiveKit log (last 100 lines):" >&2
  docker logs --tail 100 "$name" >&2 || true
fi
exit "$status"
