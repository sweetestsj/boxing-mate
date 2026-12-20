#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

REPO_DIR="${BOXING_MATE_REPO_DIR:-${HOME}/projects/boxing-mate}"
BRANCH="${BOXING_MATE_BRANCH-main}"
LOCK_DIR="${BOXING_MATE_LOCK_DIR:-/tmp/com.boxing-mate.autodeploy.lock}"
DOCKER_BIN="${BOXING_MATE_DOCKER_BIN:-docker}"

# Canonicalize relative lock path before cd so cleanup() always removes the created lock dir.
case "$LOCK_DIR" in
  /*) ;;
  *) LOCK_DIR="${PWD}/${LOCK_DIR}" ;;
esac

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

trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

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

# Strictly validate branch name to prevent flag or refspec injection (e.g. "+main:refs/heads/target").
case "$BRANCH" in
  ''|-*|refs/*|/*|*/|*[!A-Za-z0-9._/-]*)
    log "Error: invalid BOXING_MATE_BRANCH: ${BRANCH}"
    exit 1
    ;;
esac
if ! git check-ref-format --branch "$BRANCH" >/dev/null 2>&1; then
  log "Error: invalid BOXING_MATE_BRANCH: ${BRANCH}"
  exit 1
fi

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

if ! GIT_TERMINAL_PROMPT=0 git fetch origin "refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}" --quiet; then
  log "Warning: git fetch origin ${BRANCH} failed; skipping this tick"
  exit 0
fi

LOCAL_SHA="$(git rev-parse HEAD)"
REMOTE_SHA="$(git rev-parse "refs/remotes/origin/${BRANCH}")"

if [ "$LOCAL_SHA" = "$REMOTE_SHA" ]; then
  exit 0
fi

log "Update detected on ${BRANCH}: ${LOCAL_SHA} -> ${REMOTE_SHA}"
GIT_TERMINAL_PROMPT=0 git pull --ff-only origin "$BRANCH"
DEPLOYED_SHA="$(git rev-parse HEAD)"
log "Rebuilding and recreating containers for ${DEPLOYED_SHA}"
"$DOCKER_BIN" compose up -d --build --force-recreate
log "Deploy complete: ${DEPLOYED_SHA}"
