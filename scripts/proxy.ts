import { mkdirSync, appendFileSync } from "fs"
import { join, dirname } from "path"

import { homedir } from "os"

const ANTHROPIC_HOST = "https://api.anthropic.com"
const PORT = parseInt(process.env.PROXY_PORT || "9876")
const TELEMETRY_HOME = process.env.CLAUDE_TELEMETRY_HOME || join(homedir(), ".claude-telemetry")
const DATE = new Date().toISOString().slice(0, 10)
const LOG_DIR = join(TELEMETRY_HOME, "logs", "raw-api", DATE)
mkdirSync(LOG_DIR, { recursive: true })

function logEntry(entry: Record<string, any>) {
  const line = JSON.stringify(entry) + "\n"
  appendFileSync(join(LOG_DIR, "all.jsonl"), line)
  // Also write per-endpoint files
  const endpoint = entry.endpoint?.replace(/\//g, "_") || "unknown"
  appendFileSync(join(LOG_DIR, `${endpoint}.jsonl`), line)
  // Also write to global latest
  const latestDir = join(TELEMETRY_HOME, "logs", "raw-api")
  appendFileSync(join(latestDir, "latest.jsonl"), line)
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url)
    // Handle both clients:
    // - Claude Code sends /v1/messages (base URL is just the host)
    // - OpenCode sends /messages (base URL includes /v1)
    const path = url.pathname.startsWith("/v1/") ? url.pathname : `/v1${url.pathname}`
    const targetUrl = `${ANTHROPIC_HOST}${path}${url.search}`
    const requestId = crypto.randomUUID()
    const startTime = Date.now()

    // Capture request headers (redact auth/token values)
    const reqHeaders: Record<string, string> = {}
    req.headers.forEach((value, key) => {
      const k = key.toLowerCase()
      if (k === "x-api-key" || k === "authorization") {
        reqHeaders[key] = value.slice(0, 15) + "..." + value.slice(-4)
      } else {
        reqHeaders[key] = value
      }
    })

    // Read request body
    const reqBody = await req.text()
    let reqJson: any = null
    try {
      reqJson = JSON.parse(reqBody)
    } catch {}

    // Log the request
    const requestEntry = {
      _ts: new Date().toISOString(),
      _type: "request",
      _id: requestId,
      method: req.method,
      endpoint: url.pathname,
      headers: reqHeaders,
      body: reqJson ?? reqBody,
      // Extract key metadata
      model: reqJson?.model,
      stream: reqJson?.stream,
      max_tokens: reqJson?.max_tokens,
      system_length: Array.isArray(reqJson?.system)
        ? reqJson.system.length
        : reqJson?.system
          ? 1
          : 0,
      messages_count: reqJson?.messages?.length,
      tools_count: reqJson?.tools?.length,
      // Full message content for analysis
      messages: reqJson?.messages,
      system: reqJson?.system,
      tools: reqJson?.tools,
    }
    logEntry(requestEntry)

    // Forward request to Anthropic
    const forwardHeaders = new Headers()
    req.headers.forEach((value, key) => {
      const k = key.toLowerCase()
      // Don't forward host or accept-encoding (we want uncompressed for logging)
      if (k !== "host" && k !== "accept-encoding") {
        forwardHeaders.set(key, value)
      }
    })

    try {
      const response = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: req.method !== "GET" && req.method !== "HEAD" ? reqBody : undefined,
      })

      const isStreaming = response.headers.get("content-type")?.includes("text/event-stream")

      if (isStreaming) {
        // For SSE streams, we tee the stream to log it while passing through
        const responseHeaders = new Headers(response.headers)
        // Remove content-encoding since Bun's fetch already decompressed
        responseHeaders.delete("content-encoding")
        responseHeaders.delete("content-length")
        const body = response.body
        if (!body) {
          logEntry({
            _ts: new Date().toISOString(),
            _type: "response_error",
            _id: requestId,
            error: "No response body",
            duration_ms: Date.now() - startTime,
          })
          return new Response(null, { status: response.status, headers: responseHeaders })
        }

        const [stream1, stream2] = body.tee()

        // Assemble the complete response from the stream in background
        ;(async () => {
          const reader = stream2.getReader()
          const decoder = new TextDecoder()
          let inputTokens = 0
          let outputTokens = 0
          let cacheRead = 0
          let cacheCreation = 0
          let model = ""
          let messageId = ""
          let stopReason = ""

          // Assembled output — the actual response content
          const thinkingParts: string[] = []
          const textParts: string[] = []
          const toolCalls: { name: string; id: string; input: string }[] = []
          const signatures: string[] = []

          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              const text = decoder.decode(value, { stream: true })

              for (const line of text.split("\n")) {
                if (!line.startsWith("data: ")) continue
                const data = line.slice(6)
                if (data === "[DONE]") continue
                try {
                  const evt = JSON.parse(data)

                  // Metadata from message lifecycle events
                  if (evt.type === "message_start" && evt.message) {
                    model = evt.message.model
                    messageId = evt.message.id
                    if (evt.message.usage) {
                      inputTokens = evt.message.usage.input_tokens || 0
                      cacheRead = evt.message.usage.cache_read_input_tokens || 0
                      cacheCreation = evt.message.usage.cache_creation_input_tokens || 0
                    }
                  }
                  if (evt.type === "message_delta") {
                    stopReason = evt.delta?.stop_reason || stopReason
                    if (evt.usage) {
                      outputTokens = evt.usage.output_tokens || 0
                    }
                  }

                  // Assemble content blocks
                  if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use") {
                    toolCalls.push({ name: evt.content_block.name, id: evt.content_block.id, input: "" })
                  }
                  if (evt.delta?.type === "thinking_delta") thinkingParts.push(evt.delta.thinking)
                  if (evt.delta?.type === "text_delta") textParts.push(evt.delta.text)
                  if (evt.delta?.type === "signature_delta") signatures.push(evt.delta.signature)
                  if (evt.delta?.type === "input_json_delta" && toolCalls.length) {
                    toolCalls[toolCalls.length - 1].input += evt.delta.partial_json
                  }
                } catch {}
              }
            }
          } catch (e) {
            textParts.push(`[STREAM_ERROR: ${e}]`)
          }

          // Parse tool inputs from assembled JSON strings
          const parsedTools = toolCalls.map((tc) => {
            try { return { ...tc, input: JSON.parse(tc.input) } } catch { return tc }
          })

          logEntry({
            _ts: new Date().toISOString(),
            _type: "response",
            _id: requestId,
            status: response.status,
            model,
            message_id: messageId,
            stop_reason: stopReason,
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            cache_read_tokens: cacheRead,
            cache_creation_tokens: cacheCreation,
            duration_ms: Date.now() - startTime,
            // Assembled response content — no raw stream, no control char issues
            thinking: thinkingParts.join("") || null,
            text: textParts.join("") || null,
            tool_calls: parsedTools.length ? parsedTools : null,
            signatures: signatures.length ? signatures : null,
            headers: Object.fromEntries(responseHeaders.entries()),
          })
        })()

        return new Response(stream1, {
          status: response.status,
          headers: responseHeaders,
        })
      } else {
        // Non-streaming response - read fully, log, return
        const respBody = await response.text()
        let respJson: any = null
        try {
          respJson = JSON.parse(respBody)
        } catch {}

        logEntry({
          _ts: new Date().toISOString(),
          _type: "response",
          _id: requestId,
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          body: respJson ?? respBody,
          model: respJson?.model,
          stop_reason: respJson?.stop_reason,
          input_tokens: respJson?.usage?.input_tokens,
          output_tokens: respJson?.usage?.output_tokens,
          cache_read_tokens: respJson?.usage?.cache_read_input_tokens,
          cache_creation_tokens: respJson?.usage?.cache_creation_input_tokens,
          duration_ms: Date.now() - startTime,
        })

        const respHeaders = new Headers(response.headers)
        respHeaders.delete("content-encoding")
        respHeaders.delete("content-length")
        return new Response(respBody, {
          status: response.status,
          headers: respHeaders,
        })
      }
    } catch (error: any) {
      logEntry({
        _ts: new Date().toISOString(),
        _type: "proxy_error",
        _id: requestId,
        error: error.message,
        stack: error.stack,
        duration_ms: Date.now() - startTime,
      })
      return new Response(JSON.stringify({ error: "Proxy error", detail: error.message }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      })
    }
  },
})

console.log(`Anthropic telemetry proxy running on http://localhost:${PORT}`)
console.log(`Forwarding to ${ANTHROPIC_HOST}`)
console.log(`Logging to ${LOG_DIR}`)
