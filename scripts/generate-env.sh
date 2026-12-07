#!/usr/bin/env bash
# Creates .env from .env.example if missing, and fills in LiveKit API
# credentials if they are empty. Never prints the secret. Safe to rerun.
set -euo pipefail
cd "$(dirname "$0")/.."

env_file=${1:-.env}
if [[ ! -f "$env_file" ]]; then
  cp .env.example "$env_file"
  chmod 600 "$env_file"
  echo "Created $env_file from .env.example."
fi

random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

current() { sed -n "s/^$1=//p" "$env_file" | tail -n 1; }

set_value() {
  local name=$1 value=$2 tmp
  tmp=$(mktemp)
  if grep -q "^$name=" "$env_file"; then
    awk -v n="$name" -v v="$value" 'BEGIN { FS = OFS = "=" } $1 == n { print n "=" v; next } { print }' "$env_file" >"$tmp"
  else
    cat "$env_file" >"$tmp"
    printf '%s=%s\n' "$name" "$value" >>"$tmp"
  fi
  cat "$tmp" >"$env_file"
  rm -f "$tmp"
}

if [[ -z "$(current GT_LIVEKIT_API_KEY)" ]]; then
  set_value GT_LIVEKIT_API_KEY "gt$(random_hex 6)"
  echo "Generated GT_LIVEKIT_API_KEY."
fi
if [[ -z "$(current GT_LIVEKIT_API_SECRET)" ]]; then
  set_value GT_LIVEKIT_API_SECRET "$(random_hex 32)"
  echo "Generated GT_LIVEKIT_API_SECRET (kept only in $env_file)."
fi
