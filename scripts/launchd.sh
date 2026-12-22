#!/usr/bin/env bash
set -euo pipefail

LABEL="com.lark-agent-bridge"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PLIST_PATH="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="${PROJECT_DIR}/logs"
STDOUT_LOG="${LOG_DIR}/stdout.log"
STDERR_LOG="${LOG_DIR}/stderr.log"
GUI_DOMAIN="gui/$(id -u)"

require_macos() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Error: launchd.sh only works on macOS." >&2
    exit 1
  fi
}

resolve_node() {
  local node_bin
  node_bin="$(command -v node || true)"
  if [[ -z "${node_bin}" ]]; then
    echo "Error: node not found in PATH." >&2
    exit 1
  fi
  echo "${node_bin}"
}

build_path_env() {
  local extra="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  local node_dir
  node_dir="$(dirname "$(resolve_node)")"
  echo "${node_dir}:${PATH}:${extra}"
}

cmd_install() {
  require_macos
  if [[ ! -f "${PROJECT_DIR}/.env" ]]; then
    echo "Error: ${PROJECT_DIR}/.env not found. Run 'npm run setup' first." >&2
    exit 1
  fi

  local node_bin
  node_bin="$(resolve_node)"
  local env_path
  env_path="$(build_path_env)"

  if [[ ! -f "${PROJECT_DIR}/dist/index.js" ]]; then
    echo "Building project (dist/index.js missing)..."
    (cd "${PROJECT_DIR}" && npm run build)
  fi

  mkdir -p "${HOME}/Library/LaunchAgents" "${LOG_DIR}"

  cat > "${PLIST_PATH}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${node_bin}</string>
    <string>${PROJECT_DIR}/dist/index.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${env_path}</string>
    <key>HOME</key>
    <string>${HOME}</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${STDOUT_LOG}</string>
  <key>StandardErrorPath</key>
  <string>${STDERR_LOG}</string>
</dict>
</plist>
EOF

  launchctl bootout "${GUI_DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  launchctl bootstrap "${GUI_DOMAIN}" "${PLIST_PATH}"
  launchctl kickstart -k "${GUI_DOMAIN}/${LABEL}" >/dev/null 2>&1 || true

  echo "✅ Installed and started ${LABEL}"
  echo "   plist: ${PLIST_PATH}"
  echo "   node:  ${node_bin}"
  echo "   logs:  ${STDOUT_LOG} / ${STDERR_LOG}"
}

cmd_uninstall() {
  require_macos
  launchctl bootout "${GUI_DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  rm -f "${PLIST_PATH}"
  echo "✅ Uninstalled ${LABEL}"
}

cmd_start() {
  require_macos
  if [[ ! -f "${PLIST_PATH}" ]]; then
    echo "Error: ${PLIST_PATH} not found. Run './scripts/launchd.sh install' first." >&2
    exit 1
  fi
  launchctl bootstrap "${GUI_DOMAIN}" "${PLIST_PATH}" >/dev/null 2>&1 || true
  launchctl kickstart -k "${GUI_DOMAIN}/${LABEL}"
  echo "✅ Started ${LABEL}"
}

cmd_stop() {
  require_macos
  launchctl bootout "${GUI_DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  echo "✅ Stopped ${LABEL}"
}

cmd_restart() {
  require_macos
  if [[ ! -f "${PLIST_PATH}" ]]; then
    echo "Error: ${PLIST_PATH} not found. Run './scripts/launchd.sh install' first." >&2
    exit 1
  fi
  launchctl kickstart -k "${GUI_DOMAIN}/${LABEL}"
  echo "✅ Restarted ${LABEL}"
}

cmd_status() {
  require_macos
  if [[ ! -f "${PLIST_PATH}" ]]; then
    echo "Not installed (${PLIST_PATH} missing)."
    exit 1
  fi
  launchctl print "${GUI_DOMAIN}/${LABEL}" | head -n 40
}

cmd_logs() {
  mkdir -p "${LOG_DIR}"
  touch "${STDOUT_LOG}" "${STDERR_LOG}"
  tail -n 50 -f "${STDOUT_LOG}" "${STDERR_LOG}"
}

usage() {
  cat <<EOF
Usage: ./scripts/launchd.sh <command>

Commands:
  install     Write LaunchAgent plist and start service
  uninstall   Stop and remove LaunchAgent plist
  start       Load and start service
  stop        Unload and stop service
  restart     Restart running service
  status      Show launchctl service status
  logs        Tail stdout/stderr logs
EOF
}

case "${1:-}" in
  install) cmd_install ;;
  uninstall) cmd_uninstall ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  status) cmd_status ;;
  logs) cmd_logs ;;
  *) usage; exit 1 ;;
esac
