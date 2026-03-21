#!/usr/bin/env bash
# Disable all Claude Code telemetry/analytics on this system.
# Adds env vars to ~/.claude/settings.json and shell profile.

set -euo pipefail

SETTINGS="$HOME/.claude/settings.json"
SHELL_RC="$HOME/.zshrc"

# --- 1. Patch ~/.claude/settings.json ---
if [ -f "$SETTINGS" ]; then
  # Use python3 (available on macOS) to merge env vars into settings
  python3 -c "
import json, sys
with open('$SETTINGS') as f:
    s = json.load(f)
env = s.setdefault('env', {})
env['DISABLE_TELEMETRY'] = '1'
env['DISABLE_ERROR_REPORTING'] = '1'
env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1'
env['CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY'] = '1'
with open('$SETTINGS', 'w') as f:
    json.dump(s, f, indent=2)
    f.write('\n')
"
  echo "✓ Patched $SETTINGS"
else
  echo "⚠ $SETTINGS not found — skipping"
fi

# --- 2. Add to shell profile as fallback ---
MARKER="# claude-telemetry-disable"
if ! grep -q "$MARKER" "$SHELL_RC" 2>/dev/null; then
  cat >> "$SHELL_RC" <<EOF

$MARKER
export DISABLE_TELEMETRY=1
export DISABLE_ERROR_REPORTING=1
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1
EOF
  echo "✓ Added exports to $SHELL_RC"
else
  echo "✓ Already in $SHELL_RC"
fi

echo "Done. Restart Claude Code for changes to take effect."
