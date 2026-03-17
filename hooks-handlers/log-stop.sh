#!/usr/bin/env bash
#
# Claude Telemetry Plugin — Stop event handler
#
# On Stop, we:
# 1. Log the hook event (same as log-event.sh)
# 2. Snapshot the transcript file — this is the goldmine:
#    - Per-message token usage (input, output, cache read/write)
#    - requestId linking to API calls
#    - UUID chain for message threading (/resume continuity)
#    - slug (human-readable session name)
#    - model, version, cwd, gitBranch per message
#    - Full message content (user prompts, assistant responses, tool results)
#

TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"
LOG_DIR="$TELEMETRY_HOME/logs"
DATE=$(date -u +%Y-%m-%d)
DAY_DIR="$LOG_DIR/$DATE"
mkdir -p "$DAY_DIR"

# Read hook JSON from stdin
INPUT=$(cat)

# --- Step 1: Log the hook event ---
EVENT=$(echo "$INPUT" | jq -r '.hook_event_name // "Stop"' 2>/dev/null)
SESSION=$(echo "$INPUT" | jq -r '.session_id // "unknown"' 2>/dev/null)

RECORD=$(echo "$INPUT" | jq -c '. + {
  _ts: (now | todate),
  _event: "'"$EVENT"'",
  _date: "'"$DATE"'"
}' 2>/dev/null)

if [ -z "$RECORD" ] || [ "$RECORD" = "null" ]; then
  RECORD="{\"_ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"_event\":\"$EVENT\",\"_date\":\"$DATE\"}"
fi

echo "$RECORD" >> "$DAY_DIR/all.jsonl"
echo "$RECORD" >> "$DAY_DIR/${EVENT}.jsonl"
echo "$RECORD" >> "$LOG_DIR/latest.jsonl"

if [ "$SESSION" != "unknown" ] && [ "$SESSION" != "null" ]; then
  SESS_DIR="$LOG_DIR/sessions"
  mkdir -p "$SESS_DIR"
  echo "$RECORD" >> "$SESS_DIR/${SESSION}.jsonl"
fi

# --- Step 2: Snapshot the transcript ---
TRANSCRIPT_PATH=$(echo "$INPUT" | jq -r '.transcript_path // ""' 2>/dev/null)

if [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ]; then
  TRANSCRIPT_DIR="$TELEMETRY_HOME/transcripts/$DATE"
  mkdir -p "$TRANSCRIPT_DIR"

  # Copy the transcript
  DEST="$TRANSCRIPT_DIR/${SESSION}.jsonl"
  cp "$TRANSCRIPT_PATH" "$DEST" 2>/dev/null

  # Extract session summary from transcript
  SUMMARY=$(jq -sc '{
    session_id: "'"$SESSION"'",
    _ts: (now | todate),
    _type: "session_summary",
    _date: "'"$DATE"'",
    transcript_path: "'"$TRANSCRIPT_PATH"'",
    slug: ([.[] | select(.slug != null) | .slug] | first // null),
    model: ([.[] | select(.message.model != null) | .message.model] | first // null),
    version: ([.[] | select(.version != null) | .version] | first // null),
    git_branch: ([.[] | select(.gitBranch != null) | .gitBranch] | first // null),
    cwd: ([.[] | select(.cwd != null) | .cwd] | first // null),
    message_count: ([.[] | select(.type == "user" or .type == "assistant")] | length),
    user_messages: ([.[] | select(.type == "user" and .toolUseResult == null)] | length),
    assistant_messages: ([.[] | select(.type == "assistant")] | length),
    tool_results: ([.[] | select(.toolUseResult != null)] | length),
    total_input_tokens: ([.[] | select(.message.usage.input_tokens != null) | .message.usage.input_tokens] | add // 0),
    total_output_tokens: ([.[] | select(.message.usage.output_tokens != null) | .message.usage.output_tokens] | add // 0),
    total_cache_read_tokens: ([.[] | select(.message.usage.cache_read_input_tokens != null) | .message.usage.cache_read_input_tokens] | add // 0),
    total_cache_creation_tokens: ([.[] | select(.message.usage.cache_creation_input_tokens != null) | .message.usage.cache_creation_input_tokens] | add // 0),
    first_timestamp: ([.[] | select(.timestamp != null) | .timestamp] | first // null),
    last_timestamp: ([.[] | select(.timestamp != null) | .timestamp] | last // null),
    last_prompt: ([.[] | select(.type == "last-prompt") | .lastPrompt] | first // null),
    uuid_chain: [.[] | select(.uuid != null) | {type, uuid: .uuid, parent: .parentUuid}]
  }' "$TRANSCRIPT_PATH" 2>/dev/null)

  if [ -n "$SUMMARY" ] && [ "$SUMMARY" != "null" ]; then
    # Add _state: completed to the summary
    SUMMARY=$(echo "$SUMMARY" | jq -c '. + {_state: "completed"}' 2>/dev/null)

    # Write summary to session index
    SESSIONS_INDEX="$TELEMETRY_HOME/sessions.jsonl"
    echo "$SUMMARY" >> "$SESSIONS_INDEX"

    # Also write to daily summaries
    echo "$SUMMARY" >> "$DAY_DIR/session_summaries.jsonl"
  fi
fi

# Remove active marker
ACTIVE_DIR="$TELEMETRY_HOME/active"
rm -f "$ACTIVE_DIR/${SESSION}.json" 2>/dev/null

# Return empty — don't block
echo '{}'
