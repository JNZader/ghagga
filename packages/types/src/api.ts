// ─── Enums / Unions ─────────────────────────────────────────────

// CONVENTION: All status/enum/discriminated-union types shared between
// ghagga-core (runtime) and the @ghagga/types API surface MUST be canonical
// in ghagga-core and re-exported from here. This prevents drift like the
// ReviewStatus PARTIAL issue (resolved in PR #186).
//
// Single source of truth: ReviewStatus and ReviewMode are defined in
// `ghagga-core` (the review engine runtime). We re-export them here so the
// dashboard / server / shared wire contract cannot drift from the runtime
// enums. Adding a new status/mode to core is automatically reflected in
// @ghagga/types — no manual sync needed. (ReviewMode previously drifted:
// core persisted 'diagnostic' reviews while this union lacked it.)
import type { BlastRadiusDiagram, ReviewFinding, ReviewMode, ReviewStatus } from 'ghagga-core';

export type { BlastRadiusDiagram, ReviewFinding, ReviewMode, ReviewStatus };

/**
 * Supported LLM provider modes.
 * - gateway: delegates to mcp-llm-bridge (recommended for server/action)
 * - cli-bridge: calls local CLIs directly (Claude, OpenCode, Gemini, Copilot) — CLI only
 * - ollama: calls local Ollama instance directly (no subprocess, OpenAI-compatible)
 * - openai-compatible: any OpenAI-compatible chat API (base URL + API key + model)
 *
 * Migration: 'anthropic', 'openai', 'google', etc. → set provider: 'gateway' and
 * configure credentials in mcp-llm-bridge vault. `groq` remains a deprecated
 * CLI/Action alias of `openai-compatible` and is not a SaaS chain id.
 */
export type LLMProvider = 'gateway' | 'cli-bridge' | 'ollama' | 'openai-compatible';

/** Providers available in the SaaS dashboard */
export type SaaSProvider = 'gateway' | 'cli-bridge' | 'ollama' | 'openai-compatible';

// ─── User ───────────────────────────────────────────────────────

export interface User {
  githubLogin: string;
  githubUserId: number;
  avatarUrl: string;
}

// ─── Reviews ────────────────────────────────────────────────────

export interface Review {
  id: number;
  /**
   * Repository full name ("owner/name"). Populated SERVER-SIDE on every
   * review listing: the per-repo path composes it from the repo row the
   * route already validated, and the cross-installation path carries it
   * via the repositories join. Clients must NOT need fallbacks for this.
   */
  repo: string;
  prNumber: number;
  status: ReviewStatus;
  mode: ReviewMode;
  summary: string;
  findings: Finding[];
  createdAt: string;
  /**
   * First-class coverage signal, orthogonal to `status`: `true` = every
   * pipeline step ran, `false` = at least one step degraded — tracked
   * failures AND warn-only degradations alike (the latter stay internal:
   * the wire exposes only this boolean, never their step names, and they
   * don't downgrade the status). Optional because rows persisted before
   * the field existed (and SKIPPED reviews, where the pipeline never ran)
   * carry no value — the server omits the key entirely for those rows.
   */
  coverageComplete?: boolean;
  /**
   * Blast-radius diagram data (capped node/edge lists + legend flags +
   * the pre-rendered mermaid source), projected from the persisted
   * `metadata.blastRadius.diagram` jsonb (canonical shape:
   * `BlastRadiusDiagram` in ghagga-core). Optional with absent-key
   * semantics — present only when the stored metadata carries diagram
   * lists; NEVER `null` or `{}` (rows without diagram data, including
   * every pre-change row, simply omit the key, exactly like
   * `coverageComplete`). `meta.truncated` covers BOTH node-cap and
   * edge-cap truncation; `meta.clusterCounts` (omitted-per-cluster node
   * counts) is present only when nodes were truncated.
   */
  blastRadiusDiagram?: BlastRadiusDiagram;
}

/**
 * The wire-exposed finding shape: a DELIBERATE projection of core's
 * {@link ReviewFinding}. The `/api/reviews` HTTP endpoint OMITS the AI-internal
 * detail fields — raw LLM reasoning (`filterReason`) and the internal repo
 * paths inside `exploitabilityDetail` / `usageDetail` (`importSites`,
 * `reachableFrom`, `filesScanned`, …). Only labels and signals reach API
 * consumers (`exploitability`, `usageLabel`, `aiFiltered`, `aiPriority`), the
 * same way `coverageComplete` exposes a boolean without the degraded step
 * names. The projection is enforced server-side in `toReviewDto`; the local
 * CLI/ACP outputs still carry the full `ReviewFinding` (the user owns that data).
 */
export type Finding = Omit<ReviewFinding, 'filterReason' | 'exploitabilityDetail' | 'usageDetail'>;

export interface ReviewsResponse {
  reviews: Review[];
  total: number;
  page: number;
  pageSize: number;
}

// ─── Stats ──────────────────────────────────────────────────────

export interface Stats {
  totalReviews: number;
  passed: number;
  failed: number;
  needsHumanReview: number;
  skipped: number;
  passRate: number;
  reviewsByDay: DayStats[];
}

export interface DayStats {
  date: string;
  total: number;
  passed: number;
  failed: number;
}

// ─── Repositories ───────────────────────────────────────────────

export interface Repository {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  isActive: boolean;
}

// ─── Provider Chain ─────────────────────────────────────────────

/** View of a chain entry from the server (never includes raw keys) */
export interface ProviderChainView {
  provider: SaaSProvider;
  model: string;
  hasApiKey: boolean;
  maskedApiKey?: string;
  /** OpenCode model in `provider/model` format. Only present for cli-bridge entries. */
  cliModel?: string;
  /** Gateway base URL. Only present for gateway entries. */
  gatewayUrl?: string;
  /** OpenAI-compatible API root. Only present for openai-compatible entries. */
  baseUrl?: string;
}

/** Chain entry for updates (sent to PUT /api/settings) */
export interface ProviderChainUpdate {
  provider: SaaSProvider;
  model: string;
  apiKey?: string; // only sent when new/changed
  /** OpenCode model in `provider/model` format. Only meaningful when provider === 'cli-bridge'. */
  cliModel?: string;
  /** Gateway base URL. Only meaningful when provider === 'gateway'. */
  gatewayUrl?: string;
  /** OpenAI-compatible API root. Only meaningful when provider === 'openai-compatible'. */
  baseUrl?: string;
}

/** Provider validation response from POST /api/providers/validate */
export interface ValidationResponse {
  valid: boolean;
  models: string[];
  error?: string;
}

// ─── Installations ──────────────────────────────────────────────

export interface Installation {
  id: number;
  accountLogin: string;
  accountType: string;
}

// ─── Installation Settings (Global) ─────────────────────────────

export interface InstallationSettings {
  installationId: number;
  accountLogin: string;
  providerChain: ProviderChainView[];
  aiReviewEnabled: boolean;
  reviewMode: string;
  enableSemgrep: boolean;
  enableTrivy: boolean;
  enableCpd: boolean;
  enableMemory: boolean;
  enableBlastRadius?: boolean;
  /** Opt-in for `/ghagga explain` on pull-request comments. Omitted means disabled. */
  explanationsEnabled?: boolean;
  customRules: string;
  ignorePatterns: string[];
  enabledTools?: string[];
  disabledTools?: string[];
  registeredTools?: RegisteredTool[];
}

// ─── Settings ───────────────────────────────────────────────────

/** Registered tool info returned by GET /api/settings */
export interface RegisteredTool {
  name: string;
  displayName: string;
  category: string;
  tier: 'always-on' | 'auto-detect';
}

export interface RepositorySettings {
  repoId: number;
  repoFullName: string;
  useGlobalSettings: boolean;
  aiReviewEnabled: boolean;
  providerChain: ProviderChainView[];
  reviewMode: ReviewMode;
  enableSemgrep: boolean;
  enableTrivy: boolean;
  enableCpd: boolean;
  enableMemory: boolean;
  enableBlastRadius?: boolean;
  /** Opt-in for `/ghagga explain` on pull-request comments. Omitted means disabled. */
  explanationsEnabled?: boolean;
  customRules: string;
  ignorePatterns: string[];
  enabledTools: string[];
  disabledTools: string[];
  registeredTools: RegisteredTool[];
  globalSettings?: InstallationSettings;
}

// ─── Memory ─────────────────────────────────────────────────────

export interface MemorySession {
  id: number;
  project: string;
  prNumber: number;
  summary: string;
  createdAt: string;
  observationCount: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
}

export interface Observation {
  id: number;
  sessionId: number;
  type: 'decision' | 'pattern' | 'bugfix' | 'learning' | 'architecture' | 'config' | 'discovery';
  title: string;
  content: string;
  filePaths: string[];
  severity: string | null;
  topicKey: string | null;
  revisionCount: number;
  createdAt: string;
  updatedAt: string;
}

// ─── Workflow Installation ────────────────────────────────────────

/** Response from GET /api/runner/install-workflow/status/:owner/:repo */
export interface WorkflowStatus {
  installed: boolean;
  workflowInstalledAt: string | null;
  workflowSha: string | null;
}

/** Response from POST /api/runner/install-workflow/:owner/:repo */
export interface WorkflowInstallResult {
  installed: boolean;
  sha: string;
  created: boolean;
}
