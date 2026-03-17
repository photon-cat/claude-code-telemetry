#!/usr/bin/env bun
/**
 * Analyze raw API captures from the telemetry proxy.
 * Extracts thinking traces, tool calls, token usage, signatures, etc.
 */
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { homedir } from "os"

const TELEMETRY_HOME = process.env.CLAUDE_TELEMETRY_HOME || join(homedir(), ".claude-telemetry")
const DATE = new Date().toISOString().slice(0, 10)
const defaultLog = join(TELEMETRY_HOME, "logs", "raw-api", DATE, "all.jsonl")
const logFile = process.argv[2] || defaultLog

const lines = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l))

const requests = lines.filter((l) => l._type === "request")
const responses = lines.filter((l) => l._type === "response_stream" || l._type === "response")

console.log(`\n${"=".repeat(80)}`)
console.log(`ANTHROPIC API TELEMETRY ANALYSIS`)
console.log(`${"=".repeat(80)}`)
console.log(`Total API calls: ${requests.length} requests, ${responses.length} responses`)
console.log()

// Pair requests with responses
for (let i = 0; i < requests.length; i++) {
  const req = requests[i]
  const resp = responses[i]

  console.log(`${"─".repeat(80)}`)
  console.log(`API CALL #${i + 1}`)
  console.log(`${"─".repeat(80)}`)
  console.log(`  Model: ${req.model}`)
  console.log(`  Endpoint: ${req.endpoint}`)
  console.log(`  Stream: ${req.stream}`)
  console.log(`  Max tokens: ${req.max_tokens || req.body?.max_tokens}`)
  console.log(`  Messages: ${req.messages_count}`)
  console.log(`  Tools: ${req.tools_count || 0}`)

  // Thinking config
  const thinking = req.body?.thinking
  if (thinking) {
    console.log(`  Thinking: ${JSON.stringify(thinking)}`)
  }

  // System prompts
  const system = req.system || req.body?.system
  if (system) {
    const sys = Array.isArray(system) ? system : [system]
    console.log(`  System prompts: ${sys.length}`)
    for (let j = 0; j < sys.length; j++) {
      const text = typeof sys[j] === "string" ? sys[j] : sys[j]?.text || JSON.stringify(sys[j])
      console.log(`    [${j}] ${text.slice(0, 120)}...`)
      // Check for cache_control
      if (sys[j]?.cache_control) {
        console.log(`        cache_control: ${JSON.stringify(sys[j].cache_control)}`)
      }
    }
  }

  // Message roles and content preview
  const messages = req.messages || req.body?.messages
  if (messages) {
    console.log(`  Message history:`)
    for (const msg of messages) {
      const role = msg.role
      let preview = ""
      if (typeof msg.content === "string") {
        preview = msg.content.slice(0, 100)
      } else if (Array.isArray(msg.content)) {
        const types = msg.content.map((p: any) => p.type)
        preview = `[${types.join(", ")}]`
        // Show text content preview
        const textPart = msg.content.find((p: any) => p.type === "text")
        if (textPart) {
          preview += ` "${textPart.text?.slice(0, 80)}..."`
        }
      }
      console.log(`    ${role}: ${preview}`)
    }
  }

  // Tools
  if (req.tools?.length) {
    const toolNames = req.tools.map((t: any) => t.name)
    console.log(`  Tools: ${toolNames.join(", ")}`)
  }

  // Beta headers
  const beta = req.headers?.["anthropic-beta"]
  if (beta) {
    console.log(`  Beta features: ${beta}`)
  }

  // Response
  if (resp) {
    console.log()
    console.log(`  Response:`)
    console.log(`    Status: ${resp.status}`)
    console.log(`    Model: ${resp.model}`)
    console.log(`    Stop reason: ${resp.stop_reason}`)
    console.log(`    Duration: ${resp.duration_ms}ms`)
    console.log(`    Input tokens: ${resp.input_tokens}`)
    console.log(`    Output tokens: ${resp.output_tokens}`)
    console.log(`    Cache read: ${resp.cache_read_tokens}`)
    console.log(`    Cache creation: ${resp.cache_creation_tokens}`)

    // Parse SSE stream for detailed analysis
    if (resp.raw_stream) {
      const stream = resp.raw_stream
      const events: any[] = []

      for (const line of stream.split("\n")) {
        if (!line.startsWith("data: ")) continue
        const data = line.slice(6)
        if (data === "[DONE]") continue
        try {
          events.push(JSON.parse(data))
        } catch {}
      }

      // Extract thinking blocks
      const thinkingDeltas: string[] = []
      const signatureDeltas: string[] = []
      const textDeltas: string[] = []
      const toolCalls: any[] = []
      let currentToolName = ""

      for (const evt of events) {
        if (evt.type === "content_block_start" && evt.content_block?.type === "thinking") {
          // thinking block started
        }
        if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use") {
          currentToolName = evt.content_block.name
          toolCalls.push({ name: currentToolName, id: evt.content_block.id, input: "" })
        }
        if (evt.type === "content_block_delta") {
          if (evt.delta?.type === "thinking_delta") {
            thinkingDeltas.push(evt.delta.thinking)
          }
          if (evt.delta?.type === "signature_delta") {
            signatureDeltas.push(evt.delta.signature)
          }
          if (evt.delta?.type === "text_delta") {
            textDeltas.push(evt.delta.text)
          }
          if (evt.delta?.type === "input_json_delta") {
            if (toolCalls.length) {
              toolCalls[toolCalls.length - 1].input += evt.delta.partial_json
            }
          }
        }
      }

      // Thinking
      if (thinkingDeltas.length > 0) {
        const fullThinking = thinkingDeltas.join("")
        console.log()
        console.log(`    ┌─ THINKING (${fullThinking.length} chars) ────────────`)
        // Show first 500 chars
        const lines = fullThinking.split("\n")
        for (const line of lines.slice(0, 20)) {
          console.log(`    │ ${line}`)
        }
        if (lines.length > 20) {
          console.log(`    │ ... (${lines.length - 20} more lines)`)
        }
        console.log(`    └──────────────────────────────────`)
      }

      // Signatures
      if (signatureDeltas.length > 0) {
        const sig = signatureDeltas.join("")
        console.log(`    Signature: ${sig.slice(0, 60)}... (${sig.length} chars)`)
      }

      // Text output
      if (textDeltas.length > 0) {
        const fullText = textDeltas.join("")
        console.log()
        console.log(`    ┌─ TEXT OUTPUT (${fullText.length} chars) ──────────`)
        const textLines = fullText.split("\n")
        for (const line of textLines.slice(0, 15)) {
          console.log(`    │ ${line}`)
        }
        if (textLines.length > 15) {
          console.log(`    │ ... (${textLines.length - 15} more lines)`)
        }
        console.log(`    └──────────────────────────────────`)
      }

      // Tool calls
      if (toolCalls.length > 0) {
        console.log()
        console.log(`    Tool calls:`)
        for (const tc of toolCalls) {
          let inputPreview = tc.input
          try {
            const parsed = JSON.parse(tc.input)
            inputPreview = JSON.stringify(parsed, null, 2).split("\n").slice(0, 5).join("\n")
          } catch {}
          console.log(`      - ${tc.name}(${inputPreview.slice(0, 200)})`)
        }
      }
    }
  }
  console.log()
}

// Summary
console.log(`${"=".repeat(80)}`)
console.log(`SUMMARY`)
console.log(`${"=".repeat(80)}`)

let totalInput = 0
let totalOutput = 0
let totalCacheRead = 0
let totalCacheCreate = 0
let totalDuration = 0
let totalThinkingChars = 0

for (const resp of responses) {
  totalInput += resp.input_tokens || 0
  totalOutput += resp.output_tokens || 0
  totalCacheRead += resp.cache_read_tokens || 0
  totalCacheCreate += resp.cache_creation_tokens || 0
  totalDuration += resp.duration_ms || 0

  if (resp.raw_stream) {
    for (const line of resp.raw_stream.split("\n")) {
      if (!line.startsWith("data: ")) continue
      try {
        const evt = JSON.parse(line.slice(6))
        if (evt.delta?.type === "thinking_delta") {
          totalThinkingChars += evt.delta.thinking.length
        }
      } catch {}
    }
  }
}

console.log(`Total API calls: ${requests.length}`)
console.log(`Total duration: ${(totalDuration / 1000).toFixed(1)}s`)
console.log(`Total input tokens: ${totalInput}`)
console.log(`Total output tokens: ${totalOutput}`)
console.log(`Total cache read tokens: ${totalCacheRead}`)
console.log(`Total cache creation tokens: ${totalCacheCreate}`)
console.log(`Total thinking chars: ${totalThinkingChars}`)
console.log(`Models used: ${[...new Set(responses.map((r) => r.model))].join(", ")}`)
console.log(`Unique tools: ${[...new Set(requests.flatMap((r) => r.tools?.map((t: any) => t.name) || []))].join(", ")}`)
