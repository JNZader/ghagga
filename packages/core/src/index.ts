/**
 * @ghagga/core — Public API
 *
 * The core review engine for GHAGGA v2.
 * This module re-exports the pipeline entry point and all public types.
 */

// ─── Pipeline ───────────────────────────────────────────────────

export { reviewPipeline } from './pipeline.js';

// ─── Types ──────────────────────────────────────────────────────

export type {
  ConsensusStance,
  ConsensusVote,
  FindingLedgerStatus,
  FindingSeverity,
  FindingSource,
  // Diagnostic types
  Hypothesis,
  HypothesisConfidence,
  LensExploitability,
  ListObservationsOptions,
  LLMProvider,
  MemoryObservation,
  MemoryObservationDetail,
  MemoryObservationRow,
  MemoryStats,
  MemoryStorage,
  // Memory types
  ObservationType,
  // Progress callback types
  ProgressCallback,
  ProgressEvent,
  ProviderChainEntry,
  Reachability,
  ReviewContext,
  ReviewFinding,
  // Input types
  ReviewInput,
  ReviewLevel,
  ReviewMetadata,
  ReviewMode,
  // Output types
  ReviewResult,
  ReviewSettings,
  ReviewStatus,
  SaaSProvider,
  // Static analysis types
  StaticAnalysisResult,
  ToolResult,
  ToolStatus,
  VulnerabilityType,
  // Agent types
  WorkflowSpecialist,
} from './types.js';

// ─── Audit Agent ────────────────────────────────────────────────

export { runAuditReport } from './agents/audit.js';
export type { AuditInput, AuditResult, AuditStatus } from './types.js';

// ─── Diagnostic Agent ───────────────────────────────────────────

export type { DiagnosticReviewInput } from './agents/diagnostic.js';
export { parseHypotheses, runDiagnosticReview } from './agents/diagnostic.js';

// ─── Fan-Out Lenses Agent ──────────────────────────────────────

export type {
  FanOutReviewInput,
  LensValidationResult,
  ReviewLens,
} from './agents/fan-out-lenses.js';
export {
  DEFAULT_LENSES,
  getAllLenses,
  getLens,
  LENS_ACCESSIBILITY,
  LENS_ERROR_HANDLING,
  LENS_PERFORMANCE,
  LENS_SECURITY,
  LENS_TYPING,
  loadLensesFromDir,
  mergeFindings,
  registerLens,
  resetLensRegistry,
  runFanOutReview,
  stampFindingLedger,
  validateLens,
} from './agents/fan-out-lenses.js';

// ─── Constants ──────────────────────────────────────────────────

export type {
  Contradiction,
  DecayConfig,
  MemoryBranch,
  MemorySnapshot,
  MergeResult,
  VersioningConfig,
} from './types.js';
export {
  DEFAULT_DECAY_CONFIG,
  DEFAULT_MODELS,
  DEFAULT_SETTINGS,
  DEFAULT_VERSIONING_CONFIG,
  FINDING_LEDGER_STATUS,
  LENS_EXPLOITABILITY_VALUES,
  REACHABILITY_VALUES,
  VULNERABILITY_TYPES,
} from './types.js';

// ─── Utilities (for advanced usage) ─────────────────────────────

export type { UntestedHunk, UntestedHunkReport } from './diff/untested-hunks.js';
export {
  detectUntestedHunks,
  formatUntestedHunksPrompt,
} from './diff/untested-hunks.js';
export type {
  ContextLevel,
  ProgressiveContextInput,
  ProgressiveContextOutput,
} from './utils/context-levels.js';
export {
  buildProgressiveContext,
  chooseContextLevel,
  collectAllFindings,
  collectToolNames,
  estimateTokens,
  formatMemoryContextL0,
  formatMemoryContextL1,
  formatStaticContextL0,
  formatStaticContextL1,
} from './utils/context-levels.js';
export type { DiffFile, FilterDiffResult } from './utils/diff.js';
export { filterDiffFiles, filterIgnoredFiles, parseDiffFiles, truncateDiff } from './utils/diff.js';
export type { PathProtectionResult } from './utils/path-protection.js';
export {
  applyPathProtection,
  REDACT_PATTERNS,
  REDACTED_CONTENT,
  ZERO_ACCESS_PATTERNS,
} from './utils/path-protection.js';
export { detectStacks, refineStacksFromText } from './utils/stack-detect.js';
export {
  calculateRateSchedule,
  calculateTokenBudget,
  getContextWindow,
} from './utils/token-budget.js';

// ─── Providers (for direct model access) ────────────────────────

// Provider-chain → GenerateTextFn resolution. Exported so out-of-pipeline
// callers (e.g. the server issue-analysis worker) can resolve a backend from a
// ReviewInput-shaped object and inject the resulting GenerateTextFn into agents
// the SAME way the review pipeline's execute step does (pipeline/execute.ts).
export { resolveGenerateTextFns, resolvePrimaryProvider } from './pipeline/providers.js';
export type { CLIBridgeOptions, CLIToolName } from './providers/cli-bridge.js';
export {
  CLIConfigurationError,
  generateViaCLI,
  getAvailableCLIs,
  OPENCODE_ENV_BY_PREFIX,
  sanitizeErrorMessage,
} from './providers/cli-bridge.js';
export {
  createExplanationOllamaGenerateFn,
  type ExplanationGenerateResult,
  type ExplanationGenerateTextFn,
  generateExplanation,
  resolveExplanationGenerateFn,
} from './providers/explanation-generate-fn.js';
export type { GatewayOptions, GatewayResponse } from './providers/gateway.js';
export { generateViaGateway } from './providers/gateway.js';
export type {
  ChainValidationResult,
  GatewayModelEntry,
  GatewayProviderStatus,
} from './providers/gateway-discovery.js';
export {
  fetchGatewayModels,
  fetchGatewayProviders,
  validateProviderChain,
} from './providers/gateway-discovery.js';
export type {
  GenerateResult,
  GenerateTextFn,
  OpenAICompatibleGenerateOptions,
} from './providers/generate-fn.js';
export {
  createCLIBridgeGenerateFn,
  createGatewayGenerateFn,
  createGroqGenerateFn,
  createOllamaGenerateFn,
  createOpenAICompatibleGenerateFn,
  GROQ_DEPRECATION_WARNING,
  warnGroqProviderDeprecated,
} from './providers/generate-fn.js';

// ─── Issue-Triage Agent (issue-triage feature) ──────────────────

export { discoverCodePaths, discoverSearchTerms } from './agents/issue-code-discovery.js';
export type {
  IssueClassification,
  IssueComment,
  IssueTriageInput,
  IssueTriageResult,
  IssueTriageSource,
} from './agents/issue-triage.js';
export {
  DEFAULT_CLASSIFICATION,
  DEFAULT_CONFIDENCE,
  ISSUE_CLASSIFICATIONS,
  runIssueTriage,
} from './agents/issue-triage.js';
export { ISSUE_TRIAGE_SYSTEM } from './agents/prompts.js';

// ─── Negative Examples ──────────────────────────────────────────

export type {
  NegativePattern,
  NegativePatternInput,
  NegativePatternSource,
} from './memory/negative-patterns.js';
export {
  buildNegativePatternPrompt,
  deleteNegativePatternsByFindingHash,
  extractNegativePatterns,
  extractNegativePatternsFromDismissal,
  formatNegativePatternContext,
  GENERIC_NEGATIVE_PATTERN_STACK,
  isDismissedSecurityFinding,
  isSecurityFinding,
  MAX_NEGATIVE_PATTERN_ENTRIES,
  MAX_NEGATIVE_PATTERN_TOKENS,
  NEGATIVE_PATTERN_OBSERVATION_TYPE,
  parseNegativePattern,
  persistNegativePattern,
  persistNegativePatternsFromReview,
  searchNegativePatternsForStacks,
} from './memory/negative-patterns.js';
export {
  fingerprintContext,
  fingerprintFinding,
  formatNegativeExamplesPrompt,
} from './negative.js';

// ─── Memory (for custom memory integrations) ────────────────────

export { formatMemoryContext } from './memory/context.js';
export { detectContradictions } from './memory/contradiction.js';
export {
  computeStrength,
  decayPhase,
  normalizeBm25Relevance,
  normalizeRankRelevance,
} from './memory/decay.js';
export { EngramMemoryStorage } from './memory/engram.js';
export {
  createProjectPageIndex,
  type PageContextRequest,
  type PageContextResponse,
  PageDirection,
  type ProjectPageChunk,
  ProjectPageIndexService,
} from './memory/pageindex/index.js';
export { stripPrivateData } from './memory/privacy.js';
export type { IssueDedupMatch, IssueDedupResult } from './memory/search.js';
export {
  buildIssueSearchQuery,
  DEDUP_SCORE_THRESHOLD,
  findIssueDuplicates,
  ISSUE_TRIAGE_OBSERVATION_TYPE,
} from './memory/search.js';
export { SqliteMemoryStorage, type SqliteMemoryStorageOptions } from './memory/sqlite.js';
export {
  BranchExistsError,
  BranchNotFoundError,
  MemoryVersioning,
  ProtectedBranchError,
  SnapshotExistsError,
  SnapshotNotFoundError,
} from './memory/versioning.js';

// ─── Formatting ─────────────────────────────────────────────────

export type { FileStats, FormatReviewCommentOptions } from './format.js';
export {
  buildStatsBar,
  categorizeFiles,
  FILE_CATEGORIES,
  formatBlastRadiusSection,
  formatFileCategorySummary,
  formatReviewComment,
  formatSecurityCoverageSection,
  formatUntestedHunksSection,
  REVIEW_COMMENT_MARKER,
  SEVERITY_EMOJI,
  STATUS_EMOJI,
  sanitizeInlineCodeName,
} from './format.js';
export { DIGEST_ISSUE_MARKER, formatDigestIssue } from './format-digest.js';
export {
  buildInlineCommentBody,
  findingLocationKey,
  findingsFixedSince,
  INLINE_SEVERITIES,
  inlineCommentMarker,
  MAX_INLINE_COMMENTS,
  selectInlineFindings,
} from './review-comment-ux.js';
export { isValidGithubLogin, sanitizeMarkdownText, sanitizeTableCell } from './sanitize.js';

// ─── Extensible Tool System ─────────────────────────────────────

export type {
  ActivatedTool,
  ExecOptions,
  ExecutionContext,
  RawToolOutput,
  TimeBudget,
  ToolActivationInput,
  ToolCategory,
  ToolDefinition,
  ToolName,
  ToolScanScope,
  ToolTier,
} from './tools/index.js';

export {
  allocateTimeBudget,
  createNodeExecutionContext,
  formatStaticAnalysisContext,
  getEffectiveBudget,
  initializeDefaultTools,
  isToolRegistryEnabled,
  resetInitialization,
  resolveActivatedTools,
  runTools,
  ToolRegistry,
  toolRegistry,
} from './tools/index.js';

// ─── SARIF Output ───────────────────────────────────────────────

export type {
  AISVSCategory,
  AISVSCheck,
  AISVSFinding,
  AISVSReport,
  AISVSSeverity,
} from './aisvs.js';
export {
  AISVS_CHECKS,
  buildAISVSReport,
  formatAISVSReport,
  scanContentForAISVS,
} from './aisvs.js';
export type {
  SarifDocument,
  SarifLevel,
  SarifLocation,
  SarifResult,
  SarifRule,
} from './sarif/index.js';
export { buildSarif } from './sarif/index.js';
export type { AisvsScanInput } from './security/aisvs-scan.js';
export {
  AISVS_SOURCE,
  isLlmSecurityApplicable,
  mapAisvsFinding,
  runAisvsStaticScanIfApplicable,
  scanDiffForAisvs,
} from './security/aisvs-scan.js';
export type { SecurityCheckDecision, SecurityCheckThreshold } from './security/check-decision.js';
export {
  DEFAULT_SECURITY_CHECK_THRESHOLD,
  decideSecurityCheck,
  normalizeSecurityCheckThreshold,
  SECURITY_CHECK_THRESHOLDS,
  securityFindingsAtThreshold,
  shouldUpdateSecurityCheck,
} from './security/check-decision.js';
export {
  attachVulnerabilityType,
  mapBanditTestId,
  mapFindingToVulnerabilityType,
  mapGosecRuleId,
  mapSemgrepCheckId,
  mapZizmorRuleId,
} from './security/map-static-vulnerability.js';
export type {
  CollectSecurityCoverageInput,
  SecurityClassCoverage,
  SecurityCoverageReport,
  SecurityCoverageStatus,
  SecurityCoverageVia,
  SecurityOmitReason,
} from './security/security-coverage.js';
export {
  collectSecurityCoverage,
  shouldRenderSecurityCoverage,
} from './security/security-coverage.js';
export type { VulnerabilityLensSelectionInput } from './security/select-vulnerability-lenses.js';
export {
  expandSecurityLensNames,
  selectVulnerabilityTypes,
} from './security/select-vulnerability-lenses.js';
export type {
  SecuritySuggestionCheck,
  SecuritySuggestionCheckInput,
  SecuritySuggestionVerdict,
} from './security/suggestion-re-review.js';
export {
  applySecuritySuggestionReReview,
  checkSecuritySuggestion,
  degradeSuggestionsForSecurityRegressions,
  HUMAN_REVIEW_SUGGESTION,
  HUMAN_REVIEW_SUGGESTION_PREFIX,
  isHumanReviewSuggestion,
  isSecuritySuggestionFinding,
  reReviewSecuritySuggestionsWithLlm,
} from './security/suggestion-re-review.js';
export type {
  DiffScanLine,
  VariantSearchInput,
  VariantSignature,
  VariantSignatureKind,
} from './security/variant-search.js';
export {
  appendSecurityVariants,
  collectDiffScanLines,
  DEFAULT_MAX_SECURITY_VARIANTS,
  extractVariantSignatures,
  VARIANT_SEARCH_SOURCE,
} from './security/variant-search.js';
export type { VulnerabilityCoverageSummary } from './security/vulnerability-coverage.js';
export {
  groupFindingsByVulnerabilityType,
  summarizeVulnerabilityCoverage,
} from './security/vulnerability-coverage.js';
export type { SecurityReviewLens } from './security/vulnerability-lenses.js';
export {
  getSecurityVulnerabilityLens,
  SECURITY_VULNERABILITY_LENSES,
} from './security/vulnerability-lenses.js';
export type { VulnerabilityTypeInfo } from './security/vulnerability-types.js';
export {
  GENERIC_SECURITY_LENS_NAME,
  getVulnerabilityTypeInfo,
  isSecurityLensName,
  isVulnerabilityType,
  lensNameForVulnerabilityType,
  listVulnerabilityTypes,
  SECURITY_LENS_PREFIX,
  vulnerabilityTypeFromLensName,
} from './security/vulnerability-types.js';
export type { GraphRefInput, HeadTrustInput } from './trust/source.js';
export { chooseGraphRef, mayUseRepoSource } from './trust/source.js';

// ─── Checklist ─────────────────────────────────────────────────

export type {
  ChecklistCheck,
  ChecklistConfig,
  ChecklistDimension,
  ChecklistScoreResult,
  DimensionScore,
  ScorableFinding,
  ScoredFinding,
} from './checklist/index.js';
export {
  buildChecklistContext,
  countActiveChecks,
  DEFAULT_CHECKLIST,
  DEFAULT_DIMENSIONS,
  resolveChecklistConfig,
  SEVERITY_MULTIPLIER,
  scoreFindings,
} from './checklist/index.js';

// ─── AI Enhance ─────────────────────────────────────────────────

export type {
  EnhancedReviewFinding,
  EnhanceInput,
  EnhanceMetadata,
  EnhanceResult,
  FilteredFinding,
  FindingGroup,
} from './enhance/index.js';
export { enhanceFindings, mergeEnhanceResult } from './enhance/index.js';

// ─── Recursive Review ──────────────────────────────────────────

export type {
  RecursiveReviewConfig,
  RecursiveReviewInput,
  RecursiveReviewReport,
  RegressionFinding,
  ReReviewInput,
  ReReviewResult,
  SuggestionPatch,
  VirtualPatchResult,
} from './recursive/index.js';
export {
  applyVirtualPatches,
  buildPatchContext,
  DEFAULT_RECURSIVE_CONFIG,
  extractPatches,
  recursiveReview,
  runReReview,
} from './recursive/index.js';

// ─── Dependency Graph & Blast-Radius ────────────────────────────

export type {
  BlastRadiusDiagram,
  BlastRadiusDiagramEdge,
  BlastRadiusDiagramMeta,
  BlastRadiusDiagramNode,
  BlastRadiusDiagramNodeRole,
  BlastRadiusMetadata,
  BlastRadiusOptions,
  BlastRadiusResult,
  BuildGraphFromScipOptions,
  CollectFileNeighborhoodsOptions,
  DependencyGraph,
  ExportInfo,
  Extractor,
  FileNeighborhood,
  FilesystemGraphLoaderOptions,
  FormatGraphNeighborhoodOptions,
  GraphLoader,
  GraphMetadata,
  GraphNeighborhoodFormatResult,
  GraphNode,
  ImportInfo,
  Index,
  MergeScipIndexesInput,
  MergeScipIndexesResult,
  MermaidEdgeInput,
  MermaidMetaInput,
  MermaidNodeInput,
  RegexSupportedLanguage,
  ScipOnlyLanguage,
  SupportedLanguage,
} from './graph/index.js';

export {
  assertDiagramJsonBudget,
  BLAST_RADIUS_DIAGRAM_MAX_JSON_CHARS,
  buildGraph,
  buildGraphFromScip,
  buildGraphIncremental,
  buildReverseIndex,
  clusterOfPath,
  collectFileNeighborhoods,
  computeBlastRadius,
  DEFAULT_GRAPH_CONTEXT_MAX_TOKENS,
  DEFAULT_TRAVERSAL_DEPTH,
  detectLanguage,
  EXCLUDED_DIRS,
  FilesystemGraphLoader,
  formatGraphNeighborhood,
  formatGraphNeighborhoodContext,
  GitHubApiGraphLoader,
  GRAPH_STALE_DAYS,
  GRAPH_VERSION,
  getExtractor,
  isGraphStale,
  isTestFile,
  LANGUAGE_EXTENSIONS,
  MAX_BLAST_RADIUS_FILES,
  MAX_DIAGRAM_EDGES,
  MAX_DIAGRAM_LABEL_CHARS,
  MAX_DIAGRAM_NODES,
  MAX_EXPORTED_SYMBOLS_PER_FILE,
  MAX_GRAPH_SIZE_BYTES,
  MAX_NEIGHBORHOOD_FILES,
  MAX_NEIGHBORS_PER_FILE,
  mergeScipIndexes,
  NullGraphLoader,
  PreloadedGraphLoader,
  parseScipIndex,
  REGEX_SUPPORTED_LANGUAGES,
  renderMermaidDiagram,
  resolveImportPath,
  SCIP_ONLY_LANGUAGES,
  sanitizeMermaidLabel,
  TEST_FILE_PATTERNS,
  validateGraph,
  validateMetadata,
} from './graph/index.js';

// ─── Health ─────────────────────────────────────────────────────

export type {
  DigestInputs,
  DigestReviewGroup,
  FileRisk,
  HealthHistoryEntry,
  HealthRecommendation,
  HealthScore,
  HealthTrend,
  ReviewRow,
} from './health/index.js';
export {
  aggregateHealth,
  computeHealthScore,
  computeTrend,
  formatTopIssues,
  generateRecommendations,
  getScoreColor,
  loadHistory,
  MAX_RANKED_FILES,
  RANKING_WINDOW_DAYS,
  RECENCY_FULL_DAYS,
  rankFileRisk,
  SEVERITY_WEIGHTS,
  saveHistory,
} from './health/index.js';

// ─── Exploitability (CVE Reachability Analysis) ────────────────

export type { ExploitabilityDetail, ExploitabilityLabel } from './exploitability/index.js';

export {
  analyzeExploitability,
  checkReachability,
  extractVulnPackages,
  findEntryPoints,
  tracePackageImports,
} from './exploitability/index.js';

// ─── Code Intelligence (MCP) ──────────────────────────────────

export type {
  CodeIntelMetadata,
  CodeIntelProvider,
  CodeIntelResult,
  SymbolReference,
} from './code-intel/index.js';

export { buildCodeIntelContext, McpCodeIntelClient } from './code-intel/index.js';

// ─── Embeddings (Intelligence v2) ─────────────────────────────

export type { EmbeddingConfig, EmbeddingProvider, EmbeddingProviderFactory } from './embed.js';
export {
  cosineSimilarity,
  createEmbeddingProvider,
  deserializeEmbedding,
  EmbeddingProviderError,
  FakeEmbeddingProvider,
  OpenAICompatibleEmbeddingProvider,
  resolveEmbeddingConfig,
  serializeEmbedding,
} from './embed.js';
export type { AuthorTrustScore, AuthorTrustTier, NegativeExample } from './types.js';

// ─── Embedding Backfill (design D6) ────────────────────────────

export type { BackfillOptions, BackfillResult } from './memory/backfill.js';
export { backfillEmbeddings } from './memory/backfill.js';

// ─── Author Trust Scoring (Intelligence v2) ───────────────────

export type { TrustScoringOptions } from './trust/index.js';
export { computeAuthorTrustScore, getReviewModeForTier } from './trust/index.js';

// ─── Semantic Ranking (Intelligence v2 — Feature #12) ──────────

export { rankFindings } from './ranking/index.js';

// ─── Doc Validation ────────────────────────────────────────────

export type { DocReference, DocValidationResult } from './doc-validation/index.js';
export { extractChangedSymbols, isDocFile, scanDocsForSymbols } from './doc-validation/index.js';

// ─── Tracing (OTel-compatible abstraction) ──────────────────────

export type { Span, Tracer } from './tracing/index.js';
export { configureTracer, getTracer, withSpan } from './tracing/index.js';

// ─── Context Compression ────────────────────────────────────────

export type { CompressionResult, ToolFinding as CompressToolFinding } from './compress/index.js';
export { compressStaticAnalysisBlock, compressToolFindings } from './compress/index.js';

// ─── Semantic Diff (wired into the review pipeline) ──────────────
// Consumed in the enrich phase → `ReviewResult.semanticDiff` → "What changed"
// PR comment section (SDD wire-semantic-diff, 2026-06-13). See
// semantic-diff/index.ts header.

export type {
  EntityChange as SemanticEntityChange,
  EntityChangeKind as SemanticEntityChangeKind,
  SemanticDiff,
} from './semantic-diff/index.js';
export { extractSemanticDiff } from './semantic-diff/index.js';

// ─── Scope (Tree-sitter Symbol Scoping) ────────────────────────

export type {
  AffectedSymbol,
  DiffHunk,
  EntityChange,
  EntityChangeKind,
  EntityDiffOptions,
  RenameMatch,
  ScopedFile,
  ScopeLanguage,
  SymbolInfo,
  SymbolKind,
} from './scope/index.js';

export {
  buildScopedContext,
  classifyEntityChanges,
  detectRenames,
  ENTITY_CHANGE_KIND,
  extractEntityDiffLines,
  extractSymbolsFromTree,
  filterLogicChanges,
  initParser,
  loadLanguage,
  mapDiffToSymbols,
  parseHunks,
  parseSource,
  resetParser,
  resolveGrammarPath,
} from './scope/index.js';

// ─── Flood Detection (Feature #16) ─────────────────────────────

export type { FloodResult, FloodSignal } from './flood/index.js';
export { detectFlood } from './flood/index.js';

// ─── Regression Testing Framework (Feature #10) ────────────────

export type { ReviewTrace, TraceAssertion } from './testing/index.js';
export { assertTrace, loadTrace, recordTrace } from './testing/index.js';

// ─── Memory Taxonomy (Feature #5) ──────────────────────────────

export type { MemoryCategory, TaxonomyTag } from './memory/taxonomy.js';
export { classifyObservation, formatTaxonomyPrompt } from './memory/taxonomy.js';

// ─── Self-Improving Review Loop (Feature #6) ───────────────────

export type {
  FindingFeedback,
  FindingOutcome,
  ImprovementRule,
} from './self-improve/index.js';
export {
  deriveRules,
  formatRulesForPrompt,
  loadFeedback,
  recordFeedback,
} from './self-improve/index.js';

// ─── Call-Chain Blast-Radius (Feature #1) ──────────────────────

export type {
  CallChainBlastRadius,
  CallChainEdge,
  CallChainGraph,
  CallChainNode,
} from './graph/call-chain.js';
export { buildCallChainFromDiff } from './graph/call-chain.js';

// ─── Reverse Dependency Graph (Feature #11) ────────────────────

export type { ReverseDependencyMap, ReverseDepsResult } from './graph/reverse-deps.js';
export { buildReverseDependencyMap, findDependents } from './graph/reverse-deps.js';

// ─── ACP (Agent Communication Protocol) ──────────────────────

export type {
  ACPAdapterOptions,
  ACPAgentCapabilities,
  ACPArtifact,
  ACPArtifactType,
  ACPNotification,
  ACPRequest,
  ACPResponse,
  ACPTask,
  ACPTaskError,
  ACPTaskInput,
  ACPTaskOutput,
  ACPTaskState,
} from './acp/index.js';
export { ACPAdapter, ACPTaskStore, resetTaskCounter } from './acp/index.js';

// ─── Dual-Critique Loop ──────────────────────────────────────

export type {
  CritiqueResult,
  CritiqueVerdict,
  DualCritiqueConfig,
  DualCritiqueInput,
  DualCritiqueResult,
  FindingCritique,
} from './critique/index.js';
export {
  applyCritique,
  DEFAULT_DUAL_CRITIQUE_CONFIG,
  parseCritiqueResponse,
  runDualCritique,
} from './critique/index.js';

// ─── Cross-Model Review ──────────────────────────────────────

export type {
  AgreementLevel,
  CrossModelConfig,
  CrossModelFinding,
  CrossModelInput,
  CrossModelResult,
} from './critique/index.js';
export {
  computeSimilarity,
  DEFAULT_CROSS_MODEL_CONFIG,
  matchFindings,
  runCrossModelReview,
} from './critique/index.js';

// ─── Semantic Search (Historical Reviews) ──────────────────────

export type {
  BM25Params,
  IndexSnapshot,
  SearchDocument,
  SearchDocumentSource,
  SearchOptions,
  SearchResult,
  TermPosting,
  TermStats,
} from './search/index.js';

export { SearchEngine, SearchIndexer, STOP_WORDS, tokenize } from './search/index.js';

// ─── Read-only Explanation Contracts ───────────────────────────

export type {
  AnsweredExplanationOutcome,
  ExplanationIdentity,
  ExplanationMetadata,
  ExplanationOutcome,
  ExplanationOutcomeKind,
  ExplanationRequest,
  ExplanationSnapshot,
  ExplanationSnapshotFile,
  NonAnswerExplanationOutcome,
} from './explanation.js';
export { EXPLANATION_OUTCOME } from './explanation.js';
