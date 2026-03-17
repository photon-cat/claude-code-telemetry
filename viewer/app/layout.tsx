import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Claude Telemetry",
  description: "Local telemetry viewer for Claude Code sessions",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
