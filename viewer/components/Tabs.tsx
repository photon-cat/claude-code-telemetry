"use client";

import styles from "./Tabs.module.css";

interface TabItem {
  id: string;
  label: string;
}

export default function Tabs({
  tabs,
  activeId,
  onTabChange,
}: {
  tabs: TabItem[];
  activeId: string;
  onTabChange: (id: string) => void;
}) {
  return (
    <div className={styles.tabs}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          className={`${styles.tab} ${tab.id === activeId ? styles.active : ""}`}
          onClick={() => onTabChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
