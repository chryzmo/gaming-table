#!/usr/bin/env bash
# Regression tests for .githooks/pre-commit and .githooks/commit-msg. Each case creates a commit in a
# throwaway repository and checks whether the hook allows or blocks it.
# Only the language-independent checks are exercised here; the Go and web
# steps reuse the same commands as `make lint test`.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
hooks="$repo_root/.githooks"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

passed=0
failures=0

new_repo() {
  rm -rf "$work/repo"
  git init -q "$work/repo"
  git -C "$work/repo" config user.name "Hook Test"
  git -C "$work/repo" config user.email "hook-test@example.invalid"
  git -C "$work/repo" config core.hooksPath "$hooks"
  git -C "$work/repo" config commit.gpgsign false
}

# expect <allow|block> <description> <setup command...>
expect() {
  local want="$1" desc="$2"
  shift 2
  new_repo
  (cd "$work/repo" && "$@")
  local got=allow
  if ! git -C "$work/repo" commit -q -m "${commit_message:-test}" >"$work/out" 2>&1; then
    got=block
  fi
  if [ "$got" = "$want" ]; then
    passed=$((passed + 1))
    printf 'ok    %-5s %s\n' "$want" "$desc"
  else
    failures=$((failures + 1))
    printf 'FAIL  %s: wanted %s, got %s\n' "$desc" "$want" "$got"
    sed 's/^/      | /' "$work/out"
  fi
}

add() { # add <path> <content>
  mkdir -p "$(dirname "$1")"
  printf '%s\n' "$2" >"$1"
  git add -- "$1"
}

# Built at runtime so this file contains no secret-shaped string.
fake_token="ghp""_$(printf 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8')"

expect allow "plain text file" add notes.txt "hello"
expect allow ".env.example" add .env.example "GT_LOG_LEVEL=info"
expect allow "path with spaces" add "dir with space/file.txt" "hello"
expect block ".env" add .env "GT_SECRET=x"
expect block ".env.production" add .env.production "GT_SECRET=x"
expect block "nested .env" add deploy/.env "GT_SECRET=x"
expect block "SQLite database" add data.db "x"
expect block "private key file" add server.key "x"
expect block "SSH key" add id_ed25519 "x"
expect block "local data directory" add data/state.txt "x"
expect block "node_modules" add web/node_modules/pkg/index.js "x"
expect block "trailing whitespace" add notes.txt "trailing   "
expect block "merge conflict marker" add notes.txt "$(printf '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> branch')"
expect block "GitHub token" add config.txt "token = \"$fake_token\""

script_mode() { # script_mode <644|755>
  add tool.sh "#!/bin/sh"
  git update-index --chmod="$([ "$1" = 755 ] && echo +x || echo -x)" tool.sh
}
expect block "shell script without executable bit" script_mode 644
expect allow "executable shell script" script_mode 755

big() { head -c $((1024 * 1024 + 1)) /dev/zero >big.bin && git add big.bin; }
expect block "file over 1 MiB" big

forbid() { # forbid <pattern> <path> <content>
  printf '# comment\n\n%s\n' "$1" >"$(git rev-parse --git-dir)/info/forbidden-patterns"
  add "$2" "$3"
}
expect block "local forbidden pattern in content" forbid 'private\.example\.org' notes.txt "see https://table.PRIVATE.example.org"
expect block "local forbidden pattern in file name" forbid 'secret-plans' docs/secret-plans.md "x"
expect allow "local patterns with comments/blank lines only match listed text" forbid 'private\.example\.org' notes.txt "hello"

commit_message="Deploy to table.private.example.org" \
  expect block "local forbidden pattern in commit message" forbid 'private\.example\.org' notes.txt "hello"
commit_message="Ordinary message" \
  expect allow "commit message without forbidden text" forbid 'private\.example\.org' notes.txt "hello"

printf '\n%d passed, %d failed\n' "$passed" "$failures"
[ "$failures" -eq 0 ]
