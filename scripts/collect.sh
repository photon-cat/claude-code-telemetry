#!/usr/bin/env bash
#
# Spool Claude Code on a batch of test problems and collect telemetry.
#
# Usage:
#   collect.sh problems.txt                    # hooks only
#   collect.sh problems.txt --with-proxy       # hooks + raw API capture
#   collect.sh problems.txt --with-proxy --model claude-sonnet-4-6
#   collect.sh --resume <session-id> problems.txt  # continue a session across problems
#
# problems.txt format (one prompt per line, # for comments):
#   Read vendor/commaai/controllers/pid.py and explain the PID gains
#   # this is a comment
#   Write a unit test for src/controllers/hybrid.py
#
# Output: ~/.claude-telemetry/runs/<run-id>/
#

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
export CLAUDE_TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"

# Parse args
PROBLEMS_FILE=""
WITH_PROXY=false
MODEL=""
RESUME_SID=""
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-proxy) WITH_PROXY=true; shift ;;
    --model) MODEL="$2"; shift 2 ;;
    --resume) RESUME_SID="$2"; shift 2 ;;
    --*) EXTRA_ARGS+=("$1"); shift ;;
    *)
      if [ -z "$PROBLEMS_FILE" ]; then
        PROBLEMS_FILE="$1"
      else
        EXTRA_ARGS+=("$1")
      fi
      shift ;;
  esac
done

if [ -z "$PROBLEMS_FILE" ] || [ ! -f "$PROBLEMS_FILE" ]; then
  echo "Usage: collect.sh <problems.txt> [--with-proxy] [--model <model>] [--resume <session-id>]"
  exit 1
fi

# Setup run directory
RUN_ID="run-$(date +%Y%m%d-%H%M%S)"
RUN_DIR="$CLAUDE_TELEMETRY_HOME/runs/$RUN_ID"
mkdir -p "$RUN_DIR"

# Copy problems file into run
cp "$PROBLEMS_FILE" "$RUN_DIR/problems.txt"

echo "=== Claude Code Telemetry Collection ==="
echo "Run ID:    $RUN_ID"
echo "Problems:  $PROBLEMS_FILE"
echo "Proxy:     $WITH_PROXY"
echo "Model:     ${MODEL:-default}"
echo "Output:    $RUN_DIR"
echo ""

# Start proxy if requested
PROXY_PID=""
if $WITH_PROXY; then
  lsof -ti:9876 | xargs kill 2>/dev/null || true
  sleep 1
  PROXY_PORT=9876 bun run "$SCRIPT_DIR/proxy.ts" &
  PROXY_PID=$!
  sleep 1
  if ! kill -0 "$PROXY_PID" 2>/dev/null; then
    echo "ERROR: Proxy failed to start"
    exit 1
  fi
  echo "Proxy started (PID: $PROXY_PID)"
fi

cleanup() {
  if [ -n "$PROXY_PID" ]; then
    kill "$PROXY_PID" 2>/dev/null
    wait "$PROXY_PID" 2>/dev/null
  fi
}
trap cleanup EXIT

# Build claude args
CLAUDE_ARGS=(--plugin-dir "$PLUGIN_DIR" --print)
if [ -n "$MODEL" ]; then
  CLAUDE_ARGS+=(--model "$MODEL")
fi
CLAUDE_ARGS+=("${EXTRA_ARGS[@]}")

ENV_ARGS=()
if $WITH_PROXY; then
  ENV_ARGS=(env ANTHROPIC_BASE_URL="http://localhost:9876")
fi

# Run each problem
IDX=0
TOTAL=$(grep -cv '^\s*#\|^\s*$' "$PROBLEMS_FILE" || echo 0)
SESSION_ID="$RESUME_SID"

echo ""
echo "Running $TOTAL problems..."
echo ""

while IFS= read -r PROMPT; do
  # Skip comments and blank lines
  [[ "$PROMPT" =~ ^[[:space:]]*# ]] && continue
  [[ -z "${PROMPT// }" ]] && continue

  IDX=$((IDX + 1))
  echo "────────────────────────────────────────"
  echo "[$IDX/$TOTAL] $(echo "$PROMPT" | head -c 80)"
  echo "────────────────────────────────────────"

  START_TIME=$(date +%s)

  # Build per-problem args
  PROBLEM_ARGS=("${CLAUDE_ARGS[@]}")
  if [ -n "$SESSION_ID" ]; then
    PROBLEM_ARGS+=(--resume "$SESSION_ID")
  fi

  # Run claude
  OUTPUT=$("${ENV_ARGS[@]}" /opt/homebrew/bin/claude "${PROBLEM_ARGS[@]}" -p "$PROMPT" 2>&1) || true
  END_TIME=$(date +%s)
  DURATION=$((END_TIME - START_TIME))

  # Extract session ID from latest SessionStart
  PROBLEM_SID=$(tail -20 "$CLAUDE_TELEMETRY_HOME/logs/latest.jsonl" 2>/dev/null | jq -r 'select(._event == "SessionStart") | .session_id' 2>/dev/null | tail -1)
  if [ -n "$PROBLEM_SID" ] && [ "$PROBLEM_SID" != "null" ]; then
    # If not resuming, each problem gets its own session
    if [ -z "$RESUME_SID" ]; then
      SESSION_ID="$PROBLEM_SID"
    fi
  fi

  # Log result
  echo "$OUTPUT" | tail -5
  echo ""
  echo "  Duration: ${DURATION}s | Session: ${SESSION_ID:-unknown}"

  # Save per-problem result
  jq -nc '{
    run_id: "'"$RUN_ID"'",
    problem_idx: '"$IDX"',
    prompt: $prompt,
    output: $output,
    session_id: "'"$SESSION_ID"'",
    duration_s: '"$DURATION"',
    timestamp: (now | todate)
  }' --arg prompt "$PROMPT" --arg output "$OUTPUT" >> "$RUN_DIR/results.jsonl"

  echo ""

  # Small delay between problems
  sleep 2

done < "$PROBLEMS_FILE"

# Wait for proxy logging to flush
sleep 2

# Generate run summary
echo "========================================"
echo "  Run Complete: $RUN_ID"
echo "========================================"
echo ""

# Collect stats
if [ -f "$RUN_DIR/results.jsonl" ]; then
  COMPLETED=$(wc -l < "$RUN_DIR/results.jsonl" | tr -d ' ')
  TOTAL_DURATION=$(jq -s '[.[].duration_s] | add' "$RUN_DIR/results.jsonl")

  echo "Problems completed: $COMPLETED / $TOTAL"
  echo "Total duration: ${TOTAL_DURATION}s"

  # Get session summary
  if [ -n "$SESSION_ID" ] && [ -f "$CLAUDE_TELEMETRY_HOME/sessions.jsonl" ]; then
    SESS=$(grep "$SESSION_ID" "$CLAUDE_TELEMETRY_HOME/sessions.jsonl" | tail -1)
    if [ -n "$SESS" ]; then
      echo ""
      echo "Session: $SESSION_ID"
      echo "$SESS" | jq '{
        slug, model, messages: .message_count,
        tokens: {input: .total_input_tokens, output: .total_output_tokens, cache_read: .total_cache_read_tokens}
      }'
    fi
  fi
fi

echo ""
echo "Results: $RUN_DIR/results.jsonl"
echo "Telemetry: $CLAUDE_TELEMETRY_HOME/logs/"
if $WITH_PROXY; then
  echo "Raw API: $CLAUDE_TELEMETRY_HOME/logs/raw-api/"
fi
echo ""
echo "Analyze: $SCRIPT_DIR/telemetry.sh session $SESSION_ID"
