#!/usr/bin/env bash
set -euo pipefail

LABEL="com.boxing-mate.autodeploy"
PLIST_PATH="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG_PATH="${HOME}/Library/Logs/boxing-mate-autodeploy.log"
REPO_DIR="${BOXING_MATE_REPO_DIR:-${HOME}/projects/boxing-mate}"
case "$REPO_DIR" in
  /*) ;;
  *) REPO_DIR="${PWD}/${REPO_DIR}" ;;
esac
if [ -d "$REPO_DIR" ]; then
  REPO_DIR="$(cd "$REPO_DIR" && pwd -P)"
fi
DEPLOY_SCRIPT="${REPO_DIR}/scripts/mac-auto-deploy.sh"

usage() {
  printf 'Usage: %s [--uninstall]\n' "$(basename "$0")"
}

xml_escape() {
  printf '%s' "$1" | sed \
    -e 's/&/\&amp;/g' \
    -e 's/</\&lt;/g' \
    -e 's/>/\&gt;/g' \
    -e 's/"/\&quot;/g' \
    -e "s/'/\\&apos;/g"
}

MODE="install"
if [ "$#" -gt 1 ]; then
  usage >&2
  exit 1
fi
if [ "$#" -eq 1 ]; then
  case "$1" in
    --uninstall)
      MODE="uninstall"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Error: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
fi

DOMAIN_TARGET="gui/$(id -u)"

if [ "$MODE" = "uninstall" ]; then
  launchctl bootout "$DOMAIN_TARGET" "$PLIST_PATH" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  printf 'Uninstalled %s (%s)\n' "$LABEL" "$PLIST_PATH"
  exit 0
fi

if [ ! -f "$DEPLOY_SCRIPT" ]; then
  printf 'Error: deploy script not found: %s\n' "$DEPLOY_SCRIPT" >&2
  exit 1
fi
if [ ! -x "$DEPLOY_SCRIPT" ]; then
  printf 'Error: deploy script is not executable: %s\n' "$DEPLOY_SCRIPT" >&2
  exit 1
fi

mkdir -p "$(dirname "$PLIST_PATH")" "$(dirname "$LOG_PATH")"

ESCAPED_LABEL="$(xml_escape "$LABEL")"
ESCAPED_DEPLOY_SCRIPT="$(xml_escape "$DEPLOY_SCRIPT")"
ESCAPED_REPO_DIR="$(xml_escape "$REPO_DIR")"
ESCAPED_LOG_PATH="$(xml_escape "$LOG_PATH")"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${ESCAPED_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${ESCAPED_DEPLOY_SCRIPT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ESCAPED_REPO_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BOXING_MATE_REPO_DIR</key>
    <string>${ESCAPED_REPO_DIR}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>StandardOutPath</key>
  <string>${ESCAPED_LOG_PATH}</string>
  <key>StandardErrorPath</key>
  <string>${ESCAPED_LOG_PATH}</string>
</dict>
</plist>
EOF

launchctl bootout "$DOMAIN_TARGET" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "$DOMAIN_TARGET" "$PLIST_PATH"
printf 'Installed %s -> %s (logs: %s)\n' "$LABEL" "$PLIST_PATH" "$LOG_PATH"
