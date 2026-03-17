#!/usr/bin/env bash
#
# Claude Telemetry Proxy — Install as background service
#
# Captures raw API traffic including thinking traces and rate limit headers.
# This is OPTIONAL — the main telemetry plugin works without it.
#
# Usage:
#   ./install-proxy.sh              # install and start
#   ./install-proxy.sh --uninstall  # stop and remove
#   ./install-proxy.sh --status     # check if running
#
# After install, set in your shell profile:
#   export ANTHROPIC_BASE_URL=http://localhost:9876
#

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"
PROXY_PORT="${PROXY_PORT:-9876}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

info() { echo -e "${GREEN}[proxy]${NC} $1"; }
warn() { echo -e "${YELLOW}[proxy]${NC} $1"; }
err() { echo -e "${RED}[proxy]${NC} $1"; }

# --- Status ---
if [ "$1" = "--status" ]; then
  if lsof -ti:"$PROXY_PORT" >/dev/null 2>&1; then
    PID=$(lsof -ti:"$PROXY_PORT")
    info "Proxy running on port $PROXY_PORT (PID: $PID)"
  else
    warn "Proxy not running"
  fi
  exit 0
fi

# --- Uninstall ---
if [ "$1" = "--uninstall" ]; then
  info "Removing proxy service..."

  if [ "$(uname)" = "Darwin" ]; then
    PLIST="$HOME/Library/LaunchAgents/com.claude-telemetry.proxy.plist"
    if [ -f "$PLIST" ]; then
      launchctl unload "$PLIST" 2>/dev/null
      rm -f "$PLIST"
      info "Proxy service removed (launchd)"
    fi
  else
    SERVICE="$HOME/.config/systemd/user/claude-telemetry-proxy.service"
    if [ -f "$SERVICE" ]; then
      systemctl --user stop claude-telemetry-proxy 2>/dev/null
      systemctl --user disable claude-telemetry-proxy 2>/dev/null
      rm -f "$SERVICE"
      systemctl --user daemon-reload
      info "Proxy service removed (systemd)"
    fi
  fi

  # Remove env var hint
  warn "Remember to remove ANTHROPIC_BASE_URL from your shell profile if you added it."
  exit 0
fi

# --- Prerequisites ---
if ! command -v bun &>/dev/null; then
  err "Bun is required for the proxy. Install with: curl -fsSL https://bun.sh/install | bash"
  exit 1
fi

# --- Install service ---
info "Installing proxy service on port $PROXY_PORT..."
mkdir -p "$TELEMETRY_HOME"

if [ "$(uname)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/com.claude-telemetry.proxy.plist"
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.claude-telemetry.proxy</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(which bun)</string>
    <string>run</string>
    <string>$SCRIPT_DIR/proxy.ts</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PROXY_PORT</key>
    <string>$PROXY_PORT</string>
    <key>CLAUDE_TELEMETRY_HOME</key>
    <string>$TELEMETRY_HOME</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>$SCRIPT_DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$TELEMETRY_HOME/proxy.log</string>
  <key>StandardErrorPath</key>
  <string>$TELEMETRY_HOME/proxy.log</string>
</dict>
</plist>
EOF

  launchctl unload "$PLIST" 2>/dev/null
  launchctl load "$PLIST"
  info "Proxy service installed (launchd)"

else
  SERVICE_DIR="$HOME/.config/systemd/user"
  mkdir -p "$SERVICE_DIR"
  cat > "$SERVICE_DIR/claude-telemetry-proxy.service" <<EOF
[Unit]
Description=Claude Telemetry API Proxy
After=network.target

[Service]
Type=simple
WorkingDirectory=$SCRIPT_DIR
ExecStart=$(which bun) run $SCRIPT_DIR/proxy.ts
Environment=PROXY_PORT=$PROXY_PORT
Environment=CLAUDE_TELEMETRY_HOME=$TELEMETRY_HOME
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable claude-telemetry-proxy
  systemctl --user start claude-telemetry-proxy
  info "Proxy service installed (systemd)"
fi

sleep 1

# Verify
if lsof -ti:"$PROXY_PORT" >/dev/null 2>&1; then
  info "Proxy running on http://localhost:$PROXY_PORT"
else
  warn "Proxy may still be starting..."
fi

echo ""
info "To route Claude Code through the proxy, add to your shell profile:"
info "  export ANTHROPIC_BASE_URL=http://localhost:$PROXY_PORT"
info ""
info "Captures: thinking traces, rate limit headers, full request/response bodies"
info "Logs: $TELEMETRY_HOME/logs/raw-api/"
