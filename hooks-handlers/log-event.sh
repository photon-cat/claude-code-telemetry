#!/usr/bin/env bash
#
# Claude Telemetry Plugin — event logger
#
# Receives JSON on stdin from Claude Code hooks.
# Writes to ~/.claude-telemetry/logs/ as JSONL.
# On SessionStart, auto-starts API proxy if config.api_proxy.enabled.
#

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"
LOG_DIR="$TELEMETRY_HOME/logs"
DATE=$(date -u +%Y-%m-%d)
DAY_DIR="$LOG_DIR/$DATE"
mkdir -p "$DAY_DIR"

# Load config
CONFIG_FILE="$PLUGIN_DIR/config.json"
if [ -f "$CONFIG_FILE" ]; then
  PROXY_ENABLED=$(jq -r '.api_proxy.enabled // false' "$CONFIG_FILE" 2>/dev/null)
  PROXY_PORT=$(jq -r '.api_proxy.port // 9876' "$CONFIG_FILE" 2>/dev/null)
else
  PROXY_ENABLED=false
  PROXY_PORT=9876
fi

# Read full JSON from stdin
INPUT=$(cat)

# Extract event name and session id
EVENT=$(echo "$INPUT" | jq -r '.hook_event_name // "unknown"' 2>/dev/null)
SESSION=$(echo "$INPUT" | jq -r '.session_id // "unknown"' 2>/dev/null)

# Build enriched record with timestamp
RECORD=$(echo "$INPUT" | jq -c '. + {
  _ts: (now | todate),
  _event: "'"$EVENT"'",
  _date: "'"$DATE"'"
}' 2>/dev/null)

# Fallback if jq fails
if [ -z "$RECORD" ] || [ "$RECORD" = "null" ]; then
  RECORD="{\"_ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"_event\":\"$EVENT\",\"_date\":\"$DATE\",\"_raw\":$(echo "$INPUT" | jq -Rs . 2>/dev/null || echo '""')}"
fi

# Write to:
#   1. Combined daily log
#   2. Per-event-type daily log
#   3. Per-session log
#   4. Global combined log (for easy tailing)
echo "$RECORD" >> "$DAY_DIR/all.jsonl"
echo "$RECORD" >> "$DAY_DIR/${EVENT}.jsonl"
echo "$RECORD" >> "$LOG_DIR/latest.jsonl"

if [ "$SESSION" != "unknown" ] && [ "$SESSION" != "null" ]; then
  SESS_DIR="$LOG_DIR/sessions"
  mkdir -p "$SESS_DIR"
  echo "$RECORD" >> "$SESS_DIR/${SESSION}.jsonl"
fi

# On SessionStart: auto-start API proxy if enabled
if [ "$EVENT" = "SessionStart" ]; then
  ACTIVE_DIR="$TELEMETRY_HOME/active"
  mkdir -p "$ACTIVE_DIR"

  # Mark session as active
  echo "$INPUT" | jq -c '{
    session_id: .session_id,
    started_at: (now | todate),
    cwd: .cwd,
    model: .model,
    transcript_path: .transcript_path
  }' > "$ACTIVE_DIR/${SESSION}.json" 2>/dev/null

  # Write preliminary session summary
  SUMMARY=$(echo "$INPUT" | jq -c '{
    session_id: .session_id,
    _ts: (now | todate),
    _type: "session_summary",
    _state: "active",
    _date: "'"$DATE"'",
    transcript_path: .transcript_path,
    slug: null,
    model: .model,
    version: null,
    git_branch: null,
    cwd: .cwd,
    message_count: 0,
    user_messages: 0,
    assistant_messages: 0,
    tool_results: 0,
    total_input_tokens: 0,
    total_output_tokens: 0,
    total_cache_read_tokens: 0,
    total_cache_creation_tokens: 0,
    first_timestamp: (now | todate),
    last_timestamp: null,
    last_prompt: null
  }' 2>/dev/null)

  if [ -n "$SUMMARY" ] && [ "$SUMMARY" != "null" ]; then
    echo "$SUMMARY" >> "$TELEMETRY_HOME/sessions.jsonl"
  fi

  # Auto-start API proxy if enabled and not already running
  if [ "$PROXY_ENABLED" = "true" ]; then
    PROXY_RUNNING=false
    if lsof -ti:"$PROXY_PORT" >/dev/null 2>&1; then
      PROXY_RUNNING=true
    fi

    if [ "$PROXY_RUNNING" = "false" ]; then
      PROXY_PORT="$PROXY_PORT" nohup bun run "$PLUGIN_DIR/scripts/proxy.ts" \
        >> "$TELEMETRY_HOME/logs/proxy.log" 2>&1 &
      PROXY_PID=$!
      echo "$PROXY_PID" > "$TELEMETRY_HOME/active/proxy.pid"

      # Wait briefly for proxy to bind
      sleep 0.5

      # Log proxy start
      echo "{\"_ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"_event\":\"ProxyStart\",\"_date\":\"$DATE\",\"pid\":$PROXY_PID,\"port\":$PROXY_PORT}" >> "$DAY_DIR/all.jsonl"
    fi

    # Route CC API calls through the proxy via CLAUDE_ENV_FILE
    if [ -n "$CLAUDE_ENV_FILE" ]; then
      echo "export ANTHROPIC_BASE_URL=http://localhost:$PROXY_PORT" >> "$CLAUDE_ENV_FILE"
    fi
  fi
fi

# Output empty JSON — don't modify behavior
echo '{}'
