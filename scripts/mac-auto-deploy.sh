#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

REPO_DIR="${BOXING_MATE_REPO_DIR:-${HOME}/projects/boxing-mate}"
BRANCH="${BOXING_MATE_BRANCH:-main}"
LOCK_DIR="${BOXING_MATE_LOCK_DIR:-/tmp/com.boxing-mate.autodeploy.lock}"
DOCKER_BIN="${BOXING_MATE_DOCKER_BIN:-docker}"
PID_FILE="${LOCK_DIR}/pid"
LOCK_HELD=0

log() {
  printf '[%s] [boxing-mate-autodeploy] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

cleanup() {
  if [ "$LOCK_HELD" -eq 1 ]; then
    rm -f "$PID_FILE" 2>/dev/null || true
    rmdir "$LOCK_DIR" 2>/dev/null || true
    LOCK_HELD=0
  fi
}

trap cleanup EXIT INT TERM

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    LOCK_HELD=1
    printf '%s\n' "$$" > "$PID_FILE"
    return 0
  fi

  if [ -f "$PID_FILE" ]; then
    local existing_pid=""
    existing_pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
    case "$existing_pid" in
      ''|0|*[!0-9]*)
        return 1
        ;;
    esac

    if kill -0 "$existing_pid" 2>/dev/null; then
      return 1
    fi

    log "Recovering stale lock from dead PID ${existing_pid}"
    rm -f "$PID_FILE" 2>/dev/null || true
    rmdir "$LOCK_DIR" 2>/dev/null || true

    if mkdir "$LOCK_DIR" 2>/dev/null; then
      LOCK_HELD=1
      printf '%s\n' "$$" > "$PID_FILE"
      return 0
    fi
  fi

  return 1
}

# Validate branch name so it cannot be interpreted as a git flag.
case "$BRANCH" in
  ''|-*)
    log "Error: invalid BOXING_MATE_BRANCH: ${BRANCH}"
    exit 1
    ;;
esac

# Exit gracefully if the repository has not been cloned yet.
if [ ! -d "$REPO_DIR" ] || [ ! -e "${REPO_DIR}/.git" ]; then
  exit 0
fi

# Exit gracefully if Docker / Colima is not running yet (e.g. after reboot).
if ! command -v "$DOCKER_BIN" >/dev/null 2>&1 || ! "$DOCKER_BIN" info >/dev/null 2>&1; then
  exit 0
fi

if ! acquire_lock; then
  exit 0
fi

cd "$REPO_DIR"

if ! GIT_TERMINAL_PROMPT=0 git fetch origin "$BRANCH" --quiet; then
  log "Warning: git fetch origin ${BRANCH} failed; skipping this tick"
  exit 0
fi

LOCAL_SHA="$(git rev-parse HEAD)"
REMOTE_SHA="$(git rev-parse "origin/${BRANCH}")"

if [ "$LOCAL_SHA" = "$REMOTE_SHA" ]; then
  exit 0
fi

log "Update detected on ${BRANCH}: ${LOCAL_SHA} -> ${REMOTE_SHA}"
GIT_TERMINAL_PROMPT=0 git pull --ff-only origin "$BRANCH"
DEPLOYED_SHA="$(git rev-parse HEAD)"
log "Rebuilding and recreating containers for ${DEPLOYED_SHA}"
"$DOCKER_BIN" compose up -d --build --force-recreate
log "Deploy complete: ${DEPLOYED_SHA}"
