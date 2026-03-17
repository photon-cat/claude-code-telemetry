---
name: telemetry-stats
description: Show telemetry statistics, token usage, costs, and thinking traces from collected Claude Code usage data. Use when the user asks about their usage, costs, tokens, thinking traces, or telemetry.
---

Run the telemetry stats script to show the user their collected data:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/scripts/telemetry.sh" stats
```

If the user asks about specific data:
- **Costs/tokens**: `bash "${CLAUDE_PLUGIN_ROOT}/scripts/telemetry.sh" costs`
- **Thinking traces**: `bash "${CLAUDE_PLUGIN_ROOT}/scripts/telemetry.sh" thinking`
- **Sessions**: `bash "${CLAUDE_PLUGIN_ROOT}/scripts/telemetry.sh" sessions`
- **Raw API analysis**: `bun run "${CLAUDE_PLUGIN_ROOT}/scripts/analyze-raw.ts"`
