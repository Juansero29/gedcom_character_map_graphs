#!/usr/bin/env bash
# Copy the Mac companion (code + live data + token) to THE-BEAST and start Docker.
# Does not stop the Mac server.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${BEAST_HOST:-192.168.1.99}"
USER_NAME="${BEAST_USER:-}"
REMOTE_DIR="${BEAST_DIR:-D:/Programs/xray-companion}"
HOST_PORT="${COMPANION_HOST_PORT:-3010}"

if [[ -z "$USER_NAME" ]]; then
  echo "Set BEAST_USER to the Windows account that accepts SSH." >&2
  exit 1
fi

SSH=(ssh -o BatchMode=yes -o ConnectTimeout=8 "${USER_NAME}@${HOST}")
RSYNC_SSH="ssh -o BatchMode=yes -o ConnectTimeout=8"

"${SSH[@]}" "echo beast_ok && hostname"

# Keep the Mac token and current live series. data/ stays out of git.
rsync -az --delete \
  -e "$RSYNC_SSH" \
  --exclude node_modules \
  --exclude .git \
  --exclude tmp-graph-analysis \
  --exclude .cursor \
  "$ROOT/" "${USER_NAME}@${HOST}:${REMOTE_DIR}/"

"${SSH[@]}" "cd '${REMOTE_DIR}' && set COMPANION_HOST_PORT=${HOST_PORT}&& docker compose up -d --build"

echo "THE-BEAST companion: http://${HOST}:${HOST_PORT}/?source=koreader&live=1"
echo "Mac companion left running on port 3000."
