export interface SessionSummary {
  session_id: string;
  slug: string | null;
  model: string | null;
  version: string | null;
  git_branch: string | null;
  cwd: string | null;
  message_count: number;
  user_messages: number;
  assistant_messages: number;
  tool_results: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_read_tokens: number;
  total_cache_creation_tokens: number;
  first_timestamp: string | null;
  last_timestamp: string | null;
  last_prompt: string | null;
  transcript_path: string | null;
  _ts?: string;
  _type?: string;
  _state?: string;
  _date?: string;
}

export interface TranscriptEntry {
  type: string;
  userType?: string;
  uuid?: string;
  parentUuid?: string;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
  version?: string;
  toolUseID?: string;
  toolUseResult?: unknown;
  slug?: string;
  lastPrompt?: string;
  message?: {
    role?: string;
    type?: string;
    model?: string;
    content?: string | ContentBlock[];
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
    stop_reason?: string;
  };
}

export interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  id?: string;
  input?: unknown;
}

export interface HookEvent {
  _ts: string;
  _event: string;
  _date: string;
  session_id?: string;
  tool_name?: string;
  tool_input?: { file_path?: string; command?: string; pattern?: string };
  prompt?: string;
  source?: string;
  hook_event_name?: string;
}

export interface ApiCallPair {
  idx: number;
  request: {
    model?: string;
    endpoint?: string;
    thinking_config?: unknown;
    max_tokens?: number;
    messages_count?: number;
    tools_count?: number;
    system_count?: number;
    effort?: string;
  };
  response: {
    model?: string;
    status?: number;
    stop_reason?: string;
    input_tokens?: number;
    output_tokens?: number;
    cache_read_tokens?: number;
    cache_creation_tokens?: number;
    duration_ms?: number;
    stream_bytes?: number;
  } | null;
  thinking: string;
  text: string;
  toolCalls: { name: string; id?: string; input: unknown }[];
  hasSignature: boolean;
}

export interface OverviewData {
  sessions: SessionSummary[];
  dates: string[];
  rawDates: string[];
  totals: {
    sessions: number;
    totalOutput: number;
    totalInput: number;
    totalCacheRead: number;
  };
}

export interface AgentConfig {
  port: number;
  proxy_port: number;
  telemetry_home: string;
  server_url?: string;
  server_key?: string;
  agent_id?: string;
  agent_name?: string;
}
