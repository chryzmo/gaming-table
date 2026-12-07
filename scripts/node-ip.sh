#!/usr/bin/env bash
# Prints the IPv4 address LiveKit advertises to browsers for media (WebRTC).
# Browsers don't send media to loopback addresses, so a local stack needs the
# machine's own network address. GT_LIVEKIT_NODE_IP in the environment or in
# .env wins; otherwise the address of the default route is detected (no
# network traffic is sent). Falls back to 127.0.0.1, with a warning.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -n "${GT_LIVEKIT_NODE_IP:-}" ]]; then
  echo "$GT_LIVEKIT_NODE_IP"
  exit 0
fi
configured=""
if [[ -f .env ]]; then
  configured="$(sed -n 's/^GT_LIVEKIT_NODE_IP=\(..*\)$/\1/p' .env | tail -n 1)"
fi
if [[ -n "$configured" ]]; then
  echo "$configured"
  exit 0
fi

if [[ -f .env ]] && grep -q '^COMPOSE_FILE=.*compose\.remote\.yaml' .env; then
  # A cloud server's own interface often has a private address behind 1:1
  # NAT; only the operator knows the public one.
  echo "node-ip: remote install: set GT_LIVEKIT_NODE_IP in .env to this server's public IPv4 address (docs/REMOTE-INSTALL.md)" >&2
  exit 1
fi

ip=""
if command -v ip >/dev/null 2>&1; then
  ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
elif command -v route >/dev/null 2>&1 && command -v ipconfig >/dev/null 2>&1; then
  iface="$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}')"
  if [[ -n "$iface" ]]; then
    ip="$(ipconfig getifaddr "$iface" 2>/dev/null || true)"
  fi
fi
if [[ -z "$ip" ]]; then
  echo "node-ip: could not detect this machine's address; set GT_LIVEKIT_NODE_IP in .env. Voice and video won't connect with 127.0.0.1." >&2
  ip="127.0.0.1"
fi
echo "$ip"
