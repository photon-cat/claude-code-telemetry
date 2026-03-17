#!/usr/bin/env bash
#
# Launch Claude Code with full raw API telemetry.
#
# This starts the proxy, launches Claude Code through it,
# and cleans up the proxy on exit.
#
# Usage:
#   claude-with-telemetry             # interactive session
#   claude-with-telemetry -p "task"   # print mode
#   claude-with-telemetry --proxy-only  # just start proxy (for manual use)
#
# Env vars:
#   PROXY_PORT          — proxy port (default: 9876)
#   CLAUDE_TELEMETRY_HOME — log dir (default: ~/.claude-telemetry)
#

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROXY_PORT="${PROXY_PORT:-9876}"
export CLAUDE_TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"

cleanup() {
  if [ -n "$PROXY_PID" ]; then
    kill "$PROXY_PID" 2>/dev/null
    wait "$PROXY_PID" 2>/dev/null
  fi
}
trap cleanup EXIT

# Start proxy
PROXY_PORT="$PROXY_PORT" bun run "$SCRIPT_DIR/proxy.ts" &
PROXY_PID=$!
sleep 1

# Check proxy is alive
if ! kill -0 "$PROXY_PID" 2>/dev/null; then
  echo "Error: Proxy failed to start on port $PROXY_PORT" >&2
  exit 1
fi

if [ "$1" = "--proxy-only" ]; then
  echo "Proxy running on http://localhost:$PROXY_PORT (PID: $PROXY_PID)"
  echo "Run Claude Code with: ANTHROPIC_BASE_URL=http://localhost:$PROXY_PORT claude"
  echo "Logs: $CLAUDE_TELEMETRY_HOME/logs/raw-api/"
  echo "Press Ctrl+C to stop."
  wait "$PROXY_PID"
  exit 0
fi

echo "Telemetry proxy on :$PROXY_PORT → logs: $CLAUDE_TELEMETRY_HOME/logs/raw-api/" >&2

# Launch Claude Code through the proxy
ANTHROPIC_BASE_URL="http://localhost:$PROXY_PORT" claude "$@"
