"use client";

import { useState, useEffect } from "react";
import type { OverviewData } from "@/lib/types";
import { fmt } from "@/components/Metric";
import Tabs from "@/components/Tabs";
import SessionsTable from "@/components/SessionsTable";
import RawApiPanel from "@/components/RawApiPanel";
import styles from "./page.module.css";

const TABS = [
  { id: "sessions", label: "sessions" },
  { id: "api-mitm", label: "api mitm" },
];

export default function Home() {
  const [tab, setTab] = useState("sessions");
  const [data, setData] = useState<OverviewData | null>(null);

  useEffect(() => {
    fetch("/api/overview")
      .then((r) => r.json())
      .then(setData);
  }, []);

  if (!data) {
    return (
      <div className={styles.page}>
        <div className={styles.loading}>Loading...</div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>
          <span className={styles.accent}>Claude</span> Telemetry
        </h1>
        <div className={styles.stats}>
          <span>
            <strong>{data.totals.sessions}</strong> sessions
          </span>
          <span>
            <strong>{fmt(data.totals.totalOutput)}</strong> output tokens
          </span>
          <span>
            <strong>{fmt(data.totals.totalCacheRead)}</strong> cache read
          </span>
        </div>
      </header>

      <Tabs tabs={TABS} activeId={tab} onTabChange={setTab} />

      <main className={styles.main}>
        <div className={styles.content}>
          {tab === "sessions" && <SessionsTable sessions={data.sessions} />}
          {tab === "api-mitm" && <RawApiPanel />}
        </div>
      </main>
    </div>
  );
}
