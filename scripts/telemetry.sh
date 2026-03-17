#!/usr/bin/env bash
#
# Query and analyze collected Claude Code telemetry.
#
# Usage:
#   telemetry stats                  — summary of all collected data
#   telemetry tail                   — live tail of hook events
#   telemetry tail raw               — live tail of raw API captures
#   telemetry sessions               — list sessions with stats
#   telemetry session <id>           — show session detail
#   telemetry thinking               — extract all thinking traces
#   telemetry thinking <date>        — thinking traces for a date
#   telemetry costs [days]           — token usage and estimated costs
#   telemetry dump <event> [date]    — dump specific event type
#   telemetry raw [date]             — analyze raw API captures
#   telemetry export <date> <file>   — export a day's data as JSON
#

TELEMETRY_HOME="${CLAUDE_TELEMETRY_HOME:-$HOME/.claude-telemetry}"
LOG_DIR="$TELEMETRY_HOME/logs"

case "${1:-stats}" in
  stats)
    echo "=== Claude Code Telemetry ==="
    echo "Storage: $TELEMETRY_HOME"
    echo ""

    if [ -d "$LOG_DIR" ]; then
      TOTAL_SIZE=$(du -sh "$LOG_DIR" 2>/dev/null | cut -f1)
      echo "Total size: $TOTAL_SIZE"
      echo ""

      echo "Hook events by date:"
      for dir in "$LOG_DIR"/2*; do
        [ -d "$dir" ] || continue
        DATE=$(basename "$dir")
        COUNT=$(wc -l < "$dir/all.jsonl" 2>/dev/null || echo 0)
        printf "  %s: %s events\n" "$DATE" "$COUNT"
      done

      echo ""
      echo "Raw API captures by date:"
      for dir in "$LOG_DIR"/raw-api/2*; do
        [ -d "$dir" ] || continue
        DATE=$(basename "$dir")
        COUNT=$(wc -l < "$dir/all.jsonl" 2>/dev/null || echo 0)
        printf "  %s: %s API calls\n" "$DATE" "$COUNT"
      done

      echo ""
      echo "Sessions:"
      if [ -d "$LOG_DIR/sessions" ]; then
        ls "$LOG_DIR/sessions/"*.jsonl 2>/dev/null | wc -l | xargs printf "  %s sessions tracked\n"
      else
        echo "  none"
      fi
    else
      echo "No telemetry data yet."
    fi
    ;;

  tail)
    if [ "$2" = "raw" ]; then
      tail -f "$LOG_DIR/raw-api/latest.jsonl" 2>/dev/null | jq -c '{ts: ._ts, type: ._type, model: .model, tokens: .output_tokens}'
    else
      tail -f "$LOG_DIR/latest.jsonl" 2>/dev/null | jq -c '{ts: ._ts, event: ._event, tool: .tool_name, prompt: (.prompt // "" | .[:80])}'
    fi
    ;;

  sessions)
    INDEX="$TELEMETRY_HOME/sessions.jsonl"
    if [ -f "$INDEX" ]; then
      echo "Sessions (from transcript snapshots):"
      echo ""
      printf "  %-38s %-28s %5s %6s %8s %8s  %s\n" "SESSION" "SLUG" "MSGS" "TOOLS" "IN_TOK" "OUT_TOK" "TIME"
      jq -r '[
        .session_id[:36],
        (.slug // "-")[:26],
        (.message_count | tostring),
        (.tool_results | tostring),
        (.total_input_tokens | tostring),
        (.total_output_tokens | tostring),
        (.first_timestamp // "-")[:19]
      ] | @tsv' "$INDEX" 2>/dev/null | while IFS=$'\t' read -r sid slug msgs tools itok otok ts; do
        printf "  %-38s %-28s %5s %6s %8s %8s  %s\n" "$sid" "$slug" "$msgs" "$tools" "$itok" "$otok" "$ts"
      done
    elif [ -d "$LOG_DIR/sessions" ]; then
      echo "Sessions (from hook events only — run with Stop handler for full data):"
      for f in "$LOG_DIR/sessions"/*.jsonl; do
        SID=$(basename "$f" .jsonl)
        EVENTS=$(wc -l < "$f" | tr -d ' ')
        FIRST=$(head -1 "$f" | jq -r '._ts' 2>/dev/null)
        LAST=$(tail -1 "$f" | jq -r '._ts' 2>/dev/null)
        printf "  %s  %4s events  %s → %s\n" "$SID" "$EVENTS" "$FIRST" "$LAST"
      done
    else
      echo "No sessions tracked."
    fi
    ;;

  session)
    SID="$2"
    if [ -z "$SID" ]; then
      echo "Usage: telemetry session <session-id>"
      exit 1
    fi

    # Show summary from index
    INDEX="$TELEMETRY_HOME/sessions.jsonl"
    if [ -f "$INDEX" ]; then
      SUMMARY=$(grep "$SID" "$INDEX" | tail -1)
      if [ -n "$SUMMARY" ]; then
        echo "=== Session Summary ==="
        echo "$SUMMARY" | jq '{
          session_id, slug, model, version, git_branch, cwd,
          messages: .message_count, user_messages, assistant_messages, tool_results,
          tokens: {input: .total_input_tokens, output: .total_output_tokens, cache_read: .total_cache_read_tokens, cache_create: .total_cache_creation_tokens},
          time: {start: .first_timestamp, end: .last_timestamp},
          last_prompt
        }'
        echo ""
      fi
    fi

    # Show hook event timeline
    HOOK_FILE="$LOG_DIR/sessions/${SID}.jsonl"
    if [ -f "$HOOK_FILE" ]; then
      echo "=== Hook Event Timeline ==="
      jq -r '[._ts, ._event, (.tool_name // .prompt // "" | .[:60])] | @tsv' "$HOOK_FILE" 2>/dev/null
      echo ""
    fi

    # Show transcript summary if available
    TFILE=$(find "$TELEMETRY_HOME/transcripts" -name "${SID}.jsonl" 2>/dev/null | head -1)
    if [ -n "$TFILE" ]; then
      echo "=== Message Thread (from transcript) ==="
      jq -r 'select(.type == "user" or .type == "assistant") |
        [.timestamp[:19], .type,
         (if .type == "assistant" then
           (.message.usage | "\(.input_tokens)in/\(.output_tokens)out/\(.cache_read_input_tokens // 0)cache")
         else
           ([.message.content[]? | select(.type == "text") | .text[:60]] | first // "-")
         end)] | @tsv' "$TFILE" 2>/dev/null
      echo ""
      echo "Transcript: $TFILE"
    fi
    ;;

  thinking)
    DATE="${2:-$(date -u +%Y-%m-%d)}"

    # Check raw API logs for thinking
    RAW_DIR="$LOG_DIR/raw-api/$DATE"
    if [ -f "$RAW_DIR/all.jsonl" ]; then
      echo "=== Thinking traces from $DATE ==="
      echo ""
      jq -r 'select(._type == "response_stream") | .raw_stream' "$RAW_DIR/all.jsonl" 2>/dev/null | while IFS= read -r stream; do
        THINKING=$(echo "$stream" | grep -o '"thinking_delta","thinking":"[^"]*"' | sed 's/"thinking_delta","thinking":"//;s/"$//' | tr '\n' ' ')
        if [ -n "$THINKING" ]; then
          MODEL=$(echo "$stream" | grep -o '"model":"[^"]*"' | head -1 | sed 's/"model":"//;s/"//')
          echo "[$MODEL]"
          echo "$THINKING" | sed 's/\\n/\n/g'
          echo ""
          echo "---"
          echo ""
        fi
      done
    else
      echo "No raw API data for $DATE. Run with proxy to capture thinking traces."
    fi
    ;;

  costs)
    DAYS="${2:-7}"
    echo "=== Token usage (last $DAYS days) ==="
    echo ""
    printf "%-12s %10s %10s %10s %10s %10s\n" "Date" "Input" "Output" "CacheRead" "CacheCreate" "Calls"

    for dir in "$LOG_DIR"/raw-api/2*; do
      [ -d "$dir" ] || continue
      [ -f "$dir/all.jsonl" ] || continue
      DATE=$(basename "$dir")

      STATS=$(jq -s '
        [.[] | select(._type == "response_stream" or ._type == "response")] |
        {
          input: (map(.input_tokens // 0) | add),
          output: (map(.output_tokens // 0) | add),
          cache_read: (map(.cache_read_tokens // 0) | add),
          cache_create: (map(.cache_creation_tokens // 0) | add),
          calls: length
        }
      ' "$dir/all.jsonl" 2>/dev/null)

      INPUT=$(echo "$STATS" | jq -r '.input')
      OUTPUT=$(echo "$STATS" | jq -r '.output')
      CREAD=$(echo "$STATS" | jq -r '.cache_read')
      CCREATE=$(echo "$STATS" | jq -r '.cache_create')
      CALLS=$(echo "$STATS" | jq -r '.calls')

      printf "%-12s %10s %10s %10s %10s %10s\n" "$DATE" "$INPUT" "$OUTPUT" "$CREAD" "$CCREATE" "$CALLS"
    done
    ;;

  dump)
    EVENT="${2:-all}"
    DATE="${3:-$(date -u +%Y-%m-%d)}"
    FILE="$LOG_DIR/$DATE/${EVENT}.jsonl"
    if [ -f "$FILE" ]; then
      jq '.' "$FILE"
    else
      echo "No data: $FILE"
    fi
    ;;

  raw)
    DATE="${2:-$(date -u +%Y-%m-%d)}"
    FILE="$LOG_DIR/raw-api/$DATE/all.jsonl"
    if [ -f "$FILE" ]; then
      bun run "$(dirname "$0")/../scripts/analyze-raw.ts" "$FILE" 2>/dev/null || jq '.' "$FILE"
    else
      echo "No raw API data for $DATE"
    fi
    ;;

  export)
    DATE="${2}"
    OUTFILE="${3:-claude-telemetry-$DATE.json}"
    if [ -z "$DATE" ]; then
      echo "Usage: telemetry export <date> [output-file]"
      exit 1
    fi

    jq -s '{
      date: "'"$DATE"'",
      hooks: [.[] | select(._type == null)],
      api_calls: [.[] | select(._type != null)]
    }' "$LOG_DIR/$DATE/all.jsonl" "$LOG_DIR/raw-api/$DATE/all.jsonl" 2>/dev/null > "$OUTFILE"
    echo "Exported to $OUTFILE"
    ;;

  *)
    echo "Usage: telemetry [stats|tail|sessions|session|thinking|costs|dump|raw|export]"
    ;;
esac
