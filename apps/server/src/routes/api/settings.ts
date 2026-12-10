/**
 * Repo settings API routes: GET /api/settings, PUT /api/settings
 *
 * Also includes:
 *   POST /api/providers/validate (provider key validation)
 *   POST /api/settings/copy-to-global (copy repo config to installation-level)
 */

import type { SaaSProvider } from 'ghagga-core';
import { OPENCODE_ENV_BY_PREFIX, toolRegistry } from 'ghagga-core';
import type { Database, DbProviderChainEntry, RepoSettings } from 'ghagga-db';
import {
  DEFAULT_REPO_SETTINGS,
  decrypt,
  encrypt,
  getInstallationSettings,
  getInstallationSettingsBatch,
  getRepoByFullName,
  getRepositoryById,
  updateRepoSettings,
  upsertInstallationSettings,
} from 'ghagga-db';
import { Hono } from 'hono';
import { z } from 'zod';
import { validateProviderKey } from '../../lib/provider-models.js';
import { validateOutboundUrl } from '../../lib/safe-url.js';
import type { AuthUser } from '../../middleware/auth.js';
import { buildProviderChainView, generateErrorId, logger, maskApiKey } from './utils.js';

// ─── Zod Schemas ────────────────────────────────────────────────

const RepoSettingsSchema = z
  .object({
    enableSemgrep: z.boolean().optional(),
    enableTrivy: z.boolean().optional(),
    enableCpd: z.boolean().optional(),
    enableMemory: z.boolean().optional(),
    aiReviewEnabled: z.boolean().optional(),
    reviewLevel: z.enum(['soft', 'normal', 'strict']).optional(),
    customRules: z.union([z.string(), z.array(z.string())]).optional(),
    ignorePatterns: z.array(z.string()).optional(),
    enabledTools: z.array(z.string()).optional(),
    disabledTools: z.array(z.string()).optional(),
    enableBlastRadius: z.boolean().optional(),
    securityCheckThreshold: z.enum(['critical', 'high', 'medium', 'low']).optional(),
    explanationsEnabled: z.boolean().optional(),
    digestsEnabled: z.boolean().optional(),
  })
  .strict();

/** Map of deprecated boolean field names to their tool names */
const DEPRECATED_TOOL_BOOLEANS: Record<string, string> = {
  enableSemgrep: 'semgrep',
  enableTrivy: 'trivy',
  enableCpd: 'cpd',
};

/** Get all valid tool names from the registry */
function getValidToolNames(): Set<string> {
  return new Set(toolRegistry.getAll().map((t) => t.name));
}

/** Get the registered tools list for API responses */
function getRegisteredToolsList() {
  return toolRegistry.getAll().map((t) => ({
    name: t.name,
    displayName: t.displayName,
    category: t.category,
    tier: t.tier,
  }));
}

export function createSettingsRouter(db: Database) {
  const router = new Hono();

  // ── GET /api/settings ────────────────────────────────────────
  router.get('/api/settings', async (c) => {
    const user = c.get('user') as AuthUser;
    const repoFullName = c.req.query('repo');

    if (!repoFullName) {
      return c.json(
        { error: 'VALIDATION_ERROR', message: 'Missing required query parameter: repo' },
        400,
      );
    }

    try {
      const repo = await getRepoByFullName(db, repoFullName);

      if (!repo) {
        return c.json({ error: 'NOT_FOUND', message: 'Repository not found' }, 404);
      }

      if (!user.installationIds.includes(repo.installationId)) {
        return c.json({ error: 'FORBIDDEN', message: 'Forbidden' }, 403);
      }

      const settings = repo.settings as RepoSettings;
      const chain = (repo.providerChain ?? []) as DbProviderChainEntry[];

      // Build view: mask keys, never expose encrypted values
      const providerChainView = buildProviderChainView(chain);

      // Fetch global settings for reference
      const globalRow = await getInstallationSettings(db, repo.installationId);
      let globalSettings: Record<string, unknown> | undefined;
      if (globalRow) {
        const gChain = (globalRow.providerChain ?? []) as DbProviderChainEntry[];
        const gSettings = (globalRow.settings ?? DEFAULT_REPO_SETTINGS) as RepoSettings;
        globalSettings = {
          providerChain: buildProviderChainView(gChain),
          aiReviewEnabled: globalRow.aiReviewEnabled,
          reviewMode: globalRow.reviewMode,
          enableSemgrep: gSettings.enableSemgrep,
          enableTrivy: gSettings.enableTrivy,
          enableCpd: gSettings.enableCpd,
          enableMemory: gSettings.enableMemory,
          customRules: (gSettings.customRules ?? []).join('\n'),
          ignorePatterns: gSettings.ignorePatterns ?? [],
          enabledTools: gSettings.enabledTools ?? [],
          disabledTools: gSettings.disabledTools ?? [],
          enableBlastRadius: gSettings.enableBlastRadius ?? false,
          securityCheckThreshold: gSettings.securityCheckThreshold ?? 'critical',
          explanationsEnabled: gSettings.explanationsEnabled ?? false,
          digestsEnabled: gSettings.digestsEnabled ?? false,
        };
      }

      return c.json({
        data: {
          repoId: repo.id,
          repoFullName: repo.fullName,
          useGlobalSettings: repo.useGlobalSettings,
          aiReviewEnabled: repo.aiReviewEnabled,
          providerChain: providerChainView,
          reviewMode: repo.reviewMode,
          enableSemgrep: settings.enableSemgrep,
          enableTrivy: settings.enableTrivy,
          enableCpd: settings.enableCpd,
          enableMemory: settings.enableMemory,
          customRules: (settings.customRules ?? []).join('\n'),
          ignorePatterns: settings.ignorePatterns ?? [],
          enabledTools: settings.enabledTools ?? [],
          disabledTools: settings.disabledTools ?? [],
          enableBlastRadius: settings.enableBlastRadius ?? false,
          securityCheckThreshold: settings.securityCheckThreshold ?? 'critical',
          explanationsEnabled: settings.explanationsEnabled ?? false,
          digestsEnabled: settings.digestsEnabled ?? false,
          registeredTools: getRegisteredToolsList(),
          globalSettings,
        },
      });
    } catch (err) {
      const errorId = generateErrorId();
      logger.error(
        { err, errorId, repo: repoFullName, user: user.githubLogin },
        'Failed to fetch settings',
      );
      return c.json({ error: 'FETCH_FAILED', message: 'Failed to fetch settings', errorId }, 500);
    }
  });

  // ── PUT /api/settings ───────────────────────────────────────
  router.put('/api/settings', async (c) => {
    const user = c.get('user') as AuthUser;

    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Invalid JSON body' }, 400);
    }

    const repoFullName = body.repoFullName as string | undefined;
    if (!repoFullName) {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Missing repoFullName' }, 400);
    }

    // Validate settings fields with Zod (if any settings-related fields are present)
    const settingsFields: Record<string, unknown> = {};
    const SETTINGS_KEYS = [
      'enableSemgrep',
      'enableTrivy',
      'enableCpd',
      'enableMemory',
      'aiReviewEnabled',
      'reviewLevel',
      'customRules',
      'ignorePatterns',
      'enabledTools',
      'disabledTools',
      'enableBlastRadius',
      'securityCheckThreshold',
      'explanationsEnabled',
      'digestsEnabled',
    ];
    for (const key of SETTINGS_KEYS) {
      if (key in body) {
        settingsFields[key] = body[key];
      }
    }

    if (Object.keys(settingsFields).length > 0) {
      const parsed = RepoSettingsSchema.safeParse(settingsFields);
      if (!parsed.success) {
        return c.json(
          {
            error: 'VALIDATION_ERROR',
            message: 'Invalid settings',
            details: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
          400,
        );
      }

      // Validate tool names against the registry
      const validToolNames = getValidToolNames();
      const toolArrayFields = ['enabledTools', 'disabledTools'] as const;
      for (const field of toolArrayFields) {
        const tools = parsed.data[field];
        if (tools && tools.length > 0) {
          const invalidTools = tools.filter((t: string) => !validToolNames.has(t));
          if (invalidTools.length > 0) {
            return c.json(
              {
                error: 'VALIDATION_ERROR',
                message: `Unknown tool name(s): ${invalidTools.join(', ')}`,
                details: invalidTools.map((name: string) => ({
                  path: field,
                  message: `Unknown tool: "${name}"`,
                })),
              },
              400,
            );
          }
        }
      }
    }

    try {
      const repo = await getRepoByFullName(db, repoFullName);
      if (!repo) {
        return c.json({ error: 'NOT_FOUND', message: 'Repository not found' }, 404);
      }

      if (!user.installationIds.includes(repo.installationId)) {
        return c.json({ error: 'FORBIDDEN', message: 'Forbidden' }, 403);
      }

      // Validate no Ollama in the chain
      const incomingChain = (body.providerChain ?? []) as Array<{
        provider: string;
        model: string;
        apiKey?: string;
        cliModel?: string;
        gatewayUrl?: string;
        baseUrl?: string;
      }>;

      const VALID_SAAS_PROVIDERS = ['cli-bridge', 'gateway', 'openai-compatible'];
      for (const entry of incomingChain) {
        if (!VALID_SAAS_PROVIDERS.includes(entry.provider)) {
          return c.json(
            {
              error: 'VALIDATION_ERROR',
              message: `Provider '${entry.provider}' is not available in the SaaS dashboard`,
            },
            400,
          );
        }
      }

      // Strip fields that do not apply to the selected provider.
      for (const entry of incomingChain) {
        if (entry.provider === 'gateway') {
          entry.cliModel = undefined;
        } else {
          entry.gatewayUrl = undefined;
        }
        if (entry.provider !== 'openai-compatible') {
          entry.baseUrl = undefined;
        }
      }

      for (const entry of incomingChain) {
        if (entry.provider !== 'openai-compatible') continue;
        if (!entry.model?.trim()) {
          return c.json(
            {
              error: 'VALIDATION_ERROR',
              message: 'openai-compatible provider requires a model',
            },
            400,
          );
        }
        if (!entry.baseUrl?.trim()) {
          return c.json(
            {
              error: 'VALIDATION_ERROR',
              message: 'openai-compatible provider requires a base URL',
            },
            400,
          );
        }
      }

      // SSRF guard: reject gateway URLs pointing at internal/private network
      // space BEFORE they are persisted — the review worker later fetches the
      // stored URL server-side with no user in the loop. Detailed reason goes
      // to the server log only; the client gets a generic message.
      for (const entry of incomingChain) {
        if (entry.provider === 'gateway' && entry.gatewayUrl) {
          const urlCheck = await validateOutboundUrl(entry.gatewayUrl);
          if (!urlCheck.ok) {
            logger.warn(
              { repo: repoFullName, user: user.githubLogin, reason: urlCheck.reason },
              'Rejected gateway URL at persist time (SSRF guard)',
            );
            return c.json({ error: 'VALIDATION_ERROR', message: 'Gateway URL not allowed' }, 400);
          }
        }
        if (entry.provider === 'openai-compatible' && entry.baseUrl) {
          const urlCheck = await validateOutboundUrl(entry.baseUrl);
          if (!urlCheck.ok) {
            logger.warn(
              { repo: repoFullName, user: user.githubLogin, reason: urlCheck.reason },
              'Rejected base URL at persist time (SSRF guard)',
            );
            return c.json({ error: 'VALIDATION_ERROR', message: 'Base URL not allowed' }, 400);
          }
        }
      }

      // Validate cliModel for cli-bridge entries
      for (const entry of incomingChain) {
        if (entry.provider !== 'cli-bridge') continue;

        if (entry.model === 'opencode') {
          // cliModel is REQUIRED for opencode
          if (!entry.cliModel?.trim()) {
            return c.json(
              {
                error: 'VALIDATION_ERROR',
                message:
                  "cliModel is required when CLI tool is 'opencode'. Expected format: 'provider/model' (e.g., 'anthropic/claude-sonnet-4-5').",
              },
              400,
            );
          }
          // Validate provider/model format
          if (!/^[^/]+\/.+$/.test(entry.cliModel)) {
            return c.json(
              {
                error: 'VALIDATION_ERROR',
                message: `Invalid cliModel format: '${entry.cliModel}'. Expected 'provider/model' (e.g., 'anthropic/claude-sonnet-4-5').`,
              },
              400,
            );
          }
          // Validate provider prefix is supported
          const prefix = entry.cliModel.split('/')[0] ?? '';
          if (!(prefix in OPENCODE_ENV_BY_PREFIX)) {
            const supported = Object.keys(OPENCODE_ENV_BY_PREFIX).join(', ');
            return c.json(
              {
                error: 'VALIDATION_ERROR',
                message: `Unsupported OpenCode provider prefix: '${prefix}'. Supported: ${supported}.`,
              },
              400,
            );
          }
        } else {
          // For non-opencode tools (auto, gemini, copilot), strip cliModel
          entry.cliModel = undefined;
        }
      }

      // Merge API keys: preserve existing encrypted keys when not provided.
      //
      // Key resolution order (first non-null wins):
      // 1. New key provided in this request → encrypt and use
      // 2. Same provider in the CURRENT repo chain (any entry, not just first match)
      // 3. Same provider in the GLOBAL/installation chain
      // 4. Same provider in the VALIDATED session (via /api/providers/validate)
      //
      // This handles: new providers, "click to use" reuse, Global→Custom transition,
      // and multiple entries of the same provider (e.g., 3 Groq entries).
      const existingChain = (repo.providerChain ?? []) as DbProviderChainEntry[];

      const globalRow = await getInstallationSettings(db, repo.installationId);
      const globalChain = (globalRow?.providerChain ?? []) as DbProviderChainEntry[];

      // Build a lookup of ALL encrypted keys by provider from both chains
      const keysByProvider = new Map<string, string>();
      for (const e of globalChain) {
        if (e.encryptedApiKey && !keysByProvider.has(e.provider)) {
          keysByProvider.set(e.provider, e.encryptedApiKey);
        }
      }
      // Repo chain takes precedence over global
      for (const e of existingChain) {
        if (e.encryptedApiKey) {
          keysByProvider.set(e.provider, e.encryptedApiKey);
        }
      }

      for (const entry of incomingChain) {
        if (entry.provider !== 'openai-compatible') continue;
        if (!entry.apiKey && !keysByProvider.has(entry.provider)) {
          return c.json(
            {
              error: 'VALIDATION_ERROR',
              message: 'openai-compatible provider requires an API key',
            },
            400,
          );
        }
      }

      const mergedChain: DbProviderChainEntry[] = incomingChain.map((entry) => {
        const provider = entry.provider as SaaSProvider;
        // Resolve cliModel: only meaningful for cli-bridge entries
        const cliModel = provider === 'cli-bridge' ? entry.cliModel : undefined;
        // Resolve gatewayUrl: only meaningful for gateway entries
        const gatewayUrl = provider === 'gateway' ? entry.gatewayUrl : undefined;
        const baseUrl =
          provider === 'openai-compatible' ? entry.baseUrl?.trim() || undefined : undefined;

        if (entry.apiKey) {
          // New key provided → encrypt it and also update the lookup
          // so subsequent entries of the same provider can reuse it.
          // The plaintext key is never logged.
          const encrypted = encrypt(entry.apiKey);
          keysByProvider.set(provider, encrypted);
          const result: DbProviderChainEntry = {
            provider,
            model: entry.model,
            encryptedApiKey: encrypted,
          };
          if (cliModel) result.cliModel = cliModel;
          if (gatewayUrl) result.gatewayUrl = gatewayUrl;
          if (baseUrl) result.baseUrl = baseUrl;
          return result;
        }

        // No key provided → resolve from lookup (repo > global > null)
        const result: DbProviderChainEntry = {
          provider,
          model: entry.model,
          encryptedApiKey: keysByProvider.get(provider) ?? null,
        };
        if (cliModel) result.cliModel = cliModel;
        if (gatewayUrl) result.gatewayUrl = gatewayUrl;
        if (baseUrl) result.baseUrl = baseUrl;
        return result;
      });

      // Build settings update
      const currentSettings = (repo.settings ?? {}) as RepoSettings;
      const settingsUpdate: RepoSettings = {
        enableSemgrep:
          typeof body.enableSemgrep === 'boolean'
            ? body.enableSemgrep
            : currentSettings.enableSemgrep,
        enableTrivy:
          typeof body.enableTrivy === 'boolean' ? body.enableTrivy : currentSettings.enableTrivy,
        enableCpd: typeof body.enableCpd === 'boolean' ? body.enableCpd : currentSettings.enableCpd,
        enableMemory:
          typeof body.enableMemory === 'boolean' ? body.enableMemory : currentSettings.enableMemory,
        customRules:
          typeof body.customRules === 'string'
            ? (body.customRules as string)
                .split('\n')
                .map((r: string) => r.trim())
                .filter(Boolean)
            : currentSettings.customRules,
        ignorePatterns: Array.isArray(body.ignorePatterns)
          ? (body.ignorePatterns as string[])
          : currentSettings.ignorePatterns,
        reviewLevel:
          typeof body.reviewLevel === 'string'
            ? (body.reviewLevel as RepoSettings['reviewLevel'])
            : currentSettings.reviewLevel,
        enabledTools: Array.isArray(body.enabledTools)
          ? (body.enabledTools as string[])
          : currentSettings.enabledTools,
        disabledTools: Array.isArray(body.disabledTools)
          ? (body.disabledTools as string[])
          : currentSettings.disabledTools,
        enableBlastRadius:
          typeof body.enableBlastRadius === 'boolean'
            ? body.enableBlastRadius
            : currentSettings.enableBlastRadius,
        securityCheckThreshold:
          body.securityCheckThreshold === 'critical' ||
          body.securityCheckThreshold === 'high' ||
          body.securityCheckThreshold === 'medium' ||
          body.securityCheckThreshold === 'low'
            ? body.securityCheckThreshold
            : currentSettings.securityCheckThreshold,
        explanationsEnabled:
          typeof body.explanationsEnabled === 'boolean'
            ? body.explanationsEnabled
            : currentSettings.explanationsEnabled,
        digestsEnabled:
          typeof body.digestsEnabled === 'boolean'
            ? body.digestsEnabled
            : currentSettings.digestsEnabled,
      };

      // ── Bidirectional translation: old booleans → new arrays ──
      // If old boolean fields were sent, sync them into disabledTools
      for (const [boolField, toolName] of Object.entries(DEPRECATED_TOOL_BOOLEANS)) {
        if (typeof body[boolField] === 'boolean' && !Array.isArray(body.disabledTools)) {
          // Only translate if the new array fields weren't explicitly sent
          const disabled = settingsUpdate.disabledTools ?? [];
          if (body[boolField] === false && !disabled.includes(toolName)) {
            settingsUpdate.disabledTools = [...disabled, toolName];
          } else if (body[boolField] === true) {
            settingsUpdate.disabledTools = disabled.filter((t) => t !== toolName);
          }
        }
      }

      // ── Bidirectional translation: new arrays → old booleans ──
      // If disabledTools was sent, sync back to old boolean fields
      if (Array.isArray(body.disabledTools)) {
        const disabled = body.disabledTools as string[];
        settingsUpdate.enableSemgrep = !disabled.includes('semgrep');
        settingsUpdate.enableTrivy = !disabled.includes('trivy');
        settingsUpdate.enableCpd = !disabled.includes('cpd');
      }

      await updateRepoSettings(db, repo.id, {
        settings: settingsUpdate,
        reviewMode: typeof body.reviewMode === 'string' ? body.reviewMode : undefined,
        aiReviewEnabled:
          typeof body.aiReviewEnabled === 'boolean' ? body.aiReviewEnabled : undefined,
        providerChain: mergedChain,
        useGlobalSettings:
          typeof body.useGlobalSettings === 'boolean' ? body.useGlobalSettings : undefined,
      });

      // Digest scheduler hook (nightly-health-digest D7): re-reconcile this
      // repo's repeatable AFTER the successful upsert. Lazy import keeps this
      // route module free of an import-time Redis-backed queue (webhook.ts:910
      // lazy-import precedent). The reconcile is AWAITED (one fast
      // upsertJobScheduler call) so a Redis outage during the PUT surfaces
      // instead of vanishing fire-and-forget — digest enabled in the DB but
      // never scheduled. It still NEVER fails the already-persisted save:
      // failure only logs error and stamps a warning header on the 200.
      let schedulerReconcileFailed = false;
      try {
        const { digestQueue, reconcileDigestSchedulerForRepo } = await import(
          '../../queues/digest.js'
        );
        await reconcileDigestSchedulerForRepo(db, digestQueue, repo.id);
      } catch (err) {
        schedulerReconcileFailed = true;
        logger.error(
          { err, repositoryId: repo.id },
          'digest: scheduler reconcile failed after settings update (settings saved regardless)',
        );
      }

      logger.info(
        { repo: repoFullName, user: user.githubLogin, chainLength: mergedChain.length },
        'Settings updated',
      );
      const response = c.json({ data: { message: 'Settings updated' } });
      if (schedulerReconcileFailed) {
        response.headers.set('X-Ghagga-Warning', 'digest-scheduler-reconcile-failed');
      }
      return response;
    } catch (err) {
      const errorId = generateErrorId();
      logger.error(
        { err, errorId, repo: repoFullName, user: user.githubLogin },
        'Failed to update settings',
      );
      return c.json({ error: 'UPDATE_FAILED', message: 'Failed to update settings', errorId }, 500);
    }
  });

  // ── GET /api/providers/keys ─────────────────────────────────
  //
  // Returns all saved (masked) API keys for the authenticated user,
  // grouped by provider, across all their installations.
  // Used by the frontend key-selector dropdown in ProviderEntry.
  //
  // Security: only hasApiKey + maskedApiKey are returned — never raw or encrypted values.
  router.get('/api/providers/keys', async (c) => {
    const user = c.get('user') as AuthUser;

    try {
      // Single batch query — avoids N+1 when user has multiple installations.
      const rows = await getInstallationSettingsBatch(db, user.installationIds);

      const keysByProvider: Record<string, { maskedApiKey: string; source: 'global' }> = {};

      for (const row of rows) {
        const chain = (row.providerChain ?? []) as DbProviderChainEntry[];
        for (const entry of chain) {
          // First occurrence per provider wins (primary installation takes precedence).
          if (entry.encryptedApiKey && !keysByProvider[entry.provider]) {
            // Mask directly — avoids the buildProviderChainView([entry])[0] wrapper overhead.
            const masked = maskApiKey(decrypt(entry.encryptedApiKey));
            keysByProvider[entry.provider] = { maskedApiKey: masked, source: 'global' };
          }
        }
      }

      return c.json({ data: keysByProvider });
    } catch (err) {
      const errorId = generateErrorId();
      logger.error({ err, errorId, user: user.githubLogin }, 'Failed to fetch available keys');
      return c.json(
        { error: 'FETCH_FAILED', message: 'Failed to fetch available keys', errorId },
        500,
      );
    }
  });

  // ── POST /api/settings/copy-to-global ──────────────────────
  //
  // Copies a repo's provider chain, review mode, and tool toggles
  // to the installation-level (global) settings so all repos
  // using "Global" inherit them.
  router.post('/api/settings/copy-to-global', async (c) => {
    const user = c.get('user') as AuthUser;

    let body: { repoId?: number };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Invalid JSON body' }, 400);
    }

    const repoId = body.repoId;
    if (typeof repoId !== 'number') {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Missing or invalid repoId' }, 400);
    }

    try {
      const repo = await getRepositoryById(db, repoId);
      if (!repo) {
        return c.json({ error: 'NOT_FOUND', message: 'Repository not found' }, 404);
      }

      if (!user.installationIds.includes(repo.installationId)) {
        return c.json({ error: 'FORBIDDEN', message: 'Forbidden' }, 403);
      }

      const repoSettings = (repo.settings ?? DEFAULT_REPO_SETTINGS) as RepoSettings;
      const repoChain = (repo.providerChain ?? []) as DbProviderChainEntry[];

      // Upsert into installation_settings, copying the repo's config
      await upsertInstallationSettings(db, repo.installationId, {
        providerChain: repoChain,
        aiReviewEnabled: repo.aiReviewEnabled,
        reviewMode: repo.reviewMode,
        settings: {
          enableSemgrep: repoSettings.enableSemgrep,
          enableTrivy: repoSettings.enableTrivy,
          enableCpd: repoSettings.enableCpd,
          enableMemory: repoSettings.enableMemory,
          enableBlastRadius: repoSettings.enableBlastRadius,
          securityCheckThreshold: repoSettings.securityCheckThreshold,
          explanationsEnabled: repoSettings.explanationsEnabled === true,
          customRules: repoSettings.customRules,
          ignorePatterns: repoSettings.ignorePatterns,
          reviewLevel: repoSettings.reviewLevel,
          enabledTools: repoSettings.enabledTools,
          disabledTools: repoSettings.disabledTools,
        },
      });

      logger.info(
        { repoId, repo: repo.fullName, user: user.githubLogin },
        'Copied repo settings to global',
      );
      return c.json({ data: { message: 'Settings copied to global' } });
    } catch (err) {
      const errorId = generateErrorId();
      logger.error(
        { err, errorId, repoId, user: user.githubLogin },
        'Failed to copy settings to global',
      );
      return c.json(
        { error: 'COPY_FAILED', message: 'Failed to copy settings to global', errorId },
        500,
      );
    }
  });

  // ── POST /api/providers/validate ────────────────────────────
  router.post('/api/providers/validate', async (c) => {
    const user = c.get('user') as AuthUser;

    let body: { provider?: string; apiKey?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Invalid JSON body' }, 400);
    }

    const provider = body.provider;
    if (!provider) {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Missing provider field' }, 400);
    }

    if (provider === 'ollama') {
      return c.json(
        {
          error: 'VALIDATION_ERROR',
          message: 'Ollama is not available in the SaaS dashboard. Use CLI or Action instead.',
        },
        400,
      );
    }

    const validProviders = ['cli-bridge', 'gateway', 'openai-compatible'];
    if (!validProviders.includes(provider)) {
      return c.json({ error: 'VALIDATION_ERROR', message: `Unknown provider: ${provider}` }, 400);
    }

    if (provider === 'openai-compatible') {
      const baseUrlRaw = (body as Record<string, unknown>).baseUrl;
      const apiKeyRaw = (body as Record<string, unknown>).apiKey;
      const baseUrl = typeof baseUrlRaw === 'string' ? baseUrlRaw.trim() : '';
      const apiKey = typeof apiKeyRaw === 'string' ? apiKeyRaw : '';
      if (!baseUrl) {
        return c.json({ valid: false, models: [], error: 'Base URL is required' });
      }
      const urlCheck = await validateOutboundUrl(baseUrl);
      if (!urlCheck.ok) {
        logger.warn(
          { reason: urlCheck.reason, user: user.githubLogin },
          'Base URL rejected by SSRF guard',
        );
        return c.json({ valid: false, models: [], error: 'Base URL not allowed' });
      }
      if (!apiKey) {
        return c.json({ valid: false, models: [], error: 'API key is required' });
      }
      try {
        const modelsUrl = `${baseUrl.replace(/\/+$/, '')}/models`;
        const modelsResp = await fetch(modelsUrl, {
          signal: AbortSignal.timeout(10_000),
          redirect: 'manual',
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!modelsResp.ok) {
          return c.json({ valid: false, models: [], error: 'Provider unreachable' });
        }
        let models: string[] = [];
        try {
          const parsed = (await modelsResp.json()) as { data?: Array<{ id?: unknown }> };
          if (Array.isArray(parsed.data)) {
            models = parsed.data
              .map((item) => (typeof item.id === 'string' ? item.id : ''))
              .filter((id) => id.length > 0)
              .slice(0, 50);
          }
        } catch {
          models = [];
        }
        return c.json({ valid: true, models });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn({ err: msg, user: user.githubLogin }, 'OpenAI-compatible models check failed');
        return c.json({ valid: false, models: [], error: 'Provider unreachable' });
      }
    }

    // Gateway: validate by checking the provided URL's /health endpoint (if URL is given)
    if (provider === 'gateway') {
      const gatewayUrl = (body as Record<string, unknown>).gatewayUrl as string | undefined;
      if (gatewayUrl) {
        // SSRF guard: a fully user-controlled URL fetched server-side is an
        // internal port/host scanning oracle. Validate before fetching, and
        // never echo status codes or error internals back to the client.
        const urlCheck = await validateOutboundUrl(gatewayUrl);
        if (!urlCheck.ok) {
          logger.warn(
            { reason: urlCheck.reason, user: user.githubLogin },
            'Gateway URL rejected by SSRF guard',
          );
          return c.json({ valid: false, models: [], error: 'Gateway URL not allowed' });
        }

        try {
          const healthUrl = `${gatewayUrl.replace(/\/+$/, '')}/health`;
          const healthResp = await fetch(healthUrl, {
            signal: AbortSignal.timeout(10_000),
            // SSRF defense: do NOT follow redirects. validateOutboundUrl only
            // vetted the ORIGINAL host; a 3xx Location could point the fetch at
            // a private/loopback/metadata address that was never validated.
            // With redirect:'manual', a 3xx surfaces as a non-ok response below
            // and is treated as unreachable (generic message).
            redirect: 'manual',
          });
          // Treat ONLY 2xx as reachable. A 3xx (now non-ok) is a redirect we
          // refuse to follow — report unreachable, never the status code.
          if (healthResp.ok) {
            return c.json({ valid: true, models: ['auto'] });
          }
          // Generic message — do NOT echo the HTTP status (port-scan oracle).
          return c.json({ valid: false, models: [], error: 'Gateway unreachable' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger.warn(
            { err: msg, gatewayUrl, user: user.githubLogin },
            'Gateway health check failed',
          );
          // Generic message — do NOT echo err.message (internal-network oracle).
          return c.json({ valid: false, models: [], error: 'Gateway unreachable' });
        }
      }
      // No URL provided yet — still valid (URL will be set in the dashboard)
      return c.json({ valid: true, models: ['auto'] });
    }

    // CLI Bridge doesn't need API key validation — it uses local CLIs.
    // Explicitly call validateProviderKey() to detect available CLIs
    // and return structured metadata for the dashboard.
    if (provider === 'cli-bridge') {
      try {
        const result = await validateProviderKey('cli-bridge', '');
        return c.json(result);
      } catch (err) {
        logger.error({ err, provider, user: user.githubLogin }, 'CLI bridge validation error');
        return c.json({ valid: false, models: [], error: 'CLI bridge validation failed' });
      }
    }

    // No other providers remain — guard against future drift
    return c.json({ error: 'VALIDATION_ERROR', message: `Unknown provider: ${provider}` }, 400);
  });

  return router;
}
