#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════════════
#  AUTO-DEV self-update wrapper (called by src/lib/autodev.ts via `sudo -n`)
#
#  Usage: sudo bash deploy/autodev-update.sh <PREV_COMMIT>
#  Runs the standard update.sh (pull → build → prisma push → restart → health
#  check). If ANY step fails, roll the repo back to PREV_COMMIT and rebuild so
#  the running service keeps serving known-good code. The boot-time check in
#  autodev.ts reports the release (or the rollback) to Telegram.
# ══════════════════════════════════════════════════════════════════════════════
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-$(dirname "$SCRIPT_DIR")}"
PREV="${1:-}"

echo "[autodev] self-update starting (repo: $APP_DIR, rollback target: ${PREV:-origin/main~1})"

if bash "$SCRIPT_DIR/update.sh"; then
  echo "[autodev] self-update OK"
  exit 0
fi

echo "[autodev] update.sh FAILED — rolling back to ${PREV:-origin/main~1}"
cd "$APP_DIR" || exit 1
if [[ -n "$PREV" ]] && git cat-file -e "$PREV" 2>/dev/null; then
  git reset --hard "$PREV"
else
  git reset --hard origin/main~1
fi
git clean -fd
export PATH="/usr/local/bin:$HOME/.bun/bin:$PATH"
bun run build || echo "[autodev] rollback build failed — leaving previous .next in place"
echo "[autodev] rollback complete — service continues on the previous release"
exit 1
