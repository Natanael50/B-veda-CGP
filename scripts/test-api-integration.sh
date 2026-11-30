#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUN_BIN="${BUN_BIN:-$HOME/.bun/bin/bun}"
if [[ ! -x "$BUN_BIN" ]]; then
  echo "Bun no está disponible en $BUN_BIN" >&2
  exit 1
fi
TMP_DIR="$(mktemp -d /tmp/aegis-vault-api-test.XXXXXX)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT
export DATABASE_URL="file:$TMP_DIR/test.sqlite"
export AEGIS_UPLOAD_ROOT="$TMP_DIR/uploads"
cd "$ROOT"
./node_modules/.bin/prisma db push --schema prisma/schema.prisma --skip-generate
"$BUN_BIN" test
