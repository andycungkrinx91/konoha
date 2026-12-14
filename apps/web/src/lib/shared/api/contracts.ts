/**
 * Monorepo-ready TypeScript API contracts for Konoha Web Console.
 * Designed for direct extraction into a shared workspace package (e.g. @konoha/contracts)
 * when migrating the backend gateway to NestJS + TypeScript.
 */

export interface ApiErrorShape {
  status: number;
  code?: string;
  message: string;
  error_id?: string;
  retry_after?: number;
  /** NestJS ValidationPipe / HttpException compatibility fields */
  statusCode?: number;
  error?: string;
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | 'checking' | string;
  port: number;
  version: string;
  uptime_sec?: number;
}

export interface AuthStatusResponse {
  ok?: boolean;
  authenticated: boolean;
  is_bootstrap?: boolean;
  needs_initial_setup?: boolean;
  requires_password_change?: boolean;
}

export interface LoginResponse {
  ok?: boolean;
  token?: string;
  is_bootstrap?: boolean;
  requires_password_change?: boolean;
}

export interface VersionStatusSnapshot {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  checked_at?: string | null;
  source?: 'cache' | 'remote' | 'offline' | 'skipped' | 'none';
  check_status?: 'idle' | 'ok' | 'offline' | 'disabled' | 'skipped' | string;
  upgrade_command?: string;
}

export interface SystemMetricsResponse {
  system?: {
    cpu?: { system_pct?: number; process_pct?: number; cores?: number };
    memory?: { used_pct?: number; used_gb?: number; total_gb?: number; heap_mb?: number; rss_mb?: number };
    disk?: { mounts?: Array<{ mount: string; used_pct: number; used_gb: number; total_gb: number }> };
    gpu?: { available?: boolean; util_pct?: number; name?: string; vram_used_mb?: number; vram_total_mb?: number; provider?: string };
    uptime_sec?: number;
    host?: { hostname?: string; platform?: string; arch?: string; node?: string };
  };
  features?: Record<string, unknown>;
  version_status?: VersionStatusSnapshot | null;
}

export interface AgentSummary {
  name: string;
  role?: string;
  status?: string;
  model?: string;
  description?: string;
}

export interface SkillRecord {
  name: string;
  description?: string;
  category?: string;
  source?: string;
  tokens?: number;
}

export interface TaskRecord {
  id: string;
  title?: string;
  description?: string;
  status?: string;
  agent?: string;
  review_mode?: string;
  project_path?: string;
  session_id?: string;
  client?: string;
  dor_result?: { ready?: boolean; score?: number; confidence?: string; missing?: string[] };
  slop_result?: { pass?: boolean; score?: number; findings?: unknown[] };
  slop_cycles?: number;
  evidence?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export type GatePlanSource = 'dispatch_result' | 'status' | 'plan.md' | 'recorded_tasks' | 'not_recorded';

export interface GatePlanSection {
  title: string;
  content: string;
}

export interface GateTaskItem {
  id?: string;
  agent?: string;
  task?: string;
  status?: string;
  result?: string;
  summary?: string;
  files_modified?: string[];
  validation?: string[];
}

export interface GateCompletedWork {
  id: string;
  agent: string;
  task: string;
  summary: string;
  files_modified: string[];
}

export interface GateValidationEvidence {
  task_id: string;
  agent: string;
  status: string;
  checks: string[];
}

export interface GatePromptOption {
  id: string;
  label: string;
  action: string;
  description?: string;
  accepts_text?: boolean;
}

export interface GateInteractivePrompt {
  gate?: string;
  gate_name?: string;
  title?: string;
  question?: string;
  input_mode?: string;
  choices?: string[];
  refinement_option?: string | null;
  plan?: string;
  plan_path?: string | null;
  plan_sections?: GatePlanSection[];
  plan_source?: GatePlanSource;
  implemented?: string;
  modified_files?: string[];
  completed_work?: GateCompletedWork[];
  validation_evidence?: GateValidationEvidence[];
  risks?: string[];
  report_path?: string | null;
  options?: GatePromptOption[];
}

export interface GateEnvelope {
  gate?: 'gate_1' | 'gate_2' | string;
  status?: string;
  phase?: string;
  hitl_gate?: string;
  task_id?: string;
  task_dir?: string;
  message?: string;
  choices?: string[];
  plan?: string;
  plan_path?: string | null;
  plan_sections?: GatePlanSection[];
  plan_source?: GatePlanSource;
  tasks?: GateTaskItem[];
  confidence?: number;
  report?: string | null;
  report_path?: string | null;
  implemented?: string;
  modified_files?: string[];
  completed_work?: GateCompletedWork[];
  validation_evidence?: GateValidationEvidence[];
  risks?: string[];
  interactive_prompt?: GateInteractivePrompt;
}

export interface WorkflowArchitectureBoundaries {
  zero_slop?: boolean;
  circuit_breaker_active?: boolean;
  token_budget?: number;
  max_remediations?: number;
}

export interface WorkflowBrief {
  objective?: string;
  plan_reference?: string;
  architecture_boundaries?: WorkflowArchitectureBoundaries;
  validation_criteria?: string;
  created_at?: string;
}

export interface WorkflowTodoItem {
  id?: string;
  task?: string;
  title?: string;
  content?: string;
  agent?: string;
  status?: string;
  parallel_group?: string;
}

export interface TaskWorkflowSnapshot {
  phase: string;
  plan: string | null;
  plan_path: string | null;
  brief: WorkflowBrief | null;
  tasks: WorkflowTodoItem[];
}

export interface SdlcTaskDetailResponse {
  task: TaskRecord;
  gate: GateEnvelope | null;
  workflow?: TaskWorkflowSnapshot | null;
}

export interface GateVerdictRequest {
  action?: 'approve' | 'sign_off' | 'reject' | 'regenerate' | 'refine' | 'remediation' | 'custom';
  choice?: string;
  refinement?: string;
  feedback?: string;
  note?: string;
  status?: string;
}

export interface GateVerdictResponse {
  ok: boolean;
  task: TaskRecord;
  gate_result?: {
    handled?: boolean;
    next_phase?: string;
    action?: string;
    approved?: boolean;
    regenerated?: boolean;
    remediation?: boolean;
  };
  gate?: GateEnvelope | null;
  error?: string;
}

export interface ClientRecord {
  id: string;
  name: string;
  configPath?: string;
  configured: boolean;
}

export interface BridgeRecord {
  id?: string;
  name: string;
  status?: string;
  enabled?: boolean;
}

export interface SdlcConfigPayload {
  hitl_mode: 'enabled' | 'disabled';
}

export interface ApiTransport {
  request<T = unknown>(path: string, options?: RequestInit): Promise<T>;
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  put<T = unknown>(path: string, body?: unknown): Promise<T>;
  delete<T = unknown>(path: string): Promise<T>;
  resolveUrl(path: string): string;
}

export interface KonohaApiAdapter {
  readonly baseUrl: string;
  health(): Promise<HealthResponse>;
  auth: {
    status(): Promise<AuthStatusResponse>;
    login(password: string): Promise<LoginResponse>;
    logout(): Promise<unknown>;
    setupPassword(new_password: string, confirm_password: string): Promise<unknown>;
    changePassword(current_password: string, new_password: string): Promise<unknown>;
  };
  system: {
    metrics(): Promise<SystemMetricsResponse>;
    version: (refresh?: boolean) => Promise<VersionStatusSnapshot>;
  };
  sdlc: {
    updateConfig(payload: SdlcConfigPayload): Promise<unknown>;
  };
  agents: {
    list(): Promise<AgentSummary[]>;
  };
  skills: {
    list(): Promise<SkillRecord[]>;
  };
  clients: {
    list(): Promise<ClientRecord[]>;
  };
  bridges: {
    list(): Promise<BridgeRecord[]>;
  };
  tasks: {
    list(): Promise<TaskRecord[]>;
  };
  normalizeError(status: number, payload: unknown, fallbackMessage?: string): ApiErrorShape;
  eventsUrl(): string;
}
