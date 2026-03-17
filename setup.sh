#!/usr/bin/env bash
#
# Claude Telemetry Plugin — Setup
#
# Installs hooks and sets up the data viewer as a background service.
#
# Usage:
#   ./setup.sh              # install everything
#   ./setup.sh --hooks-only # just install hooks (no viewer service)
#   ./setup.sh --uninstall  # remove hooks and viewer service
#

set -e

PLUGIN_DIR="$(cd "$(dirname "$0")" && pwd)"
TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"
VIEWER_PORT="${VIEWER_PORT:-3456}"
SETTINGS="$HOME/.claude/settings.json"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

info() { echo -e "${GREEN}[telemetry]${NC} $1"; }
warn() { echo -e "${YELLOW}[telemetry]${NC} $1"; }
err() { echo -e "${RED}[telemetry]${NC} $1"; }

# --- Uninstall ---
if [ "$1" = "--uninstall" ]; then
  info "Removing telemetry hooks from settings..."

  if [ -f "$SETTINGS" ]; then
    # Remove hooks section from settings.json
    TMP=$(mktemp)
    jq 'del(.hooks.SessionStart[] | select(.hooks[].command | contains("session-start.sh"))) |
        del(.hooks.Stop[] | select(.hooks[].command | contains("session-stop.sh"))) |
        if .hooks.SessionStart == [] then del(.hooks.SessionStart) else . end |
        if .hooks.Stop == [] then del(.hooks.Stop) else . end |
        if .hooks == {} then del(.hooks) else . end' "$SETTINGS" > "$TMP" 2>/dev/null && mv "$TMP" "$SETTINGS"
    info "Hooks removed from $SETTINGS"
  fi

  # Remove viewer service
  if [ "$(uname)" = "Darwin" ]; then
    PLIST="$HOME/Library/LaunchAgents/com.claude-telemetry.viewer.plist"
    if [ -f "$PLIST" ]; then
      launchctl unload "$PLIST" 2>/dev/null
      rm -f "$PLIST"
      info "Viewer service removed (launchd)"
    fi
  else
    SERVICE="$HOME/.config/systemd/user/claude-telemetry-viewer.service"
    if [ -f "$SERVICE" ]; then
      systemctl --user stop claude-telemetry-viewer 2>/dev/null
      systemctl --user disable claude-telemetry-viewer 2>/dev/null
      rm -f "$SERVICE"
      systemctl --user daemon-reload
      info "Viewer service removed (systemd)"
    fi
  fi

  info "Uninstall complete. Data in $TELEMETRY_HOME is preserved."
  exit 0
fi

# --- Prerequisites ---
if ! command -v jq &>/dev/null; then
  err "jq is required. Install with: brew install jq (macOS) or apt install jq (Linux)"
  exit 1
fi

if ! command -v node &>/dev/null; then
  err "Node.js is required for the viewer. Install from https://nodejs.org"
  exit 1
fi

# --- Install hooks ---
info "Installing telemetry hooks..."

mkdir -p "$TELEMETRY_HOME" "$(dirname "$SETTINGS")"

# Ensure handlers are executable
chmod +x "$PLUGIN_DIR/hooks-handlers/session-start.sh" "$PLUGIN_DIR/hooks-handlers/session-stop.sh"

# Add hooks to settings.json
if [ ! -f "$SETTINGS" ]; then
  echo '{}' > "$SETTINGS"
fi

# Merge hooks into existing settings
TMP=$(mktemp)
jq --arg start_cmd "$PLUGIN_DIR/hooks-handlers/session-start.sh" \
   --arg stop_cmd "$PLUGIN_DIR/hooks-handlers/session-stop.sh" '
  .hooks.SessionStart = ((.hooks.SessionStart // []) | [.[] | select(.hooks[].command | contains("session-start.sh") | not)] + [{
    "hooks": [{"type": "command", "command": $start_cmd, "timeout": 30}]
  }]) |
  .hooks.Stop = ((.hooks.Stop // []) | [.[] | select(.hooks[].command | contains("session-stop.sh") | not)] + [{
    "hooks": [{"type": "command", "command": $stop_cmd, "timeout": 15}]
  }])
' "$SETTINGS" > "$TMP" && mv "$TMP" "$SETTINGS"

info "Hooks installed in $SETTINGS"

if [ "$1" = "--hooks-only" ]; then
  info "Hooks-only install complete."
  info "Start a new Claude Code session to begin collecting telemetry."
  exit 0
fi

# --- Build viewer ---
info "Installing viewer dependencies..."
cd "$PLUGIN_DIR/viewer"
npm install --silent 2>&1 | tail -1
npm run build --silent 2>&1 | tail -1
info "Viewer built."

# --- Install viewer service ---
if [ "$(uname)" = "Darwin" ]; then
  # macOS — launchd
  PLIST="$HOME/Library/LaunchAgents/com.claude-telemetry.viewer.plist"
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.claude-telemetry.viewer</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(which node)</string>
    <string>$PLUGIN_DIR/viewer/.next/standalone/server.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key>
    <string>$VIEWER_PORT</string>
    <key>HOSTNAME</key>
    <string>localhost</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>$PLUGIN_DIR/viewer</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$TELEMETRY_HOME/viewer.log</string>
  <key>StandardErrorPath</key>
  <string>$TELEMETRY_HOME/viewer.log</string>
</dict>
</plist>
EOF

  launchctl unload "$PLIST" 2>/dev/null
  launchctl load "$PLIST"
  info "Viewer service installed (launchd) — http://localhost:$VIEWER_PORT"

else
  # Linux — systemd user service
  SERVICE_DIR="$HOME/.config/systemd/user"
  mkdir -p "$SERVICE_DIR"
  cat > "$SERVICE_DIR/claude-telemetry-viewer.service" <<EOF
[Unit]
Description=Claude Telemetry Viewer
After=network.target

[Service]
Type=simple
WorkingDirectory=$PLUGIN_DIR/viewer
ExecStart=$(which node) $PLUGIN_DIR/viewer/.next/standalone/server.js
Environment=PORT=$VIEWER_PORT
Environment=HOSTNAME=localhost
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable claude-telemetry-viewer
  systemctl --user start claude-telemetry-viewer
  info "Viewer service installed (systemd) — http://localhost:$VIEWER_PORT"
fi

echo ""
info "Setup complete!"
info "  Hooks: SessionStart + Stop in $SETTINGS"
info "  Viewer: http://localhost:$VIEWER_PORT"
info "  Data: $TELEMETRY_HOME"
info ""
info "Start a new Claude Code session to begin collecting telemetry."
info "All prior sessions (~/.claude/projects/) will be backfilled on first run."
