"use client";

import styles from "./Metric.module.css";

export function fmt(n: number | undefined | null): string {
  if (!n) return "0";
  if (n > 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n > 1_000) return (n / 1_000).toFixed(1) + "K";
  return n.toString();
}

export function durFmt(ms: number | undefined | null): string {
  if (!ms) return "-";
  if (ms > 60_000) return (ms / 60_000).toFixed(1) + "m";
  return (ms / 1_000).toFixed(1) + "s";
}

interface MetricProps {
  value: string;
  label: string;
}

export default function Metric({ value, label }: MetricProps) {
  return (
    <div className={styles.metric}>
      <div className={styles.value}>{value}</div>
      <div className={styles.label}>{label}</div>
    </div>
  );
}

export function MetricsRow({ children }: { children: React.ReactNode }) {
  return <div className={styles.row}>{children}</div>;
}
