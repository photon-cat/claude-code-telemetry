# claude-code-telemetry

Local telemetry + remote control for Claude Code. Single binary, zero dependencies.

## Install

Download the prebuilt binary for your platform from [Releases](https://github.com/photon-cat/claude-code-telemetry/releases), or build from source:

```bash
git clone git@github.com:photon-cat/claude-code-telemetry.git
cd claude-code-telemetry
bun run scripts/build.ts
./dist/cct-agent setup
```

`cct-agent setup` does:
- Installs **SessionStart + Stop hooks** into `~/.claude/settings.json`
- Starts a **background daemon** (launchd on macOS, systemd on Linux)
- Web viewer at `http://localhost:3456`
- On first hook invocation, **backfills all prior sessions** from `~/.claude/projects/`

### Uninstall

```bash
cct-agent uninstall
```

### Status

```bash
cct-agent status
```

## Remote Control (optional)

Connect to a central server for multi-machine telemetry and remote CC control:

```bash
cct-agent connect wss://your-server.com --key sk-xxx
```

The server can start/stop Claude Code instances, send prompts, view live output, and interrupt running sessions.

```bash
cct-agent disconnect   # unlink from server
```

## What gets captured

### From transcripts (automatic)
- User prompts, assistant output, tool calls
- Token usage per turn (input, output, cache read/write)
- Model, stop reason, session metadata

### From proxy (optional)
- Thinking traces (redacted in transcripts)
- Rate limit headers
- Full request/response bodies, API latency

## Architecture

```
Claude Code
  ↓ hooks (SessionStart, Stop)
cct-agent daemon (localhost:3456)
  ├─ indexer     — scans ~/.claude/projects/, builds sessions.jsonl
  ├─ web UI      — vanilla HTML viewer (embedded in binary)
  ├─ proxy       — optional MITM for thinking traces (port 9876)
  └─ cc-manager  — spawn/stop/restart CC instances
        ↕ WebSocket (optional)
cct-server (VPS)
  ├─ agent registry
  ├─ session aggregation
  └─ remote control dashboard
```

## Data

Stored in `~/.claude-telemetry/`:
```
sessions.jsonl       session index (append-only)
active/              active session markers
logs/                hook events by date
logs/raw-api/        proxy captures by date
config.json          agent configuration
```

## Build from source

Requires [Bun](https://bun.sh) (build-time only — the compiled binary has no runtime dependencies):

```bash
bun run scripts/build.ts              # current platform
bun run scripts/build.ts --all        # darwin-arm64, darwin-x64, linux-x64
```

Output: `dist/cct-agent` (58MB self-contained binary)
