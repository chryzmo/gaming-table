#!/usr/bin/env bash
# Starts the server for the Playwright suite (webServer in
# web/playwright.config.ts): a fresh data directory, the e2e DM accounts
# created through the real CLI as an operator would, then `serve` in the
# foreground. Run from the repository root with the GT_* settings in the
# environment. GT_E2E_ACCOUNTS holds one "username:password" per line; these
# are throwaway test accounts only.
#
# A script rather than an inline command so that it runs the same under a
# POSIX shell and on Windows, where Playwright would otherwise use cmd.exe.
set -euo pipefail

data="web/.e2e-data"
bin="$data/gaming-table$(go env GOEXE)"

rm -rf "$data"
mkdir -p "$data"
go build -o "$bin" ./cmd/gaming-table
while IFS= read -r account; do
  [ -n "$account" ] || continue
  printf '%s\n' "${account#*:}" | "$bin" dm create "${account%%:*}" --password-stdin
done <<<"${GT_E2E_ACCOUNTS:-}"
exec "$bin" serve
