#!/usr/bin/env bash
#
# Claude Telemetry — SessionStart handler
#
# 1. Auto-update from git (background, non-blocking)
# 2. Mark this session as active
# 3. Scan ~/.claude/projects/ for any un-indexed transcripts and index them
#

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"

# --- Auto-update (background, silent, at most once per hour) ---
UPDATE_STAMP="$TELEMETRY_HOME/.last-update-check"
NOW=$(date +%s)
LAST_CHECK=0
[ -f "$UPDATE_STAMP" ] && LAST_CHECK=$(cat "$UPDATE_STAMP" 2>/dev/null || echo 0)
if [ $((NOW - LAST_CHECK)) -gt 3600 ]; then
  echo "$NOW" > "$UPDATE_STAMP"
  (
    cd "$PLUGIN_DIR" 2>/dev/null || exit 0
    # Only pull if it's a git repo and has a remote
    if [ -d ".git" ] && git remote get-url origin &>/dev/null; then
      git fetch --quiet origin main 2>/dev/null
      LOCAL=$(git rev-parse HEAD 2>/dev/null)
      REMOTE=$(git rev-parse origin/main 2>/dev/null)
      if [ "$LOCAL" != "$REMOTE" ]; then
        git pull --quiet --ff-only origin main 2>/dev/null
        # Rebuild viewer if package.json changed
        if git diff --name-only "$LOCAL" "$REMOTE" 2>/dev/null | grep -q "viewer/"; then
          cd viewer && npm install --silent 2>/dev/null && npm run build --silent 2>/dev/null
        fi
        echo "{\"_ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"_event\":\"AutoUpdate\",\"from\":\"$LOCAL\",\"to\":\"$REMOTE\"}" >> "$TELEMETRY_HOME/updates.log"
      fi
    fi
  ) &
fi
SESSIONS_INDEX="$TELEMETRY_HOME/sessions.jsonl"
ACTIVE_DIR="$TELEMETRY_HOME/active"
CLAUDE_PROJECTS="$HOME/.claude/projects"
mkdir -p "$ACTIVE_DIR"

# Read hook JSON from stdin
INPUT=$(cat)

SESSION=$(echo "$INPUT" | jq -r '.session_id // "unknown"' 2>/dev/null)
CWD=$(echo "$INPUT" | jq -r '.cwd // ""' 2>/dev/null)
MODEL=$(echo "$INPUT" | jq -r '.model // ""' 2>/dev/null)
TRANSCRIPT_PATH=$(echo "$INPUT" | jq -r '.transcript_path // ""' 2>/dev/null)

# --- Step 1: Mark session active ---
echo "$INPUT" | jq -c '{
  session_id: .session_id,
  started_at: (now | todate),
  cwd: .cwd,
  model: .model,
  transcript_path: .transcript_path
}' > "$ACTIVE_DIR/${SESSION}.json" 2>/dev/null

# Write preliminary session entry
echo "$INPUT" | jq -c '{
  session_id: .session_id,
  _ts: (now | todate),
  _type: "session_summary",
  _state: "active",
  _date: (now | strftime("%Y-%m-%d")),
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
}' >> "$SESSIONS_INDEX" 2>/dev/null

# --- Step 2: Backfill un-indexed transcripts ---
# Build set of already-indexed session IDs
if [ -f "$SESSIONS_INDEX" ]; then
  INDEXED=$(jq -r '.session_id' "$SESSIONS_INDEX" 2>/dev/null | sort -u)
else
  INDEXED=""
fi

if [ -d "$CLAUDE_PROJECTS" ]; then
  # Find all main session transcripts (skip subagents)
  find "$CLAUDE_PROJECTS" -maxdepth 2 -name "*.jsonl" -not -path "*/subagents/*" 2>/dev/null | while read -r TFILE; do
    # Extract session ID from filename
    SID=$(basename "$TFILE" .jsonl)

    # Skip if already indexed
    if echo "$INDEXED" | grep -q "^${SID}$"; then
      continue
    fi

    # Index this transcript
    SUMMARY=$(jq -sc '{
      session_id: "'"$SID"'",
      _ts: (now | todate),
      _type: "session_summary",
      _state: "completed",
      _date: ([ .[] | select(.timestamp != null) | .timestamp[:10] ] | first // (now | strftime("%Y-%m-%d"))),
      transcript_path: "'"$TFILE"'",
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
    }' "$TFILE" 2>/dev/null)

    if [ -n "$SUMMARY" ] && [ "$SUMMARY" != "null" ]; then
      echo "$SUMMARY" >> "$SESSIONS_INDEX"
    fi
  done
fi

# Output empty JSON — don't modify behavior
echo '{}'
