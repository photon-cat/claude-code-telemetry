# claude-code-telemetry

Local telemetry for Claude Code. Indexes all session transcripts from `~/.claude/projects/`, provides a web viewer, and optionally captures raw API traffic with thinking traces via MITM proxy.

## Install

```bash
git clone git@github.com:photon-cat/claude-code-telemetry.git
cd claude-code-telemetry
./setup.sh
```

This installs:
- **2 hooks** (SessionStart + Stop) into `~/.claude/settings.json`
- **Web viewer** as a background service at `http://localhost:3456`
- On first session, **backfills all prior sessions** from `~/.claude/projects/`

### Hooks only (no viewer service)

```bash
./setup.sh --hooks-only
```

### Uninstall

```bash
./setup.sh --uninstall
```

## Update

```bash
cd claude-code-telemetry
git pull
./setup.sh  # re-runs install with updated code
```

## Optional: API Proxy

Captures raw API traffic including **thinking traces** and **rate limit headers** that transcripts don't contain.

```bash
./scripts/install-proxy.sh
```

Then add to your shell profile:

```bash
export ANTHROPIC_BASE_URL=http://localhost:9876
```

The proxy runs as a background service (launchd/systemd) and persists across reboots.

```bash
./scripts/install-proxy.sh --status     # check if running
./scripts/install-proxy.sh --uninstall  # remove
```

## What gets captured

### From transcripts (automatic, no proxy needed)
- User prompts (full text)
- Assistant text output
- Tool calls (name, input, output)
- Token usage per turn (input, output, cache read/write)
- Model, stop reason, session metadata
- Subagent activity

### From proxy (optional)
- Thinking traces (redacted in transcripts)
- Rate limit headers (5h/7d utilization, reset times, fallback %)
- Full request/response bodies
- API latency per call

## Architecture

```
~/.claude/projects/          <- CC writes transcripts here (always)
    session.jsonl

SessionStart hook            <- indexes new + backfills old transcripts
Stop hook                    <- indexes final transcript, marks completed

~/.claude-telemetry/
    sessions.jsonl           <- session index (slug, tokens, timestamps)
    active/                  <- active session markers
    logs/raw-api/            <- proxy captures (optional)

Viewer (localhost:3456)      <- reads from above + ~/.claude/projects/
Proxy  (localhost:9876)      <- optional MITM for thinking + rate limits
```

## Requirements

- **jq** — `brew install jq` (macOS) or `apt install jq` (Linux)
- **Node.js** — for the viewer
- **Bun** — for the proxy only (optional)
