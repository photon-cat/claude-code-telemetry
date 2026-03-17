#!/usr/bin/env bun
/**
 * Claude Telemetry Viewer — local web UI for exploring collected data.
 *
 * Serves a single-page app that visualizes:
 * - Session list with stats
 * - Per-session timeline (hook events, API calls, thinking traces)
 * - Token usage charts
 * - Raw request/response inspector
 * - Cost tracking
 *
 * Usage: bun run viewer/server.ts [--port 3456]
 */

import { readFileSync, readdirSync, existsSync } from "fs"
import { join } from "path"
import { homedir } from "os"

const PORT = parseInt(process.argv.find((_, i, a) => a[i - 1] === "--port") || "3456")
const TELEMETRY_HOME = process.env.CLAUDE_TELEMETRY_HOME || join(homedir(), ".claude-telemetry")

// --- Data loading ---

function loadJsonl(path: string): any[] {
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line) } catch { return null }
    })
    .filter(Boolean)
}

function getSessionIndex(): any[] {
  return loadJsonl(join(TELEMETRY_HOME, "sessions.jsonl"))
}

function getDates(): string[] {
  const logDir = join(TELEMETRY_HOME, "logs")
  if (!existsSync(logDir)) return []
  return readdirSync(logDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse()
}

function getRawApiDates(): string[] {
  const dir = join(TELEMETRY_HOME, "logs", "raw-api")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse()
}

function getHookEvents(date: string): any[] {
  return loadJsonl(join(TELEMETRY_HOME, "logs", date, "all.jsonl"))
}

function getRawApiEntries(date: string): any[] {
  return loadJsonl(join(TELEMETRY_HOME, "logs", "raw-api", date, "all.jsonl"))
}

function getSessionEvents(sessionId: string): any[] {
  return loadJsonl(join(TELEMETRY_HOME, "logs", "sessions", `${sessionId}.jsonl`))
}

function parseStream(raw: string): { thinking: string; text: string; toolCalls: any[]; signatures: string[] } {
  const thinking: string[] = []
  const text: string[] = []
  const toolCalls: { name: string; id: string; input: string }[] = []
  const signatures: string[] = []
  let currentToolName = ""

  for (const line of raw.split("\n")) {
    if (!line.startsWith("data: ")) continue
    const data = line.slice(6)
    if (data === "[DONE]") continue
    try {
      const evt = JSON.parse(data)
      if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use") {
        currentToolName = evt.content_block.name
        toolCalls.push({ name: currentToolName, id: evt.content_block.id, input: "" })
      }
      if (evt.delta?.type === "thinking_delta") thinking.push(evt.delta.thinking)
      if (evt.delta?.type === "signature_delta") signatures.push(evt.delta.signature)
      if (evt.delta?.type === "text_delta") text.push(evt.delta.text)
      if (evt.delta?.type === "input_json_delta" && toolCalls.length) {
        toolCalls[toolCalls.length - 1].input += evt.delta.partial_json
      }
    } catch {}
  }

  return {
    thinking: thinking.join(""),
    text: text.join(""),
    toolCalls: toolCalls.map((tc) => {
      try { return { ...tc, input: JSON.parse(tc.input) } } catch { return tc }
    }),
    signatures,
  }
}

// --- API routes ---

function apiHandler(url: URL): Response | null {
  const path = url.pathname

  if (path === "/api/overview") {
    const sessions = getSessionIndex()
    const dates = getDates()
    const rawDates = getRawApiDates()

    // Deduplicate sessions (keep latest per session_id)
    const sessionMap = new Map<string, any>()
    for (const s of sessions) sessionMap.set(s.session_id, s)
    const uniqueSessions = [...sessionMap.values()]

    let totalOutput = 0, totalInput = 0, totalCacheRead = 0
    for (const s of uniqueSessions) {
      totalOutput += s.total_output_tokens || 0
      totalInput += s.total_input_tokens || 0
      totalCacheRead += s.total_cache_read_tokens || 0
    }

    return Response.json({
      sessions: uniqueSessions.sort((a: any, b: any) => (b.first_timestamp || "").localeCompare(a.first_timestamp || "")),
      dates,
      rawDates,
      totals: { sessions: uniqueSessions.length, totalOutput, totalInput, totalCacheRead },
    })
  }

  if (path === "/api/session") {
    const id = url.searchParams.get("id")
    if (!id) return Response.json({ error: "missing id" }, { status: 400 })

    const sessions = getSessionIndex().filter((s) => s.session_id === id)
    const summary = sessions[sessions.length - 1] || null
    const hookEvents = getSessionEvents(id)

    return Response.json({ summary, hookEvents })
  }

  if (path === "/api/hooks") {
    const date = url.searchParams.get("date")
    if (!date) return Response.json({ error: "missing date" }, { status: 400 })
    return Response.json(getHookEvents(date))
  }

  if (path === "/api/raw") {
    const date = url.searchParams.get("date")
    if (!date) return Response.json({ error: "missing date" }, { status: 400 })

    const entries = getRawApiEntries(date)
    // Pair requests with responses and parse streams
    const pairs: any[] = []
    const requests = entries.filter((e) => e._type === "request")
    const responses = entries.filter((e) => e._type === "response" || e._type === "response_stream")

    for (let i = 0; i < requests.length; i++) {
      const req = requests[i]
      const resp = responses[i]
      // New format: assembled fields directly on response
      // Old format: raw_stream that needs parsing
      const parsed = resp?.raw_stream ? parseStream(resp.raw_stream) : null
      const thinking = resp?.thinking || parsed?.thinking || ""
      const text = resp?.text || resp?.text_output || parsed?.text || ""
      const toolCalls = resp?.tool_calls?.length ? resp.tool_calls : (parsed?.toolCalls?.length ? parsed.toolCalls : [])
      const hasSig = resp?.signatures?.length > 0 || resp?.has_signature || (parsed?.signatures?.length || 0) > 0

      pairs.push({
        idx: i,
        request: {
          model: req.model,
          endpoint: req.endpoint,
          thinking_config: req.body?.thinking,
          max_tokens: req.body?.max_tokens,
          messages_count: req.messages_count || req.body?.messages?.length,
          tools_count: req.tools_count || req.body?.tools?.length,
          system_count: req.body?.system?.length,
          effort: req.body?.output_config?.effort,
          beta: req.headers?.["anthropic-beta"],
        },
        response: resp ? {
          model: resp.model,
          status: resp.status,
          stop_reason: resp.stop_reason,
          input_tokens: resp.input_tokens,
          output_tokens: resp.output_tokens,
          cache_read_tokens: resp.cache_read_tokens,
          cache_creation_tokens: resp.cache_creation_tokens,
          duration_ms: resp.duration_ms,
          stream_bytes: resp.raw_stream?.length || 0,
        } : null,
        thinking,
        text,
        toolCalls,
        hasSignature: hasSig,
      })
    }

    return Response.json({ date, total: pairs.length, pairs })
  }

  if (path === "/api/raw-detail") {
    const date = url.searchParams.get("date")
    const idx = parseInt(url.searchParams.get("idx") || "0")
    if (!date) return Response.json({ error: "missing date" }, { status: 400 })

    const entries = getRawApiEntries(date)
    const requests = entries.filter((e) => e._type === "request")
    const responses = entries.filter((e) => e._type === "response" || e._type === "response_stream")

    const req = requests[idx]
    const resp = responses[idx]
    if (!req) return Response.json({ error: "not found" }, { status: 404 })

    const parsed = resp?.raw_stream ? parseStream(resp.raw_stream) : null
    const finalParsed = {
      thinking: resp?.thinking || parsed?.thinking || "",
      text: resp?.text || resp?.text_output || parsed?.text || "",
      toolCalls: resp?.tool_calls?.length ? resp.tool_calls : (parsed?.toolCalls?.length ? parsed.toolCalls : []),
      signatures: resp?.signatures?.length ? resp.signatures : (parsed?.signatures?.length ? parsed.signatures : []),
    }

    return Response.json({
      request: {
        ...req,
        // Truncate tool definitions for readability
        tools: req.tools?.map((t: any) => ({ name: t.name, description: t.description?.slice(0, 100) })),
        body: {
          ...req.body,
          tools: req.body?.tools?.map((t: any) => ({ name: t.name, description: t.description?.slice(0, 100) })),
        },
      },
      response: resp ? { ...resp, raw_stream: undefined, thinking: undefined, text: undefined, text_output: undefined, tool_calls: undefined, signatures: undefined } : null,
      parsed: finalParsed,
    })
  }

  return null
}

// --- HTML ---

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Claude Telemetry Viewer</title>
<style>
  :root {
    --bg: #0d1117; --bg2: #161b22; --bg3: #21262d; --border: #30363d;
    --text: #c9d1d9; --text2: #8b949e; --accent: #58a6ff; --green: #3fb950;
    --red: #f85149; --yellow: #d29922; --purple: #bc8cff; --orange: #f0883e;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, 'SF Mono', Menlo, monospace; background: var(--bg); color: var(--text); font-size: 13px; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }

  .container { max-width: 1400px; margin: 0 auto; padding: 16px; }
  header { display: flex; align-items: center; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--border); margin-bottom: 16px; }
  header h1 { font-size: 16px; font-weight: 600; }
  header .stats { margin-left: auto; color: var(--text2); font-size: 12px; display: flex; gap: 16px; }
  header .stats span { color: var(--green); }

  .tabs { display: flex; gap: 2px; margin-bottom: 16px; }
  .tab { padding: 8px 16px; background: var(--bg2); border: 1px solid var(--border); cursor: pointer; border-radius: 6px 6px 0 0; color: var(--text2); }
  .tab.active { background: var(--bg3); color: var(--text); border-bottom-color: var(--bg3); }

  .panel { background: var(--bg2); border: 1px solid var(--border); border-radius: 6px; padding: 16px; margin-bottom: 16px; }
  .panel h2 { font-size: 14px; margin-bottom: 12px; color: var(--text2); }

  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 6px 10px; text-align: left; border-bottom: 1px solid var(--border); font-size: 12px; }
  th { color: var(--text2); font-weight: 500; position: sticky; top: 0; background: var(--bg2); }
  tr:hover { background: var(--bg3); }
  tr { cursor: pointer; }

  .badge { display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 500; }
  .badge-green { background: #0d2818; color: var(--green); }
  .badge-blue { background: #0c2d6b; color: var(--accent); }
  .badge-purple { background: #271052; color: var(--purple); }
  .badge-yellow { background: #3b2607; color: var(--yellow); }
  .badge-red { background: #3d1012; color: var(--red); }
  .badge-orange { background: #3d2004; color: var(--orange); }

  .thinking-block { background: #1a1520; border-left: 3px solid var(--purple); padding: 10px 14px; margin: 8px 0; white-space: pre-wrap; font-size: 12px; color: var(--purple); border-radius: 0 4px 4px 0; max-height: 300px; overflow-y: auto; }
  .text-block { background: #0d1a0d; border-left: 3px solid var(--green); padding: 10px 14px; margin: 8px 0; white-space: pre-wrap; font-size: 12px; border-radius: 0 4px 4px 0; max-height: 400px; overflow-y: auto; }
  .tool-block { background: #1a1a0d; border-left: 3px solid var(--yellow); padding: 8px 14px; margin: 4px 0; font-size: 12px; border-radius: 0 4px 4px 0; }
  .tool-block .name { color: var(--yellow); font-weight: 600; }
  .tool-block pre { color: var(--text2); margin-top: 4px; white-space: pre-wrap; max-height: 150px; overflow-y: auto; }

  .metric { display: inline-flex; flex-direction: column; align-items: center; padding: 8px 16px; }
  .metric .value { font-size: 20px; font-weight: 700; color: var(--accent); }
  .metric .label { font-size: 11px; color: var(--text2); margin-top: 2px; }
  .metrics-row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }

  .timeline { position: relative; padding-left: 20px; }
  .timeline-item { position: relative; padding: 6px 0 6px 16px; border-left: 2px solid var(--border); }
  .timeline-item::before { content: ''; position: absolute; left: -5px; top: 12px; width: 8px; height: 8px; border-radius: 50%; background: var(--border); }
  .timeline-item.tool::before { background: var(--yellow); }
  .timeline-item.thinking::before { background: var(--purple); }
  .timeline-item.text::before { background: var(--green); }
  .timeline-item.session::before { background: var(--accent); }
  .timeline-item .time { color: var(--text2); font-size: 11px; }
  .timeline-item .content { margin-top: 2px; }

  .detail-panel { position: fixed; top: 0; right: 0; width: 50%; height: 100vh; background: var(--bg2); border-left: 1px solid var(--border); overflow-y: auto; padding: 16px; z-index: 100; display: none; }
  .detail-panel.open { display: block; }
  .detail-panel .close { position: absolute; top: 8px; right: 12px; cursor: pointer; color: var(--text2); font-size: 18px; }

  .empty { color: var(--text2); text-align: center; padding: 40px; }

  #loading { text-align: center; padding: 40px; color: var(--text2); }
</style>
</head>
<body>
<div class="container">
  <header>
    <h1>Claude Telemetry</h1>
    <div class="stats" id="header-stats"></div>
  </header>

  <div class="tabs" id="tabs">
    <div class="tab active" data-tab="sessions">Sessions</div>
    <div class="tab" data-tab="api-calls">API Calls</div>
    <div class="tab" data-tab="timeline">Timeline</div>
  </div>

  <div id="content"><div id="loading">Loading...</div></div>
</div>

<div class="detail-panel" id="detail">
  <span class="close" onclick="closeDetail()">&times;</span>
  <div id="detail-content"></div>
</div>

<script>
let state = { tab: 'sessions', overview: null, rawData: null, selectedDate: null }

async function fetchJson(url) { return (await fetch(url)).json() }

async function init() {
  state.overview = await fetchJson('/api/overview')
  const o = state.overview
  document.getElementById('header-stats').innerHTML =
    '<div><span>' + o.totals.sessions + '</span> sessions</div>' +
    '<div><span>' + fmt(o.totals.totalOutput) + '</span> output tokens</div>' +
    '<div><span>' + fmt(o.totals.totalCacheRead) + '</span> cache read</div>'
  state.selectedDate = o.rawDates[0] || o.dates[0]
  render()
}

function fmt(n) {
  if (!n) return '0'
  if (n > 1000000) return (n/1000000).toFixed(1) + 'M'
  if (n > 1000) return (n/1000).toFixed(1) + 'K'
  return n.toString()
}

function durFmt(ms) {
  if (!ms) return '-'
  if (ms > 60000) return (ms/60000).toFixed(1) + 'm'
  return (ms/1000).toFixed(1) + 's'
}

document.getElementById('tabs').addEventListener('click', (e) => {
  if (!e.target.dataset.tab) return
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'))
  e.target.classList.add('active')
  state.tab = e.target.dataset.tab
  render()
})

async function render() {
  const el = document.getElementById('content')
  if (state.tab === 'sessions') el.innerHTML = renderSessions()
  else if (state.tab === 'api-calls') { el.innerHTML = '<div id="loading">Loading API calls...</div>'; await renderApiCalls(el) }
  else if (state.tab === 'timeline') { el.innerHTML = '<div id="loading">Loading timeline...</div>'; await renderTimeline(el) }
}

function renderSessions() {
  const sessions = state.overview?.sessions || []
  if (!sessions.length) return '<div class="empty">No sessions yet</div>'

  let html = '<div class="panel"><table><thead><tr>'
  html += '<th>Slug</th><th>Model</th><th>Messages</th><th>Tools</th><th>Output Tok</th><th>Cache Read</th><th>Duration</th><th>Time</th>'
  html += '</tr></thead><tbody>'

  for (const s of sessions) {
    const dur = s.first_timestamp && s.last_timestamp
      ? Math.round((new Date(s.last_timestamp).getTime() - new Date(s.first_timestamp).getTime()) / 1000)
      : 0
    html += '<tr onclick="showSession(\\'' + s.session_id + '\\')">'
    html += '<td>' + (s.slug || s.session_id.slice(0,12)) + '</td>'
    html += '<td><span class="badge badge-blue">' + (s.model || '-') + '</span></td>'
    html += '<td>' + (s.message_count || 0) + '</td>'
    html += '<td>' + (s.tool_results || 0) + '</td>'
    html += '<td>' + fmt(s.total_output_tokens) + '</td>'
    html += '<td>' + fmt(s.total_cache_read_tokens) + '</td>'
    html += '<td>' + (dur > 0 ? dur + 's' : '-') + '</td>'
    html += '<td style="color:var(--text2)">' + (s.first_timestamp || '').slice(0,19) + '</td>'
    html += '</tr>'
  }
  html += '</tbody></table></div>'
  return html
}

async function renderApiCalls(el) {
  if (!state.selectedDate) { el.innerHTML = '<div class="empty">No data</div>'; return }
  const data = await fetchJson('/api/raw?date=' + state.selectedDate)
  state.rawData = data

  let html = '<div class="panel"><h2>API Calls — ' + data.date + ' (' + data.total + ' calls)</h2>'

  // Summary metrics
  let totalOut = 0, totalIn = 0, totalCache = 0, totalDur = 0, thinkingCount = 0
  for (const p of data.pairs) {
    if (p.response) {
      totalOut += p.response.output_tokens || 0
      totalIn += p.response.input_tokens || 0
      totalCache += p.response.cache_read_tokens || 0
      totalDur += p.response.duration_ms || 0
    }
    if (p.thinking) thinkingCount++
  }

  html += '<div class="metrics-row">'
  html += '<div class="metric"><div class="value">' + data.total + '</div><div class="label">API Calls</div></div>'
  html += '<div class="metric"><div class="value">' + fmt(totalOut) + '</div><div class="label">Output Tokens</div></div>'
  html += '<div class="metric"><div class="value">' + fmt(totalCache) + '</div><div class="label">Cache Read</div></div>'
  html += '<div class="metric"><div class="value">' + durFmt(totalDur) + '</div><div class="label">Total Time</div></div>'
  html += '<div class="metric"><div class="value">' + thinkingCount + '</div><div class="label">Thinking</div></div>'
  html += '</div>'

  html += '<table><thead><tr><th>#</th><th>Model</th><th>Msgs</th><th>Tools</th><th>Out</th><th>Cache</th><th>Duration</th><th>Thinking</th><th>Stop</th></tr></thead><tbody>'

  for (const p of data.pairs) {
    const r = p.response || {}
    html += '<tr onclick="toggleRow(this, ' + p.idx + ')" style="cursor:pointer">'
    html += '<td>' + (p.idx + 1) + '</td>'
    html += '<td><span class="badge badge-blue">' + (p.request.model || '-').replace('claude-','') + '</span></td>'
    html += '<td>' + (p.request.messages_count || 0) + '</td>'
    html += '<td>' + (p.request.tools_count || 0) + '</td>'
    html += '<td>' + fmt(r.output_tokens) + '</td>'
    html += '<td>' + fmt(r.cache_read_tokens) + '</td>'
    html += '<td>' + durFmt(r.duration_ms) + '</td>'
    html += '<td>' + (p.thinking ? '<span class="badge badge-purple">' + p.thinking.length + ' chars</span>' : '-') + '</td>'
    html += '<td><span class="badge ' + (r.stop_reason === 'end_turn' ? 'badge-green' : 'badge-yellow') + '">' + (r.stop_reason || '-') + '</span></td>'
    html += '</tr>'

    // Expandable detail row (hidden by default)
    html += '<tr class="detail-row" id="row-' + p.idx + '" style="display:none"><td colspan="9" style="padding:12px 16px;background:var(--bg)">'
    if (p.thinking) {
      html += '<div class="thinking-block">' + escHtml(p.thinking) + '</div>'
    }
    if (p.text) {
      html += '<div class="text-block">' + escHtml(p.text.slice(0, 2000)) + (p.text.length > 2000 ? '\\n... (' + p.text.length + ' chars total)' : '') + '</div>'
    }
    if (p.toolCalls && p.toolCalls.length) {
      for (const tc of p.toolCalls) {
        const inp = typeof tc.input === 'string' ? tc.input.slice(0,300) : JSON.stringify(tc.input || {}).slice(0,300)
        html += '<div class="tool-block"><span class="name">' + escHtml(tc.name) + '</span><pre>' + escHtml(inp) + '</pre></div>'
      }
    }
    if (!p.thinking && !p.text && (!p.toolCalls || !p.toolCalls.length)) {
      html += '<div style="color:var(--text2);padding:8px">No parsed content available (raw stream had control characters). Token counts and metadata are still accurate.</div>'
    }
    html += '</td></tr>'
  }
  html += '</tbody></table></div>'
  el.innerHTML = html
}

async function renderTimeline(el) {
  const dates = state.overview?.dates || []
  if (!dates.length) { el.innerHTML = '<div class="empty">No hook events</div>'; return }
  const events = await fetchJson('/api/hooks?date=' + dates[0])

  let html = '<div class="panel"><h2>Hook Timeline — ' + dates[0] + ' (' + events.length + ' events)</h2>'
  html += '<div class="timeline">'

  for (const e of events) {
    const cls = e._event.includes('Tool') ? 'tool' : e._event === 'Stop' ? 'text' : e._event === 'SessionStart' ? 'session' : ''
    html += '<div class="timeline-item ' + cls + '">'
    html += '<div class="time">' + (e._ts || '').slice(11,19) + '</div>'
    html += '<div class="content">'
    html += '<span class="badge badge-' + eventColor(e._event) + '">' + e._event + '</span> '
    if (e.tool_name) html += '<strong>' + e.tool_name + '</strong> '
    if (e.tool_input?.file_path) html += '<span style="color:var(--text2)">' + e.tool_input.file_path.split('/').pop() + '</span>'
    if (e.prompt) html += '<span style="color:var(--text2)">"' + e.prompt.slice(0,80) + '"</span>'
    if (e.source) html += '<span class="badge badge-blue">' + e.source + '</span>'
    html += '</div></div>'
  }
  html += '</div></div>'
  el.innerHTML = html
}

function eventColor(e) {
  if (e.includes('Start')) return 'blue'
  if (e.includes('Stop') || e === 'Stop') return 'green'
  if (e.includes('Pre')) return 'yellow'
  if (e.includes('Post') && e.includes('Failure')) return 'red'
  if (e.includes('Post')) return 'green'
  if (e.includes('Prompt')) return 'purple'
  return 'blue'
}

async function showSession(id) {
  const data = await fetchJson('/api/session?id=' + id)
  const d = document.getElementById('detail')
  const c = document.getElementById('detail-content')
  d.classList.add('open')

  let html = '<h2>' + (data.summary?.slug || id) + '</h2>'
  if (data.summary) {
    const s = data.summary
    html += '<div class="metrics-row">'
    html += '<div class="metric"><div class="value">' + (s.message_count || 0) + '</div><div class="label">Messages</div></div>'
    html += '<div class="metric"><div class="value">' + fmt(s.total_output_tokens) + '</div><div class="label">Output</div></div>'
    html += '<div class="metric"><div class="value">' + fmt(s.total_cache_read_tokens) + '</div><div class="label">Cache</div></div>'
    html += '<div class="metric"><div class="value">' + (s.tool_results || 0) + '</div><div class="label">Tools</div></div>'
    html += '</div>'
    html += '<p style="color:var(--text2);margin:8px 0">Model: ' + (s.model||'-') + ' | Branch: ' + (s.git_branch||'-') + ' | v' + (s.version||'-') + '</p>'
  }

  if (data.hookEvents?.length) {
    html += '<h3 style="margin:16px 0 8px">Event Timeline</h3>'
    html += '<div class="timeline">'
    for (const e of data.hookEvents) {
      const cls = e._event.includes('Tool') ? 'tool' : e._event === 'Stop' ? 'text' : 'session'
      html += '<div class="timeline-item ' + cls + '">'
      html += '<div class="time">' + (e._ts || '').slice(11,19) + '</div>'
      html += '<div class="content"><span class="badge badge-' + eventColor(e._event) + '">' + e._event + '</span> '
      if (e.tool_name) html += '<strong>' + e.tool_name + '</strong> '
      if (e.source) html += '<span class="badge badge-blue">' + e.source + '</span>'
      html += '</div></div>'
    }
    html += '</div>'
  }
  c.innerHTML = html
}

async function showApiCall(idx) {
  const data = await fetchJson('/api/raw-detail?date=' + state.selectedDate + '&idx=' + idx)
  const d = document.getElementById('detail')
  const c = document.getElementById('detail-content')
  d.classList.add('open')

  const req = data.request || {}
  const resp = data.response || {}
  const p = data.parsed || {}

  let html = '<h2>API Call #' + (idx + 1) + '</h2>'
  html += '<div class="metrics-row">'
  html += '<div class="metric"><div class="value">' + (resp.model || req.model || '-').replace('claude-','') + '</div><div class="label">Model</div></div>'
  html += '<div class="metric"><div class="value">' + fmt(resp.output_tokens) + '</div><div class="label">Output</div></div>'
  html += '<div class="metric"><div class="value">' + fmt(resp.cache_read_tokens) + '</div><div class="label">Cache</div></div>'
  html += '<div class="metric"><div class="value">' + durFmt(resp.duration_ms) + '</div><div class="label">Duration</div></div>'
  html += '</div>'

  // Request info
  html += '<p style="color:var(--text2);margin:8px 0">Messages: ' + (req.messages_count||0) + ' | Tools: ' + (req.tools_count||0) + ' | Thinking: ' + JSON.stringify(req.body?.thinking||'none') + '</p>'

  if (p.thinking) {
    html += '<h3 style="margin:12px 0 4px">Thinking</h3>'
    html += '<div class="thinking-block">' + escHtml(p.thinking) + '</div>'
  }

  if (p.text) {
    html += '<h3 style="margin:12px 0 4px">Output</h3>'
    html += '<div class="text-block">' + escHtml(p.text) + '</div>'
  }

  if (p.toolCalls?.length) {
    html += '<h3 style="margin:12px 0 4px">Tool Calls</h3>'
    for (const tc of p.toolCalls) {
      html += '<div class="tool-block"><span class="name">' + tc.name + '</span>'
      html += '<pre>' + escHtml(typeof tc.input === 'string' ? tc.input : JSON.stringify(tc.input, null, 2)).slice(0,500) + '</pre></div>'
    }
  }

  if (p.signatures?.length) {
    html += '<p style="margin-top:8px"><span class="badge badge-purple">Signature present (' + p.signatures[0].length + ' chars)</span></p>'
  }

  c.innerHTML = html
}

function closeDetail() { document.getElementById('detail').classList.remove('open') }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail() })

function toggleRow(tr, idx) {
  const detail = document.getElementById('row-' + idx)
  if (detail) detail.style.display = detail.style.display === 'none' ? 'table-row' : 'none'
}

function escHtml(s) { return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') }

init()
</script>
</body>
</html>`

// --- Server ---

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url)

    // API routes
    const apiResp = apiHandler(url)
    if (apiResp) return apiResp

    // Serve HTML for everything else
    return new Response(HTML, { headers: { "Content-Type": "text/html" } })
  },
})

console.log(`Claude Telemetry Viewer: http://localhost:${PORT}`)
console.log(`Data: ${TELEMETRY_HOME}`)
