#!/usr/bin/env bash
#
# Claude Telemetry — Stop handler
#
# 1. Index the current session's transcript (final version with full stats)
# 2. Remove active marker
#

TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"
SESSIONS_INDEX="$TELEMETRY_HOME/sessions.jsonl"
ACTIVE_DIR="$TELEMETRY_HOME/active"

# Read hook JSON from stdin
INPUT=$(cat)

SESSION=$(echo "$INPUT" | jq -r '.session_id // "unknown"' 2>/dev/null)
TRANSCRIPT_PATH=$(echo "$INPUT" | jq -r '.transcript_path // ""' 2>/dev/null)

# --- Step 1: Index transcript ---
if [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ]; then
  SUMMARY=$(jq -sc '{
    session_id: "'"$SESSION"'",
    _ts: (now | todate),
    _type: "session_summary",
    _state: "completed",
    _date: ([ .[] | select(.timestamp != null) | .timestamp[:10] ] | first // (now | strftime("%Y-%m-%d"))),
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
    last_prompt: ([.[] | select(.type == "last-prompt") | .lastPrompt] | first // null)
  }' "$TRANSCRIPT_PATH" 2>/dev/null)

  if [ -n "$SUMMARY" ] && [ "$SUMMARY" != "null" ]; then
    echo "$SUMMARY" >> "$SESSIONS_INDEX"
  fi
fi

# --- Step 2: Remove active marker ---
rm -f "$ACTIVE_DIR/${SESSION}.json" 2>/dev/null

# Output empty JSON — don't modify behavior
echo '{}'
