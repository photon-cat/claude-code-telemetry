# Claude Code Telemetry (CCT)

## Project Overview

Local telemetry + remote control platform for Claude Code. Two binaries:
- **cct-agent** — runs on developer machines, replaces shell hooks + Next.js viewer
- **cct-server** — runs on VPS, aggregates telemetry + provides remote control (WIP)

## Architecture

```
Developer Machine                    VPS (cct-server)
┌─────────────────────┐         ┌──────────────────────┐
│  Claude Code        │         │  Web UI              │
│    ↓ hooks          │         │    ↕                 │
│  cct-agent daemon   │◄─WSS──►│  WS Hub              │
│    ├─ indexer       │         │    ├─ agent registry  │
│    ├─ local web UI  │         │    ├─ session store   │
│    ├─ proxy (opt)   │         │    └─ command router  │
│    └─ cc-manager    │         └──────────────────────┘
└─────────────────────┘
```

## Source Layout

```
src/
  agent/           # cct-agent binary
    index.ts       # CLI entry point (daemon|hook|setup|connect|status|uninstall)
    daemon.ts      # Bun.serve lifecycle
    hooks.ts       # Hook handler (replaces shell scripts, no jq dependency)
    indexer.ts     # Transcript indexing + data loading (replaces viewer/lib/telemetry.ts)
    web.ts         # Local HTTP server + API routes
    setup.ts       # Install/uninstall hooks + daemon service
    cc-manager.ts  # Claude Code process management (spawn/stop/restart)
  server/          # cct-server binary (WIP)
    index.ts       # CLI entry point
  shared/          # Shared between agent + server
    types.ts       # SessionSummary, TranscriptEntry, ApiCallPair, etc.
    protocol.ts    # WebSocket message types for agent <-> server
  ui/              # Vanilla HTML/JS/CSS (no framework)
    agent.html     # Local viewer UI
  generated/       # Auto-generated (gitignored)
    ui-assets.ts   # Embedded HTML from scripts/embed-ui.ts
scripts/
  embed-ui.ts      # Reads ui/*.html → generates src/generated/ui-assets.ts
  build.ts         # Runs embed + bun build --compile
  proxy.ts         # MITM proxy (to be integrated into agent)
```

## Build

```bash
bun run scripts/embed-ui.ts     # generate embedded UI assets
bun build --compile src/agent/index.ts --outfile dist/cct-agent
```

Or use the build script:
```bash
bun run scripts/build.ts        # current platform
bun run scripts/build.ts --all  # all platforms (darwin-arm64, darwin-x64, linux-x64)
```

## Data

Stored in `~/.claude-telemetry/` (configurable via `CLAUDE_TELEMETRY_HOME`):
- `sessions.jsonl` — session index (append-only, deduplicated on read)
- `active/*.json` — active session markers
- `logs/{YYYY-MM-DD}/` — hook events by date
- `logs/raw-api/{YYYY-MM-DD}/` — proxy captures
- `config.json` — agent configuration

## Legacy Code

The `viewer/` directory contains the old Next.js viewer (being replaced by src/ui/agent.html).
The `hooks-handlers/` directory contains the old shell hooks (replaced by src/agent/hooks.ts).
These are kept for reference during migration but are no longer used by the new binary.

## Key Conventions

- All data is JSONL (one JSON object per line, append-only)
- Sessions are deduplicated by session_id (latest entry wins)
- Transcripts are read from `~/.claude/projects/{project}/{session_id}.jsonl`
- The binary is self-contained (no Node.js, no jq, no Bun runtime needed)
- UI is vanilla HTML/JS/CSS embedded in the binary
