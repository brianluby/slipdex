import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  estimateTokens,
  foldTurkish,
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
const MAX_INJECTED_PER_SESSION = 48;

const PROMPT_STOPWORDS = new Set([
  // English conversational & generic coding verbs
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'has', 'had',
  'what', 'when', 'where', 'which', 'who', 'how', 'why', 'can', 'could', 'would',
  'should', 'will', 'you', 'your', 'our', 'are', 'was', 'were', 'been', 'into',
  'onto', 'about', 'please', 'make', 'let', 'lets', 'just', 'now', 'yes', 'yeah',
  'okay', 'sure', 'good', 'great', 'nice', 'look', 'check', 'run', 'fix', 'add',
  'update', 'file', 'files', 'code', 'test', 'tests', 'work', 'working', 'need',
  'want', 'like', 'also', 'some', 'more', 'than', 'then', 'there', 'here', 'very',
  'much', 'hello', 'thanks', 'thank', 'help', 'build', 'write', 'read', 'use', 'using',
  // Turkish conversational filler
  'kanka', 'ortak', 'hocam', 'tamam', 'evet', 'hayir', 'simdi', 'sonra', 'bunu',
  'sunu', 'onun', 'boyle', 'soyle', 'gibi', 'daha', 'cok', 'biraz', 'bir', 'sey',
  'seyler', 'var', 'yok', 'ama', 'fakat', 'lakin', 'neyse', 'hadi', 'yapalim',
  'bakalim', 'edelim', 'olsun', 'nedir', 'neydi', 'nasil', 'neden', 'niye', 'olan',
  'olarak', 'icin', 'ile', 'miyiz', 'misin', 'musun', 'bana', 'sana', 'benim',
  'senin', 'bizim', 'attigim', 'yazdigim', 'suan', 'bence', 'acaba', 'peki',
  'devam', 'olur', 'oldu', 'zaten', 'hepsi', 'hepsini', 'kalan', 'ilgili', 'tarzi',
]);

const BILINGUAL_CONCEPT_BRIDGES = Object.freeze({
  saat: ['schedule', 'posting-hours'],
  saatler: ['schedule', 'posting-hours'],
  zaman: ['schedule'],
  paylasim: ['social-launch', 'schedule'],
  post: ['social-launch'],
  sosyal: ['social-launch'],
  medya: ['social-launch'],
  algoritma: ['algorithm', 'social-launch'],
  borsa: ['trading', 'hermes-quant', 'gex'],
  hisse: ['trading', 'hermes-quant'],
  hafiza: ['slipdex', 'memory'],
  bellek: ['slipdex', 'memory'],
  veritabani: ['sqlite', 'backend', 'schema'],
});

function extractCleanUserPrompt(payload) {
  const raw = String(payload?.lastUserInput ?? payload?.prompt ?? payload?.userPrompt ?? '').trim();
  if (!raw) return '';
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<\/?USER_REQUEST>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);
}

function stripTurkishSuffix(token) {
  const stem = token.replace(
    /(?:lari|leri|larin|lerin|lardan|lerden|larda|lerde|asinin|esinin|isinin|usunun|nin|nun|ina|ine|ini|unu|dan|den|tan|ten|lar|ler|dir|tir|lik|luk|siz|suz|daki|deki|larken|lerken|yla|yle|ya|ye|da|de|ta|te|in|un|yi|yu|i|u|e|a)$/,
    ''
  );
  return stem.length >= 4 ? stem : token;
}

function extractPromptRecallTokens(cleanPrompt) {
  if (!cleanPrompt) return { baseTokens: [], queryTokens: [] };
  const folded = foldTurkish(cleanPrompt);
  const rawWords = folded.match(/[a-z0-9][a-z0-9._-]{2,}/g) || [];
  const baseSet = new Set();
  const querySet = new Set();

  for (const w of rawWords) {
    const clean = w.replace(/^[._-]+|[._-]+$/g, '');
    if (clean.length < 3 || PROMPT_STOPWORDS.has(clean)) continue;
    const stem = clean.length >= 5 ? stripTurkishSuffix(clean) : clean;
    if (PROMPT_STOPWORDS.has(stem)) continue;

    baseSet.add(clean);
    querySet.add(clean);
    if (stem !== clean && stem.length >= 4) {
      baseSet.add(stem);
      querySet.add(stem);
    }
    const bridged = BILINGUAL_CONCEPT_BRIDGES[clean] || BILINGUAL_CONCEPT_BRIDGES[stem];
    if (bridged) {
      for (const b of bridged) querySet.add(b);
    }
    if (baseSet.size >= 10) break;
  }

  return {
    baseTokens: [...baseSet],
    queryTokens: [...querySet].slice(0, 14),
  };
}

function isStrongPromptMatch(hit, baseTokens, queryTokens) {
  const headerHaystack = foldTurkish([hit.title, hit.domain, ...(hit.tags || [])].join(' '));
  const bodyHaystack = foldTurkish([hit.text, hit.fix, hit.rationale].join(' '));
  const headerWords = headerHaystack.match(/[a-z0-9._-]{3,}/g) || [];
  const bodyWords = bodyHaystack.match(/[a-z0-9._-]{3,}/g) || [];

  const matchesWordPrefix = (words, tok) =>
    words.some((hw) => hw === tok || (tok.length >= 4 && hw.startsWith(tok)) || (hw.length >= 4 && tok.startsWith(hw)));

  let headerMatches = 0;
  let bodyMatches = 0;
  let maxMatchedLen = 0;

  for (const tok of queryTokens) {
    const inHeader = matchesWordPrefix(headerWords, tok);
    const inBody = matchesWordPrefix(bodyWords, tok);
    if (inHeader) {
      headerMatches += 1;
      if (tok.length > maxMatchedLen) maxMatchedLen = tok.length;
    } else if (inBody && baseTokens.includes(tok)) {
      bodyMatches += 1;
      if (tok.length > maxMatchedLen) maxMatchedLen = tok.length;
    }
  }

  if (headerMatches >= 1) return true;
  if (bodyMatches >= 2) return true;
  if (bodyMatches >= 1 && maxMatchedLen >= 6) return true;
  return false;
}

function formatAutoRecalledSlips(hits, maxTokens = 260) {
  if (!Array.isArray(hits) || hits.length === 0) return '';
  const lines = ['[Slipdex Matched Memories]'];
  let usedTokens = estimateTokens(lines[0]);

  for (const hit of hits.slice(0, 3)) {
    const fixPart = hit.fix ? ` | Fix: ${truncateClean(hit.fix, 150)}` : '';
    const ratPart = !hit.fix && hit.rationale ? ` | Rationale: ${truncateClean(hit.rationale, 130)}` : '';
    const line = `- [${hit.vault}#${hit.id} · ${hit.kind} · ${hit.domain}] ${truncateClean(hit.text, 280)}${fixPart}${ratPart}`;
    const lineTokens = estimateTokens(line);
    if (lines.length > 1 && usedTokens + lineTokens > maxTokens) {
      break;
    }
    lines.push(line);
    usedTokens += lineTokens;
  }

  return lines.length > 1 ? redactValueDeep(lines.join('\n')) : '';
}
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
            lastPromptHash: null,
            injectedSlips: [],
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

      if (
        normalizedEvent === 'pre-invocation' ||
        normalizedEvent === 'preinvocation' ||
        normalizedEvent === 'user-prompt-submit' ||
        normalizedEvent === 'userpromptsubmit'
      ) {
        if (isOtr) {
          return {};
        }

        const hasCatalog = fs.existsSync(paths.catalogPath);
        const state = hasCatalog ? readHookState(paths.runtimeDir) : {};
        const prev = state[sessionId] || {
          baselineRevisions: null,
          lastNudgedInvocation: 0,
          lastPromptHash: null,
          injectedSlips: [],
        };
        const injectedSet = new Set(Array.isArray(prev.injectedSlips) ? prev.injectedSlips : []);
        const detected = detectWorkspaceProject(cwd);
        const messageBlocks = [];
        let stateMutated = false;

        // 1. Dynamic zero-turn prompt auto-recall (runs once per unique user message; skips intermediate tool loops)
        const cleanPrompt = extractCleanUserPrompt(payload);
        if (cleanPrompt && hasCatalog) {
          const promptHash = crypto.createHash('sha256').update(cleanPrompt).digest('hex').slice(0, 16);
          if (promptHash !== prev.lastPromptHash) {
            prev.lastPromptHash = promptHash;
            stateMutated = true;

            const { baseTokens, queryTokens } = extractPromptRecallTokens(cleanPrompt);
            if (baseTokens.length > 0 && queryTokens.length > 0) {
              const recalled = store.recallSlips(queryTokens.join(' '), {
                project: detected.projectSlug || undefined,
                limit: 6,
                noTouch: true,
                ctx: hookCtx,
              });

              const freshMatches = (recalled.hits || []).filter((hit) => {
                const slipKey = `${hit.vault}#${hit.id}`;
                if (injectedSet.has(slipKey)) return false;
                if (prev.baselineRevisions !== null && hit.pinned && hit.vault === 'engineering' && hit.kind === 'preference') {
                  return false;
                }
                return isStrongPromptMatch(hit, baseTokens, queryTokens);
              });

              const chosen = freshMatches.slice(0, 3);
              const autoBlock = formatAutoRecalledSlips(chosen);
              if (autoBlock) {
                for (const hit of chosen) {
                  injectedSet.add(`${hit.vault}#${hit.id}`);
                }
                messageBlocks.push(autoBlock);
              }
            }
          }
        }

        // 2. Deep-session write checkpoint (invocationNum >= 6 with 0 slips saved yet)
        const invocationNum = Number(payload.invocationNum ?? payload.invocation_num ?? 0);
        if (Number.isFinite(invocationNum) && invocationNum >= 6) {
          const cooldownClear = prev.lastNudgedInvocation === 0 || invocationNum - prev.lastNudgedInvocation >= 12;
          if (cooldownClear) {
            const tax = store.getTaxonomy({
              project: detected.projectSlug || undefined,
              topTagsLimit: 6,
              ctx: hookCtx,
            });

            if (prev.baselineRevisions === null) {
              prev.baselineRevisions = tax.totalRevisions;
              stateMutated = true;
            } else if (tax.totalRevisions > prev.baselineRevisions) {
              prev.baselineRevisions = tax.totalRevisions;
              stateMutated = true;
            } else {
              prev.baselineRevisions = tax.totalRevisions;
              prev.lastNudgedInvocation = invocationNum;
              stateMutated = true;

              const topDomains =
                tax.domains.slice(0, 8).map((d) => d.domain).join(', ') || 'engineering, backend, frontend';
              const projHint = detected.projectSlug ? ` (--project ${detected.projectSlug} for repo-specific notes)` : '';
              messageBlocks.push(
                `[Slipdex Checkpoint] Deep session active with 0 slips recorded so far. Before wrapping up, save any verified gotcha (--fix), decision (--rationale), benchmark/hardware fact, setup pattern, or user preference into an existing domain (${topDomains}) or a clean new kebab-case domain${projHint}.`
              );
            }
          }
        }

        if (stateMutated && hasCatalog) {
          state[sessionId] = {
            baselineRevisions: prev.baselineRevisions,
            lastNudgedInvocation: prev.lastNudgedInvocation,
            lastPromptHash: prev.lastPromptHash,
            injectedSlips: [...injectedSet].slice(-MAX_INJECTED_PER_SESSION),
            updatedAt: Date.now(),
          };
          writeHookState(paths.runtimeDir, state);
        }

        if (messageBlocks.length === 0) {
          return {};
        }

        const combinedText = messageBlocks.join('\n\n');
        if (isClaudeCode) {
          return {
            hookSpecificOutput: {
              hookEventName: 'UserPromptSubmit',
              additionalContext: combinedText,
            },
          };
        }

        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: combinedText,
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
