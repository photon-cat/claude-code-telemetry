// WebSocket message types for agent <-> server communication

export interface WsEnvelope {
  id: string;
  type: string;
  ts: string;
  agent_id?: string;
}

// --- Auth (first message after connect) ---

export interface AuthMsg extends WsEnvelope {
  type: "auth";
  key: string;
  hostname: string;
  agent_name?: string;
}

export interface AuthResultMsg extends WsEnvelope {
  type: "auth_result";
  ok: boolean;
  error?: string;
  agent_id: string;
}

// --- Agent -> Server ---

export interface HeartbeatMsg extends WsEnvelope {
  type: "heartbeat";
  hostname: string;
  uptime_s: number;
  cc_sessions: { session_id: string; state: "active" | "idle" }[];
}

export interface SessionStartMsg extends WsEnvelope {
  type: "session_start";
  session: import("./types").SessionSummary;
}

export interface SessionStopMsg extends WsEnvelope {
  type: "session_stop";
  session_id: string;
  summary: import("./types").SessionSummary;
}

export interface TelemetryUpdateMsg extends WsEnvelope {
  type: "telemetry_update";
  session_id: string;
  delta: Partial<import("./types").SessionSummary>;
}

export interface CcOutputMsg extends WsEnvelope {
  type: "cc_output";
  managed_id: string;
  stream: "stdout" | "stderr";
  data: string; // base64
}

export interface CcStatusMsg extends WsEnvelope {
  type: "cc_status";
  managed_id: string;
  session_id?: string;
  status: "running" | "stopped" | "error";
  exit_code?: number;
}

export interface ApiTrafficMsg extends WsEnvelope {
  type: "api_traffic";
  request_id: string;
  phase: "request" | "response";
  payload: Record<string, unknown>;
}

// --- Server -> Agent ---

export interface CcStartCmd extends WsEnvelope {
  type: "cc_start";
  cwd: string;
  prompt?: string;
  model?: string;
  args?: string[];
}

export interface CcStopCmd extends WsEnvelope {
  type: "cc_stop";
  managed_id: string;
  signal?: "SIGTERM" | "SIGINT";
}

export interface CcRestartCmd extends WsEnvelope {
  type: "cc_restart";
  managed_id: string;
}

export interface CcSendPromptCmd extends WsEnvelope {
  type: "cc_send_prompt";
  managed_id: string;
  text: string;
}

export interface CcInterruptCmd extends WsEnvelope {
  type: "cc_interrupt";
  managed_id: string;
}

// --- Bidirectional ---

export interface AckMsg extends WsEnvelope {
  type: "ack";
  ref_id: string;
  ok: boolean;
  error?: string;
}

export type AgentMessage =
  | AuthMsg
  | HeartbeatMsg
  | SessionStartMsg
  | SessionStopMsg
  | TelemetryUpdateMsg
  | CcOutputMsg
  | CcStatusMsg
  | ApiTrafficMsg
  | AckMsg;

export type ServerMessage =
  | AuthResultMsg
  | CcStartCmd
  | CcStopCmd
  | CcRestartCmd
  | CcSendPromptCmd
  | CcInterruptCmd
  | AckMsg;

export function makeId(): string {
  return crypto.randomUUID();
}

export function makeEnvelope(type: string): WsEnvelope {
  return { id: makeId(), type, ts: new Date().toISOString() };
}
