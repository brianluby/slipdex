import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  estimateTokens,
  normalizeMemoryLanguage,
  readSlipdexConfig,
  redactValueDeep,
  resolveDataPaths,
  slugifyProject,
} from './contracts.mjs';
import { createLeaseManager } from './leases.mjs';
import { createProfileStore } from './profile.mjs';
import { createSealedStore } from './sealed.mjs';
import { createSlipdexStore } from './store.mjs';

const HOOK_STATE_FILENAME = 'hook-sessions.json';
const MAX_TRACKED_SESSIONS = 64;
const GENERIC_FOLDER_NAMES = new Set([
  'desktop',
  'documents',
  'downloads',
  'onedrive',
  'users',
  'home',
  'tmp',
  'temp',
  'workspace',
  'projects',
  'repos',
  'src',
]);

/**
 * Detect whether `cwd` lives inside an actual project repository (up to 4 parent levels).
 * Returns `null` for home directories, Desktop roots, or non-project scratch folders.
 *
 * @param {string} [cwd]
 * @returns {{ projectSlug: string | null, repoRoot: string | null }}
 */
export function detectWorkspaceProject(cwd = process.cwd()) {
  if (!cwd || typeof cwd !== 'string') {
    return { projectSlug: null, repoRoot: null };
  }
  let cur;
  try {
    cur = path.resolve(cwd);
  } catch {
    return { projectSlug: null, repoRoot: null };
  }
  const home = path.resolve(os.homedir());
  for (let depth = 0; depth <= 4; depth += 1) {
    if (cur === home || path.dirname(cur) === cur) break;
    const hasGit = fs.existsSync(path.join(cur, '.git'));
    const pkgPath = path.join(cur, 'package.json');
    const hasPkg = fs.existsSync(pkgPath);
    const hasCargo = fs.existsSync(path.join(cur, 'Cargo.toml'));
    const hasGoMod = fs.existsSync(path.join(cur, 'go.mod'));
    const hasPyproject = fs.existsSync(path.join(cur, 'pyproject.toml'));

    if (hasGit || hasPkg || hasCargo || hasGoMod || hasPyproject) {
      let candidateName = path.basename(cur);
      if (hasPkg) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          if (typeof pkg?.name === 'string' && pkg.name.trim()) {
            candidateName = pkg.name.trim().replace(/^@[^/]+\//, '');
          }
        } catch {
          // intentional: fall back to directory basename on malformed package.json
          candidateName = path.basename(cur);
        }
      }
      const lowerBase = candidateName.toLowerCase();
      if (GENERIC_FOLDER_NAMES.has(lowerBase)) {
        return { projectSlug: null, repoRoot: null };
      }
      try {
        const slug = slugifyProject(candidateName);
        if (slug && slug !== 'global') {
          return { projectSlug: slug, repoRoot: cur };
        }
      } catch {
        return { projectSlug: null, repoRoot: null };
      }
    }
    cur = path.dirname(cur);
  }
  return { projectSlug: null, repoRoot: null };
}

function truncateClean(text, maxChars = 92) {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  if (oneLine.length <= maxChars) return oneLine;
  return `${oneLine.slice(0, maxChars - 3).trimEnd()}...`;
}

/**
 * Compile an ultra-compact (~120-180 token), zero-write Session Radar combining:
 * 1. Consented Shared Identity (`card_enabled = 1` & `share_with_agents = 1` only)
 * 2. Top pinned core preferences
 * 3. Active workspace project vault & handoff goal
 * 4. Existing taxonomy directory (vaults, domains, top tags) for dynamic search & clean filing
 */
export function buildMemoryRadar({
  store,
  profileStore,
  cwd = process.cwd(),
  project,
  memoryLanguage: explicitMemoryLanguage,
  maxPrefs = 4,
  maxDomains = 12,
  maxTags = 12,
  ctx = {},
} = {}) {
  const memoryLanguage = explicitMemoryLanguage
    ? normalizeMemoryLanguage(explicitMemoryLanguage)
    : readSlipdexConfig({ dataDir: store?.paths?.dataRoot }).memoryLanguage;
  const detected = project
    ? { projectSlug: slugifyProject(project), repoRoot: cwd ? path.resolve(cwd) : null }
    : detectWorkspaceProject(cwd);
  const projectSlug = detected.projectSlug && detected.projectSlug !== 'global' ? detected.projectSlug : null;

  const sharedProfileRaw = profileStore?.getAgentProjection?.({
    offTheRecord: Boolean(ctx.offTheRecord),
    sessionId: ctx.sessionId,
  }) ?? null;
  const sharedProfile =
    sharedProfileRaw && typeof sharedProfileRaw === 'object' && Object.keys(sharedProfileRaw).length > 0
      ? redactValueDeep(sharedProfileRaw)
      : null;

  const taxonomy = store.getTaxonomy({
    project: projectSlug || undefined,
    topTagsLimit: maxTags,
    ctx,
  });

  // Collect up to `maxPrefs` pinned preferences (read-only, zero disk creation when empty)
  let pinnedPreferences = [];
  if (taxonomy.totalActive > 0 && maxPrefs > 0) {
    const listed = store.listSlips({
      vault: 'engineering',
      state: 'active',
      kind: 'preference',
      limit: 25,
      ctx,
    });
    pinnedPreferences = (listed.items || [])
      .filter((s) => s.pinned)
      .slice(0, maxPrefs)
      .map((s) => ({
        id: s.id,
        domain: s.domain,
        text: truncateClean(s.text, 92),
      }));
  }

  let handoff = null;
  if (projectSlug) {
    try {
      const found = store.handoffShow(projectSlug);
      if (found && found.found !== false && found.handoff) {
        handoff = {
          project: projectSlug,
          goal: truncateClean(found.handoff.goal || found.handoff.summary || '', 110),
          next: Array.isArray(found.handoff.next) ? found.handoff.next.slice(0, 3) : [],
        };
      }
    } catch {
      handoff = null;
    }
  }

  const lines = ['[Slipdex Memory Radar]'];
  if (sharedProfile) {
    lines.push(`Shared identity: ${JSON.stringify(sharedProfile)}`);
  }
  if (pinnedPreferences.length > 0) {
    lines.push(`Pinned preferences: ${pinnedPreferences.map((p) => `[${p.domain}] ${p.text}`).join(' | ')}`);
  }
  if (projectSlug) {
    const projVault = taxonomy.vaults.find((v) => v.name === `project:${projectSlug}`);
    const countLabel = projVault ? `${projVault.activeCount} slips` : 'new repo';
    const handoffPart = handoff?.goal ? ` | Last handoff: "${handoff.goal}"` : '';
    lines.push(`Active project: ${projectSlug} (${countLabel})${handoffPart}`);
  }

  const vaultSummary = taxonomy.vaults.length > 0
    ? taxonomy.vaults.map((v) => `${v.name}(${v.activeCount})`).join(', ')
    : 'engineering(0)';
  const domainSummary = taxonomy.domains.length > 0
    ? taxonomy.domains.slice(0, maxDomains).map((d) => `${d.domain}(${d.count})`).join(', ')
    : 'none yet';
  const tagSummary = taxonomy.topTags.length > 0
    ? taxonomy.topTags.slice(0, maxTags).map((t) => t.tag).join(', ')
    : 'none yet';

  lines.push(`Vaults: ${vaultSummary}`);
  lines.push(`Existing domains (reuse first, else create clean kebab-case): ${domainSummary}`);
  if (taxonomy.topTags.length > 0) {
    lines.push(`Top tags: ${tagSummary}`);
  }
  if (memoryLanguage === 'en') {
    lines.push('Memory language: en (English slips/queries; add native alias tags if user chats in another language)');
  } else {
    const langDesc = memoryLanguage === 'native' ? 'user chat language' : memoryLanguage;
    lines.push(`Memory language: ${memoryLanguage} (store & query in ${langDesc})`);
  }
  lines.push(
    `Dynamic lookup: \`slipdex recall "<keywords>" --no-touch\` or \`slipdex context-pack "<task>"${projectSlug ? ` --project ${projectSlug}` : ''} --budget 800\``
  );
  lines.push(
    `Save durable insights (reuse existing domain; pass ${projectSlug ? `--project ${projectSlug}` : '--project <slug> only inside a real repo'}): \`slipdex prefer|gotcha|decision|remember\` (kinds: preference, gotcha --fix, decision --rationale, fact, pattern; use \`supersede\` when updating old rules).`
  );

  const markdown = redactValueDeep(lines.join('\n'));
  return {
    projectSlug,
    memoryLanguage,
    sharedProfile,
    pinnedPreferences,
    handoff,
    taxonomy,
    estimatedTokens: estimateTokens(markdown),
    markdown,
  };
}

function readHookState(runtimeDir) {
  try {
    if (!fs.existsSync(runtimeDir)) return {};
    const realDir = fs.realpathSync(runtimeDir);
    const filePath = path.resolve(realDir, HOOK_STATE_FILENAME);
    if (!filePath.startsWith(realDir + path.sep) || !fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeHookState(runtimeDir, stateObj) {
  try {
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const realDir = fs.realpathSync(runtimeDir);
    const entries = Object.entries(stateObj)
      .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
      .slice(0, MAX_TRACKED_SESSIONS);
    const trimmed = Object.fromEntries(entries);
    const target = path.resolve(realDir, HOOK_STATE_FILENAME);
    const tmp = path.resolve(realDir, `.hook-sessions-${process.pid}-${crypto.randomUUID()}.tmp`);
    if (!target.startsWith(realDir + path.sep) || !tmp.startsWith(realDir + path.sep)) {
      return false;
    }
    fs.writeFileSync(tmp, `${JSON.stringify(trimmed)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, target);
    return true;
  } catch {
    // intentional: hook state tracking is best-effort and must never fail the agent loop
    return false;
  }
}

/**
 * Execute a fast, fail-open lifecycle hook (`session-start` or `pre-invocation`)
 * for Antigravity (`hooks.json`) and Claude Code (`settings.json`).
 */
export function runLifecycleHook({
  event,
  stdinText = '',
  harnessOverride,
  dataDir,
  dbPath,
  env = process.env,
} = {}) {
  try {
    let payload = {};
    if (typeof stdinText === 'string' && stdinText.trim()) {
      try {
        const parsed = JSON.parse(stdinText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed;
        }
      } catch {
        payload = {};
      }
    }

    const isClaudeCode =
      harnessOverride === 'claude-code' ||
      (harnessOverride !== 'antigravity' && (Object.hasOwn(payload, 'hook_event_name') || Object.hasOwn(payload, 'session_id')));
    const harness = isClaudeCode ? 'claude-code' : 'antigravity';
    const sessionId = String(
      payload.conversationId || payload.session_id || env.ANTIGRAVITY_CONVERSATION_ID || env.CLAUDE_SESSION_ID || 'hook-session'
    ).slice(0, 128);
    const cwd = String(
      payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || process.cwd()
    );

    const paths = resolveDataPaths({ dataDir, dbPath, env });
    const leaseManager = createLeaseManager({ dataDir: paths.dataRoot, dbPath, env });
    const isOtr =
      String(env.SLIPDEX_OFF_THE_RECORD || '') === '1' ||
      Boolean(leaseManager.isOffTheRecord(undefined, { sessionId, env }));
    const hookCtx = { actor: 'agent', sessionId, harness, offTheRecord: isOtr };
    const profileStore = createProfileStore({ dataDir: paths.dataRoot, dbPath, env, leaseManager });
    const sealedStore = createSealedStore({ dataDir: paths.dataRoot, dbPath, env, leaseManager });
    const store = createSlipdexStore({
      dataDir: paths.dataRoot,
      dbPath,
      env,
      leaseManager,
      profileStore,
      sealedStore,
    });

    try {
      const normalizedEvent = String(event || '').trim().toLowerCase();

      if (normalizedEvent === 'session-start' || normalizedEvent === 'sessionstart') {
        const radar = buildMemoryRadar({
          store,
          profileStore,
          cwd,
          ctx: hookCtx,
        });

        if (!isOtr && fs.existsSync(paths.catalogPath)) {
          const state = readHookState(paths.runtimeDir);
          state[sessionId] = {
            baselineRevisions: radar.taxonomy.totalRevisions,
            lastNudgedInvocation: 0,
            updatedAt: Date.now(),
          };
          writeHookState(paths.runtimeDir, state);
        }

        if (isClaudeCode) {
          return {
            hookSpecificOutput: {
              hookEventName: 'SessionStart',
              additionalContext: radar.markdown,
            },
          };
        }

        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: radar.markdown,
              },
            },
          ],
        };
      }

      if (normalizedEvent === 'pre-invocation' || normalizedEvent === 'preinvocation') {
        if (isOtr) {
          return {};
        }
        const invocationNum = Number(payload.invocationNum ?? payload.invocation_num ?? 0);
        if (!Number.isFinite(invocationNum) || invocationNum < 6) {
          return {};
        }

        const state = fs.existsSync(paths.catalogPath) ? readHookState(paths.runtimeDir) : {};
        const prev = state[sessionId] || { baselineRevisions: null, lastNudgedInvocation: 0 };
        if (prev.lastNudgedInvocation > 0 && invocationNum - prev.lastNudgedInvocation < 12) {
          return {};
        }

        const detected = detectWorkspaceProject(cwd);
        const tax = store.getTaxonomy({
          project: detected.projectSlug || undefined,
          topTagsLimit: 6,
          ctx: hookCtx,
        });

        if (prev.baselineRevisions === null) {
          state[sessionId] = {
            baselineRevisions: tax.totalRevisions,
            lastNudgedInvocation: 0,
            updatedAt: Date.now(),
          };
          if (fs.existsSync(paths.catalogPath)) writeHookState(paths.runtimeDir, state);
          return {};
        }

        // Agent already saved or updated at least 1 slip in this session -> stay silent!
        if (tax.totalRevisions > prev.baselineRevisions) {
          state[sessionId] = {
            baselineRevisions: tax.totalRevisions,
            lastNudgedInvocation: prev.lastNudgedInvocation,
            updatedAt: Date.now(),
          };
          writeHookState(paths.runtimeDir, state);
          return {};
        }

        state[sessionId] = {
          baselineRevisions: tax.totalRevisions,
          lastNudgedInvocation: invocationNum,
          updatedAt: Date.now(),
        };
        if (fs.existsSync(paths.catalogPath)) writeHookState(paths.runtimeDir, state);

        const topDomains = tax.domains.slice(0, 8).map((d) => d.domain).join(', ') || 'engineering, backend, frontend';
        const projHint = detected.projectSlug ? ` (--project ${detected.projectSlug} for repo-specific notes)` : '';
        const checkpointMsg =
          `[Slipdex Checkpoint] Deep session active with 0 slips recorded so far. Before wrapping up, save any verified gotcha (--fix), decision (--rationale), benchmark/hardware fact, setup pattern, or user preference into an existing domain (${topDomains}) or a clean new kebab-case domain${projHint}.`;

        if (isClaudeCode) {
          return {
            hookSpecificOutput: {
              hookEventName: 'UserPromptSubmit',
              additionalContext: checkpointMsg,
            },
          };
        }

        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: checkpointMsg,
              },
            },
          ],
        };
      }

      return {};
    } finally {
      store.close();
      profileStore.close();
      sealedStore.close();
    }
  } catch {
    return {};
  }
}
