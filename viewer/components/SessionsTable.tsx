"use client";

import { useState } from "react";
import type { SessionSummary, ApiCallPair } from "@/lib/types";
import { fmt, durFmt } from "./Metric";
import styles from "./SessionsTable.module.css";

function Badge({
  children,
  color = "blue",
}: {
  children: React.ReactNode;
  color?: "blue" | "green" | "purple" | "yellow" | "red" | "orange";
}) {
  return <span className={`${styles.badge} ${styles[`badge_${color}`]}`}>{children}</span>;
}

function timeAgo(ts: string | null): string {
  if (!ts) return "";
  const diff = Date.now() - new Date(ts).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function sizeStr(bytes: number): string {
  if (!bytes) return "";
  if (bytes > 1048576) return (bytes / 1048576).toFixed(1) + "MB";
  if (bytes > 1024) return (bytes / 1024).toFixed(1) + "KB";
  return bytes + "B";
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface TranscriptMessage {
  type: string;
  timestamp?: string;
  role?: string;
  content_preview?: string;
  thinking?: string;
  text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  stop_reason?: string;
  model?: string;
  content_blocks?: { type: string; text?: string; name?: string; input?: unknown }[];
}

interface SessionDetailData {
  summary: SessionSummary | null;
  transcriptSize: number;
  transcript?: { messages: TranscriptMessage[] };
  rawApiPairs?: ApiCallPair[];
}

type SessionWithSize = SessionSummary & { transcript_size?: number };

export default function SessionsTable({
  sessions,
}: {
  sessions: SessionWithSize[];
}) {
  const [selected, setSelected] = useState<SessionDetailData | null>(null);
  const [expandedBlocks, setExpandedBlocks] = useState<Set<number>>(new Set());
  const [expandedApiRows, setExpandedApiRows] = useState<Set<number>>(new Set());
  const [loadingSession, setLoadingSession] = useState(false);
  const [detailTab, setDetailTab] = useState<"conversation" | "api-calls">("conversation");

  async function showSession(id: string) {
    setLoadingSession(true);
    setDetailTab("conversation");
    const [sessionRes, transcriptRes, rawRes] = await Promise.all([
      fetch(`/api/session?id=${id}`),
      fetch(`/api/transcript?id=${id}`),
      fetch(`/api/session-raw?id=${id}`),
    ]);
    const sessionData = await sessionRes.json();
    const transcriptData = await transcriptRes.json();
    const rawData = await rawRes.json();
    setSelected({ ...sessionData, transcript: transcriptData, rawApiPairs: rawData.pairs || [] });
    setExpandedBlocks(new Set());
    setExpandedApiRows(new Set());
    setLoadingSession(false);
  }

  function toggleApiRow(idx: number) {
    setExpandedApiRows((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  function toggleBlock(idx: number) {
    setExpandedBlocks((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  if (!sessions.length) {
    return <div className={styles.empty}>No sessions yet</div>;
  }

  return (
    <>
      <div className={styles.sessionList}>
        {sessions.map((s) => {
          const displayName = s.last_prompt
            ? s.last_prompt.replace(/<[^>]+>/g, "").trim().slice(0, 100)
            : s.slug || s.session_id.slice(0, 12);

          return (
            <div
              key={s.session_id}
              className={styles.sessionCard}
              onClick={() => showSession(s.session_id)}
            >
              <div className={styles.cardTop}>
                <span className={styles.cardSlug}>
                  {s._state === "active" && <span className={styles.activeDot} />}
                  {s.slug || s.session_id.slice(0, 12)}
                </span>
                <span className={styles.cardMeta}>
                  {s._state === "active" ? (
                    <Badge color="green">active</Badge>
                  ) : (
                    <Badge color="purple">completed</Badge>
                  )}
                  {" "}{timeAgo(s.first_timestamp)} · {s.git_branch || "main"} · {sizeStr(s.transcript_size || 0)}
                </span>
              </div>
              <div className={styles.cardPrompt}>{displayName}</div>
              <div className={styles.cardStats}>
                <Badge color="blue">{(s.model || "").replace("claude-", "")}</Badge>
                <span className={styles.cardStatItem}>{s.message_count || 0} msgs</span>
                <span className={styles.cardStatItem}>{s.tool_results || 0} tools</span>
                <span className={styles.cardStatItem}>{fmt(s.total_output_tokens)} out</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Detail panel */}
      {(selected || loadingSession) && (
        <div className={styles.detail} onClick={(e) => { if (e.target === e.currentTarget) setSelected(null); }}>
          <div className={styles.detailInner}>
            <button className={styles.close} onClick={() => setSelected(null)}>&times;</button>

            {loadingSession && !selected ? (
              <div className={styles.empty}>Loading session...</div>
            ) : selected && (
              <>
                <h2 className={styles.detailTitle}>
                  {selected.summary?.slug || selected.summary?.session_id?.slice(0, 16) || "Session"}
                </h2>

                {selected.summary && (
                  <>
                    <div className={styles.detailMetrics}>
                      <div className={styles.detailMetric}>
                        <span className={styles.detailValue}>{selected.summary.message_count || 0}</span>
                        <span className={styles.detailLabel}>Messages</span>
                      </div>
                      <div className={styles.detailMetric}>
                        <span className={styles.detailValue}>{fmt(selected.summary.total_output_tokens)}</span>
                        <span className={styles.detailLabel}>Output</span>
                      </div>
                      <div className={styles.detailMetric}>
                        <span className={styles.detailValue}>{fmt(selected.summary.total_cache_read_tokens)}</span>
                        <span className={styles.detailLabel}>Cache</span>
                      </div>
                      <div className={styles.detailMetric}>
                        <span className={styles.detailValue}>{selected.summary.tool_results || 0}</span>
                        <span className={styles.detailLabel}>Tools</span>
                      </div>
                    </div>
                    <p className={styles.detailMeta}>
                      {selected.summary.model || "-"} · {selected.summary.git_branch || "-"} · v{selected.summary.version || "-"} · {sizeStr(selected.transcriptSize)}
                    </p>
                  </>
                )}

                {/* Detail tabs */}
                <div className={styles.detailTabs}>
                  <button
                    className={`${styles.detailTab} ${detailTab === "conversation" ? styles.detailTabActive : ""}`}
                    onClick={() => setDetailTab("conversation")}
                  >
                    Conversation ({selected.transcript?.messages?.length || 0})
                  </button>
                  <button
                    className={`${styles.detailTab} ${detailTab === "api-calls" ? styles.detailTabActive : ""}`}
                    onClick={() => setDetailTab("api-calls")}
                  >
                    Raw API ({selected.rawApiPairs?.length || 0})
                  </button>
                </div>

                {/* API Calls tab */}
                {detailTab === "api-calls" && selected.rawApiPairs && (
                  selected.rawApiPairs.length === 0 ? (
                    <div className={styles.apiEmpty}>
                      No raw API data for this session. Run the proxy to capture:
                      <code>./scripts/claude-with-telemetry.sh</code>
                    </div>
                  ) : (
                    <div className={styles.apiTable}>
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Model</th>
                            <th>In</th>
                            <th>Out</th>
                            <th>Cache</th>
                            <th>Duration</th>
                            <th>Thinking</th>
                            <th>Stop</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selected.rawApiPairs.map((p, pi) => {
                            const r = p.response || {};
                            return (
                              <Fragment key={pi}>
                                <tr onClick={() => toggleApiRow(pi)}>
                                  <td>{pi + 1}</td>
                                  <td><Badge color="blue">{(p.request.model || "-").replace("claude-", "")}</Badge></td>
                                  <td>{fmt(r.input_tokens)}</td>
                                  <td>{fmt(r.output_tokens)}</td>
                                  <td>{fmt(r.cache_read_tokens)}</td>
                                  <td>{durFmt(r.duration_ms)}</td>
                                  <td>{p.thinking ? <Badge color="purple">{(p.thinking.length / 1000).toFixed(1)}K</Badge> : "-"}</td>
                                  <td><Badge color={r.stop_reason === "end_turn" ? "green" : "yellow"}>{r.stop_reason || "-"}</Badge></td>
                                </tr>
                                {expandedApiRows.has(pi) && (
                                  <tr>
                                    <td colSpan={8} className={styles.expandedApiCell}>
                                      {p.thinking && <div className={styles.thinkingBlock}>{p.thinking}</div>}
                                      {p.text && <div className={styles.textBlock}>{p.text.slice(0, 3000)}{p.text.length > 3000 ? `\n... (${p.text.length} total)` : ""}</div>}
                                      {p.toolCalls?.map((tc, j) => {
                                        const inp = typeof tc.input === "string" ? tc.input.slice(0, 500) : JSON.stringify(tc.input || {}, null, 2).slice(0, 500);
                                        return (
                                          <div key={j} className={styles.toolBlock}>
                                            <span className={styles.toolName}>{tc.name}</span>
                                            <pre>{escHtml(inp)}</pre>
                                          </div>
                                        );
                                      })}
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )
                )}

                {/* Conversation thread */}
                {detailTab === "conversation" && selected.transcript?.messages && (
                  <div className={styles.conversation}>
                    {selected.transcript.messages.map((msg, i) => (
                      <div key={i} className={`${styles.msg} ${styles[`msg_${msg.type}`]}`}>
                        <div className={styles.msgHeader}>
                          <Badge color={msg.type === "user" ? "blue" : "green"}>
                            {msg.type}
                          </Badge>
                          <span className={styles.msgTime}>
                            {(msg.timestamp || "").slice(11, 19)}
                          </span>
                          {msg.usage && (
                            <span className={styles.msgTokens}>
                              {fmt(msg.usage.input_tokens)}in / {fmt(msg.usage.output_tokens)}out
                              {msg.usage.cache_read_input_tokens ? ` / ${fmt(msg.usage.cache_read_input_tokens)}cache` : ""}
                            </span>
                          )}
                          {msg.stop_reason && (
                            <Badge color={msg.stop_reason === "end_turn" ? "green" : "yellow"}>
                              {msg.stop_reason}
                            </Badge>
                          )}
                          {msg.content_blocks && msg.content_blocks.length > 0 && (
                            <button className={styles.expandBtn} onClick={() => toggleBlock(i)}>
                              {expandedBlocks.has(i) ? "collapse" : "expand"}
                            </button>
                          )}
                        </div>

                        {msg.type === "user" && msg.content_preview && (
                          <div className={styles.userPrompt}>{msg.content_preview}</div>
                        )}

                        {msg.type === "assistant" && !expandedBlocks.has(i) && (
                          <div className={styles.collapsedPreview}>
                            {msg.thinking && <span className={styles.previewThinking}>thinking ({msg.thinking.length} chars)</span>}
                            {msg.text && <span className={styles.previewText}>{msg.text.slice(0, 120)}...</span>}
                            {msg.content_blocks?.filter(b => b.type === "tool_use").map((tc, j) => (
                              <span key={j} className={styles.previewTool}>{tc.name}</span>
                            ))}
                          </div>
                        )}

                        {msg.type === "assistant" && expandedBlocks.has(i) && msg.content_blocks && (
                          <div className={styles.expandedContent}>
                            {msg.content_blocks.map((block, j) => {
                              if (block.type === "thinking" && block.text) {
                                return <div key={j} className={styles.thinkingBlock}>{block.text}</div>;
                              }
                              if (block.type === "text" && block.text) {
                                return <div key={j} className={styles.textBlock}>{block.text}</div>;
                              }
                              if (block.type === "tool_use") {
                                const inp = typeof block.input === "string"
                                  ? block.input.slice(0, 500)
                                  : JSON.stringify(block.input || {}, null, 2).slice(0, 500);
                                return (
                                  <div key={j} className={styles.toolBlock}>
                                    <span className={styles.toolName}>{block.name}</span>
                                    <pre>{escHtml(inp)}</pre>
                                  </div>
                                );
                              }
                              return null;
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Fragment({ children }: { children: React.ReactNode; key?: number }) {
  return <>{children}</>;
}
