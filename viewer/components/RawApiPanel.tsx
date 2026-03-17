"use client";

import { useState, useEffect } from "react";
import type { ApiCallPair } from "@/lib/types";
import Metric, { MetricsRow, fmt, durFmt } from "./Metric";
import styles from "./RawApiPanel.module.css";

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export default function RawApiPanel() {
  const [dates, setDates] = useState<string[]>([]);
  const [date, setDate] = useState("");
  const [pairs, setPairs] = useState<ApiCallPair[]>([]);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/raw")
      .then((r) => r.json())
      .then((data) => {
        setDates(data.dates || []);
        if (data.dates?.length) setDate(data.dates[0]);
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!date) return;
    setLoading(true);
    fetch(`/api/raw?date=${date}`)
      .then((r) => r.json())
      .then((data) => {
        setPairs(data.pairs || []);
        setExpanded(new Set());
      })
      .finally(() => setLoading(false));
  }, [date]);

  function toggle(idx: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  if (loading && !dates.length) {
    return <div className={styles.empty}>Loading...</div>;
  }

  if (!dates.length) {
    return (
      <div className={styles.empty}>
        <p>No raw API captures yet.</p>
        <p className={styles.hint}>
          Run the proxy to capture API traffic with thinking traces:
        </p>
        <code className={styles.code}>
          ./telemetry/claude-telemetry-plugin/scripts/claude-with-telemetry.sh
        </code>
      </div>
    );
  }

  let totalOut = 0, totalIn = 0, totalCache = 0, totalDur = 0, thinkingCount = 0;
  for (const p of pairs) {
    if (p.response) {
      totalOut += p.response.output_tokens || 0;
      totalIn += p.response.input_tokens || 0;
      totalCache += p.response.cache_read_tokens || 0;
      totalDur += p.response.duration_ms || 0;
    }
    if (p.thinking) thinkingCount++;
  }

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <h2>API MITM Captures</h2>
        <select
          className={styles.datePicker}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        >
          {dates.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className={styles.empty}>Loading...</div>
      ) : (
        <>
          <MetricsRow>
            <Metric value={pairs.length.toString()} label="API Calls" />
            <Metric value={fmt(totalOut)} label="Output Tokens" />
            <Metric value={fmt(totalIn)} label="Input Tokens" />
            <Metric value={fmt(totalCache)} label="Cache Read" />
            <Metric value={durFmt(totalDur)} label="Total Time" />
            <Metric value={thinkingCount.toString()} label="w/ Thinking" />
          </MetricsRow>

          <table className={styles.table}>
            <thead>
              <tr>
                <th>#</th>
                <th>Model</th>
                <th>Msgs</th>
                <th>Tools</th>
                <th>In</th>
                <th>Out</th>
                <th>Cache</th>
                <th>Duration</th>
                <th>Thinking</th>
                <th>Stop</th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((p) => {
                const r = p.response || {};
                return (
                  <Fragment key={p.idx}>
                    <tr onClick={() => toggle(p.idx)}>
                      <td>{p.idx + 1}</td>
                      <td>
                        <span className={styles.badge_blue}>
                          {(p.request.model || "-").replace("claude-", "")}
                        </span>
                      </td>
                      <td>{p.request.messages_count || 0}</td>
                      <td>{p.request.tools_count || 0}</td>
                      <td>{fmt(r.input_tokens)}</td>
                      <td>{fmt(r.output_tokens)}</td>
                      <td>{fmt(r.cache_read_tokens)}</td>
                      <td>{durFmt(r.duration_ms)}</td>
                      <td>
                        {p.thinking ? (
                          <span className={styles.badge_purple}>
                            {(p.thinking.length / 1000).toFixed(1)}K
                          </span>
                        ) : "-"}
                      </td>
                      <td>
                        <span className={r.stop_reason === "end_turn" ? styles.badge_green : styles.badge_yellow}>
                          {r.stop_reason || "-"}
                        </span>
                      </td>
                    </tr>
                    {expanded.has(p.idx) && (
                      <tr>
                        <td colSpan={10} className={styles.expandedCell}>
                          {p.thinking && (
                            <div className={styles.thinkingBlock}>
                              <div className={styles.blockLabel}>Thinking ({p.thinking.length} chars)</div>
                              {p.thinking}
                            </div>
                          )}
                          {p.text && (
                            <div className={styles.textBlock}>
                              <div className={styles.blockLabel}>Output</div>
                              {p.text.slice(0, 3000)}
                              {p.text.length > 3000 ? `\n... (${p.text.length} chars total)` : ""}
                            </div>
                          )}
                          {p.toolCalls?.map((tc, j) => {
                            const inp = typeof tc.input === "string"
                              ? tc.input.slice(0, 500)
                              : JSON.stringify(tc.input || {}, null, 2).slice(0, 500);
                            return (
                              <div key={j} className={styles.toolBlock}>
                                <span className={styles.toolName}>{tc.name}</span>
                                <pre>{escHtml(inp)}</pre>
                              </div>
                            );
                          })}
                          {!p.thinking && !p.text && (!p.toolCalls || !p.toolCalls.length) && (
                            <div className={styles.muted}>No parsed content</div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Fragment({ children }: { children: React.ReactNode; key?: number }) {
  return <>{children}</>;
}
