#!/usr/bin/env bash
# Installs a pinned gitleaks release into a bin directory after verifying its
# SHA-256 checksum. Usage: scripts/install-gitleaks.sh <bin-dir>
set -euo pipefail

version="8.30.1"
bin_dir="${1:?usage: $0 <bin-dir>}"

exe=""
ext="tar.gz"
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW* | MSYS* | CYGWIN*) os=windows exe=".exe" ext="zip" ;;
  *) echo "unsupported OS: $(uname -s); install gitleaks $version manually" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

if command -v gitleaks >/dev/null 2>&1 && [ "$(gitleaks version)" = "$version" ]; then
  echo "gitleaks $version already installed"
  exit 0
fi

tarball="gitleaks_${version}_${os}_${arch}.${ext}"
base="https://github.com/gitleaks/gitleaks/releases/download/v${version}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

curl -sSfL -o "$tmp/$tarball" "$base/$tarball"
curl -sSfL -o "$tmp/checksums.txt" "$base/gitleaks_${version}_checksums.txt"
expected="$(awk -v f="$tarball" '$2 == f { print $1 }' "$tmp/checksums.txt")"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$tarball" | awk '{ print $1 }')"
else
  actual="$(shasum -a 256 "$tmp/$tarball" | awk '{ print $1 }')"
fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "checksum mismatch for $tarball" >&2
  exit 1
fi

if [ "$ext" = zip ]; then
  unzip -q -o "$tmp/$tarball" "gitleaks${exe}" -d "$tmp"
else
  tar -xzf "$tmp/$tarball" -C "$tmp" gitleaks
fi
mkdir -p "$bin_dir"
install -m 0755 "$tmp/gitleaks${exe}" "$bin_dir/gitleaks${exe}"
echo "installed gitleaks $version to $bin_dir"
