import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  SlipdexError,
  VALID_KINDS,
  computeSlipHash,
  estimateTokens,
  findSecretFingerprints,
  normalizeFiles,
  normalizeTags,
  normalizeVaultName,
  redactSecrets,
  slugifyProject,
} from './contracts.mjs';
import { classifyIngest, synthesizeTitle } from './classifier.mjs';
import { listSessionCandidates, loadSessionForHarvest } from './sessions.mjs';

const VALID_HARNESS_FILTERS = new Set(['all', 'antigravity', 'codex', 'claude-code', 'claude', 'opencode', 'custom']);
const SYSTEM_SKIP_FOLDERS = new Set([
  'src', 'lib', 'bin', 'app', 'pages', 'components', 'public', 'tests', 'test', 'spec', 'specs',
  'dist', 'build', 'scripts', 'docs', 'config', 'users', 'home', 'var', 'tmp', 'temp', 'etc',
  'opt', 'mnt', 'c:', 'd:', 'e:', 'desktop', 'documents', 'downloads', 'onedrive', 'repos',
  'projects', 'workspace', 'workspaces', 'packages', 'apps', 'services', 'modules',
]);

function parseSinceCutoffMs(sinceRaw) {
  if (sinceRaw === undefined || sinceRaw === null || sinceRaw === '') return null;
  const s = String(sinceRaw).trim();
  const rel = s.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|min|h|hr|d|w)$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const mult = unit === 'ms'
      ? 1
      : unit === 's'
        ? 1000
        : (unit === 'm' || unit === 'min')
          ? 60_000
          : (unit === 'h' || unit === 'hr')
            ? 3_600_000
            : unit === 'w'
              ? 7 * 86_400_000
              : 86_400_000;
    return Date.now() - Math.round(n * mult);
  }
  const parsed = Date.parse(s);
  if (Number.isNaN(parsed)) {
    throw new SlipdexError(
      'INVALID_SINCE',
      `Invalid --since value "${sinceRaw}" (expected relative duration like 7d/30d or ISO timestamp)`,
      { status: 422, exitCode: 2 }
    );
  }
  return parsed;
}

function collectAlreadyHarvestedProvenance(store, ctx) {
  const harvestedKeys = new Set();
  if (!store) return harvestedKeys;
  const vaults = store.listVaults({ includeSealed: false, sessionContext: ctx }) || [];
  for (const v of vaults) {
    if (v.name === 'sealed-journal' || v.name === 'personal-profile' || v.mode === 'write-only' || v.locked) {
      continue;
    }
    for (const state of ['active', 'superseded', 'archived']) {
      let cursor = 0;
      do {
        let page;
        try {
          page = store.listSlips({ vault: v.name, state, limit: 100, cursor, ctx });
        } catch (err) {
          if (err instanceof SlipdexError) break;
          throw err;
        }
        for (const slip of page.items || []) {
          const origins = slip.origins ?? (slip.origin ? [slip.origin] : []);
          for (const origin of origins) {
            if (origin?.sourceSessionId && origin?.sourceTurn != null && String(origin.sourceTurn) !== '') {
              harvestedKeys.add(`${origin.sourceSessionId}:${origin.sourceTurn}`);
            }
          }
        }
        if (page.nextCursor === null || page.nextCursor === undefined || page.nextCursor === cursor) {
          break;
        }
        cursor = page.nextCursor;
      } while (cursor != null);
    }
  }
  return harvestedKeys;
}

function inferProjectSlug(segment) {
  try {
    return slugifyProject(segment);
  } catch (error) {
    if (error instanceof SlipdexError && error.code === 'INVALID_PROJECT_SLUG') return null;
    throw error;
  }
}

function inferDomainFromSignal(text, files = []) {
  const sample = `${text || ''} ${(files || []).join(' ')}`.toLowerCase();
  if (/\b(?:sqlite|fts5|wal|postgres|postgresql|prisma|drizzle|sql|migration|foreign\s+key|schema|query)\b/.test(sample)) {
    return 'database';
  }
  if (/\b(?:csp|cors|csrf|xss|ssrf|secret|auth|token|jwt|passphrase|aead|chacha20|x25519|hmac|timingsafeequal|security)\b/.test(sample)) {
    return 'security';
  }
  if (/\b(?:oklch|css|tailwind|canvas|svg|dom|aria|viewport|button|dialog|theme|frontend|ui)\b|\.(?:css|html|tsx|jsx)\b/.test(sample)) {
    return 'frontend';
  }
  if (/\b(?:test|assert|mutation|regression|fixture|benchmark)\b|\.test\./.test(sample)) {
    return 'testing';
  }
  if (/\b(?:http|api|endpoint|webhook|server|daemon|rfc\s*9457|idempotency|mcp|cli|process)\b/.test(sample)) {
    return 'backend';
  }
  return 'general';
}

function inferTagsFromSignal(kind, domain, text, files = []) {
  const found = [domain !== 'general' ? domain : null, 'harvested'].filter(Boolean);
  const lower = `${text || ''} ${(files || []).join(' ')}`.toLowerCase();
  const candidates = [
    'sqlite', 'wal', 'fts5', 'postgres', 'prisma', 'drizzle', 'mcp', 'security',
    'csp', 'cors', 'rfc9457', 'auth', 'oklch', 'canvas', 'cli', 'powershell', 'git',
  ];
  for (const tok of candidates) {
    if (lower.includes(tok)) found.push(tok);
  }
  if (kind === 'gotcha') found.push('bugfix');
  return normalizeTags(found).slice(0, 8);
}

/**
 * Infer `project:<slug>` vault from common workspace path prefix in `filesTouched`,
 * falling back to explicit `--vault` / `--project` or `'engineering'`.
 */
export function inferHarvestVault({ explicitVault, explicitProject, filesTouched = [] } = {}) {
  if (explicitVault) {
    return normalizeVaultName(explicitVault);
  }
  if (explicitProject) {
    const slug = slugifyProject(explicitProject);
    return slug === 'global' ? 'engineering' : `project:${slug}`;
  }

  const counts = new Map();
  for (const rawFile of filesTouched) {
    const norm = String(rawFile || '').trim().replace(/\\/g, '/');
    if (!norm) continue;
    const segments = norm.split('/').filter(Boolean);
    if (segments.length < 2) continue;

    // Inspect directory segments (excluding the leaf filename) for a concrete repo/workspace folder
    const dirSegments = segments.slice(0, -1);
    let candidateRepo = null;
    for (let i = 0; i < dirSegments.length; i += 1) {
      const seg = dirSegments[i];
      const low = seg.toLowerCase();
      if (/^[a-z]:$/i.test(seg) || seg.startsWith('.')) continue;
      if (SYSTEM_SKIP_FOLDERS.has(low)) {
        // When following /Users/<user>/... or /repos/<slug>/..., skip the username right after Users/home
        if ((low === 'users' || low === 'home') && i + 1 < dirSegments.length) {
          i += 1;
        }
        continue;
      }
      candidateRepo = seg;
      break;
    }

    if (candidateRepo && candidateRepo.length >= 2) {
      const slug = inferProjectSlug(candidateRepo);
      if (slug && slug !== 'global') {
        counts.set(slug, (counts.get(slug) || 0) + 1);
      }
    }
  }

  if (counts.size === 0) return 'engineering';
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return `project:${sorted[0][0]}`;
}

function cleanProseLine(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const CHATTER_REJECT_RE = /^(?:ok|okay|thanks|thank you|yes|no|sure|proceed|continue|looks good|lgtm|run tests|got it|tamam|devam|evet|teşekkürler|harika|anladım)[.!?\s]*$/i;
const NEVER_MIND_RE = /\bnever\s+mind\b/i;

function extractPreferenceFromTurn(turn) {
  if (turn.role !== 'user') return null;
  const raw = String(turn.text || '').trim();
  if (raw.length < 25 || CHATTER_REJECT_RE.test(raw) || NEVER_MIND_RE.test(raw)) return null;

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s>*\-•\d.)]+/, '').trim())
    .filter((l) => l.length >= 25 && l.length <= 600);

  for (const line of lines) {
    if (line.endsWith('?') && !/\b(?:always|never|kural|bundan sonra)\b/i.test(line)) continue;
    const isExplicitRule =
      /^(?:please\s+)?(?:from now on[,:\s]+|rule\s*:\s*|workflow rule\s*:\s*|convention\s*:\s*)?(?:always\s+|never\s+|prefer\s+|do not\s+|don't\s+|avoid\s+)/i.test(line) ||
      /\b(?:from now on[,:\s]+(?:always|never|use|prefer)|bundan sonra\s+.{10,}|kural\s*:\s*.{10,}|her zaman\s+.{10,}|asla\s+.{10,})/i.test(line);

    if (!isExplicitRule) continue;
    // Skip transient one-off conversational commands like "Please read file..." or "Do not stop until..."
    if (/^(?:please\s+)?(?:do not|don't)\s+(?:forget to|hesitate|worry)/i.test(line)) continue;

    return {
      kind: 'preference',
      text: line,
      fix: '',
      rationale: '',
    };
  }
  return null;
}

function extractGotchaFromTurn(turn) {
  if (turn.role !== 'assistant') return null;
  const raw = String(turn.text || '').trim();
  if (raw.length < 30) return null;

  const structuredBug = raw.match(
    /(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*)?(?:root\s*cause|bug|gotcha|issue|kök\s*neden|sorun)(?:\*\*)?\s*:\s*([^\n]{15,500})[\s\S]{0,300}?(?:^|\n|\.\s+)\s*(?:[-*]\s*)?(?:\*\*)?(?:fix|remediation|solution|resolved\s+by|çözüm)(?:\*\*)?\s*:\s*([^\n]{10,500})/i
  );
  if (structuredBug) {
    const causeText = cleanProseLine(structuredBug[1]);
    const fixText = cleanProseLine(structuredBug[2]);
    if (causeText.length >= 25 && fixText.length >= 8) {
      return {
        kind: 'gotcha',
        text: causeText,
        fix: fixText,
        rationale: '',
      };
    }
  }

  const proseBug = raw.match(
    /((?:the\s+)?(?:root\s+cause|bug|crash|failure|race\s+condition|regression)\s+(?:was|is|happened\s+because|occurred\s+because)[^.\n]{15,320}\.)\s*(?:(?:fixed|resolved|prevented|mitigated)\s+(?:by|via|with)\s+([^.\n]{10,320}\.?)|(?:fix\s*:\s*([^.\n]{10,320}\.?)))/i
  );
  if (proseBug) {
    const causeText = cleanProseLine(proseBug[1]);
    const fixText = cleanProseLine(proseBug[2] || proseBug[3] || '');
    if (causeText.length >= 25) {
      return {
        kind: 'gotcha',
        text: causeText,
        fix: fixText,
        rationale: '',
      };
    }
  }

  return null;
}

function extractDecisionFromTurn(turn) {
  if (turn.role !== 'assistant' && turn.role !== 'user') return null;
  const raw = String(turn.text || '').trim();
  if (raw.length < 30) return null;

  const structuredDec = raw.match(
    /(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*)?(?:decision|architectural\s+decision|architecture|karar|mimari\s+karar)(?:\*\*)?\s*:\s*([^\n]{15,500})(?:[\s\S]{0,260}?(?:^|\n|\.\s+)\s*(?:[-*]\s*)?(?:\*\*)?(?:rationale|why|reason|trade-?off|nedeni|gerekçe)(?:\*\*)?\s*:\s*([^\n]{8,500}))?/i
  );
  if (structuredDec) {
    const decText = cleanProseLine(structuredDec[1]);
    const ratText = cleanProseLine(structuredDec[2] || '');
    if (decText.length >= 25) {
      return {
        kind: 'decision',
        text: decText,
        fix: '',
        rationale: ratText,
      };
    }
  }

  const proseDec = raw.match(
    /\b((?:we\s+)?(?:decided\s+to\s+use|chose\s+[^\n.]{3,80}\s+over\s+[^\n.]{3,80}|switched\s+architecture\s+to\s+[^\n.]{5,120})[^.\n]{0,220}?)(?:\s+because\s+([^.\n]{10,260}))?(?:[.!\n]|$)/i
  );
  if (proseDec) {
    const decText = cleanProseLine(proseDec[1]);
    const ratText = cleanProseLine(proseDec[2] || '');
    if (decText.length >= 25) {
      return {
        kind: 'decision',
        text: decText,
        fix: '',
        rationale: ratText,
      };
    }
  }

  return null;
}

function scrubCandidateSecrets(candidate) {
  let secretsFound = 0;
  const scrubField = (val) => {
    const raw = String(val || '');
    if (!raw) return '';
    const hits = findSecretFingerprints(raw);
    secretsFound += hits.length;
    return hits.length > 0 ? redactSecrets(raw) : raw;
  };

  const title = scrubField(candidate.title);
  const text = scrubField(candidate.text);
  const fix = scrubField(candidate.fix);
  const rationale = scrubField(candidate.rationale);
  const files = normalizeFiles(candidate.files || []).map((f) => scrubField(f));

  return {
    cleaned: {
      ...candidate,
      title: synthesizeTitle(text, title),
      text,
      fix,
      rationale,
      files,
    },
    secretsRedacted: secretsFound,
  };
}

function loadMatchingSessions({ customDirs = [], harnessFilter, since, limit = 30, includeHostDirs }) {
  const normHarness = harnessFilter ? String(harnessFilter).trim().toLowerCase() : 'all';
  if (!VALID_HARNESS_FILTERS.has(normHarness)) {
    throw new SlipdexError(
      'INVALID_HARNESS',
      `Unsupported --harness "${harnessFilter}" (expected all, antigravity, codex, claude-code, or opencode)`,
      { status: 422, exitCode: 2 }
    );
  }
  const cutoffMs = parseSinceCutoffMs(since);
  const safeLimit = Math.max(1, Math.min(250, Math.trunc(Number(limit) || 30)));
  const effectiveIncludeHost = includeHostDirs !== undefined ? Boolean(includeHostDirs) : customDirs.length === 0;

  const candidates = listSessionCandidates({
    customDirs,
    harnessFilter: normHarness,
    includeHostDirs: effectiveIncludeHost,
  });

  const loaded = [];
  const effectiveFilter = normHarness === 'all' ? null : (normHarness === 'claude' ? 'claude-code' : normHarness);

  for (const item of candidates) {
    if (loaded.length >= safeLimit) break;
    const session = loadSessionForHarvest(item.file, item.harness);
    if (!session.turns || session.turns.length === 0) continue;
    if (effectiveFilter && session.harness !== effectiveFilter) continue;
    if (cutoffMs !== null) {
      const ts = session.updatedAt ? Date.parse(session.updatedAt) : (session.startedAt ? Date.parse(session.startedAt) : item.mtimeMs);
      if (Number.isFinite(ts) && ts < cutoffMs) continue;
    }
    loaded.push(session);
  }

  return loaded;
}

function ensureSafeLocalFile(filePath, label, { mustExist = false } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim() || /^[\\/]{2}/.test(filePath.trim())) {
    throw new SlipdexError('INVALID_HARVEST_PATH', `${label} must be a local file path.`, {
      status: 422,
      exitCode: 2,
    });
  }
  const resolved = path.resolve(filePath);
  if (mustExist) {
    if (!fs.existsSync(resolved)) {
      throw new SlipdexError('HARVEST_FILE_NOT_FOUND', `${label} not found: ${resolved}`, {
        status: 404,
        exitCode: 2,
      });
    }
    const st = fs.lstatSync(resolved);
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new SlipdexError('INVALID_HARVEST_PATH', `${label} must be a regular non-symlink file.`, {
        status: 422,
        exitCode: 2,
      });
    }
    return fs.realpathSync(resolved);
  }

  let ancestor = path.dirname(resolved);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const realAncestor = fs.realpathSync(ancestor);
  if (/^[\\/]{2}/.test(realAncestor)) {
    throw new SlipdexError('INVALID_HARVEST_PATH', `UNC paths are forbidden for ${label}.`, {
      status: 422,
      exitCode: 2,
    });
  }
  if (fs.existsSync(resolved)) {
    const st = fs.lstatSync(resolved);
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new SlipdexError('INVALID_HARVEST_PATH', `${label} must be a regular non-symlink file.`, {
        status: 422,
        exitCode: 2,
      });
    }
  }
  return resolved;
}

function atomicWriteUtf8(filePath, content) {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const realDir = fs.realpathSync(dir);
  const safeTarget = path.resolve(realDir, path.basename(resolved));
  const tmp = path.resolve(realDir, `.slipdex-harvest-${crypto.randomUUID()}.tmp`);
  if (!safeTarget.startsWith(realDir + path.sep) || !tmp.startsWith(realDir + path.sep)) {
    throw new SlipdexError('INVALID_HARVEST_PATH', 'Harvest output path escaped directory confinement.', { status: 422, exitCode: 2 });
  }
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, safeTarget);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Mode A: Deterministic 0-LLM-token historical session harvester (`slipdex harvest`).
 */
export function harvestSessions({
  store,
  since,
  limit = 30,
  harness = 'all',
  project,
  vault,
  customDirs = [],
  includeHostDirs,
  dryRun = false,
  ctx = { actor: 'agent', sessionId: 'slipdex-harvest', harness: 'cli' },
} = {}) {
  if (!store) {
    throw new SlipdexError('STORE_REQUIRED', 'harvestSessions requires an initialized Slipdex store.', { status: 500 });
  }
  if (ctx?.offTheRecord && !dryRun) {
    throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Writes are blocked while off-the-record is active', {
      status: 403,
      exitCode: 1,
    });
  }

  const sessions = loadMatchingSessions({
    customDirs,
    harnessFilter: harness,
    since,
    limit,
    includeHostDirs,
  });

  const alreadyHarvested = collectAlreadyHarvestedProvenance(store, ctx);
  const seenHashesInRun = new Set();

  let turnsScanned = 0;
  let skippedAlreadyHarvested = 0;
  let insertedCount = 0;
  let deduplicatedCount = 0;
  let redactedSecretsCount = 0;
  const harvested = [];

  const run = () => {
    for (const session of sessions) {
      const sessionFilesAll = [...new Set(session.turns.flatMap((t) => t.filesTouched || []))];

      for (let idx = 0; idx < session.turns.length; idx += 1) {
        const turnIndex = idx + 1;
        turnsScanned += 1;
        const provKey = `${session.sessionId}:${turnIndex}`;
        if (alreadyHarvested.has(provKey)) {
          skippedAlreadyHarvested += 1;
          continue;
        }

        const turn = session.turns[idx];
        const prevTurn = idx > 0 ? session.turns[idx - 1] : null;
        const combinedFiles = normalizeFiles([
          ...(turn.filesTouched || []),
          ...(prevTurn?.filesTouched || []),
        ]);

        const rawCandidate =
          extractPreferenceFromTurn(turn) ||
          extractGotchaFromTurn(turn) ||
          extractDecisionFromTurn(turn);

        if (!rawCandidate) continue;

        const { cleaned, secretsRedacted } = scrubCandidateSecrets({
          ...rawCandidate,
          files: combinedFiles,
        });
        redactedSecretsCount += secretsRedacted;

        if (cleaned.text.trim().length < 25) continue;

        const targetVault = inferHarvestVault({
          explicitVault: vault,
          explicitProject: project,
          filesTouched: cleaned.files.length > 0 ? cleaned.files : sessionFilesAll,
        });

        const classification = classifyIngest({
          text: cleaned.text,
          title: cleaned.title,
          targetVault,
        });
        if (classification.action === 'reject-mixed' || classification.action === 'route-profile-candidate') {
          continue;
        }

        const domain = inferDomainFromSignal(cleaned.text, cleaned.files);
        const tags = inferTagsFromSignal(cleaned.kind, domain, cleaned.text, cleaned.files);
        const runHash = `${classification.targetVault}|${computeSlipHash({ kind: cleaned.kind, domain, text: cleaned.text })}`;
        if (seenHashesInRun.has(runHash)) {
          deduplicatedCount += 1;
          continue;
        }
        seenHashesInRun.add(runHash);
        alreadyHarvested.add(provKey);

        if (dryRun) {
          harvested.push({
            action: 'preview',
            sessionId: session.sessionId,
            turnIndex,
            harness: session.harness,
            vault: classification.targetVault,
            kind: cleaned.kind,
            domain,
            title: cleaned.title,
            text: cleaned.text,
            fix: cleaned.fix,
            rationale: cleaned.rationale,
            tags,
            files: cleaned.files,
          });
          continue;
        }

        const writeCtx = {
          ...ctx,
          provenanceOverride: {
            sourceSessionId: session.sessionId,
            sourceHarness: session.harness,
            sourceTurn: String(turnIndex),
          },
        };

        const res = store.rememberSlip(
          {
            vault: classification.targetVault,
            kind: cleaned.kind,
            domain,
            title: cleaned.title,
            text: cleaned.text,
            fix: cleaned.fix || undefined,
            rationale: cleaned.rationale || undefined,
            tags,
            files: cleaned.files,
            pinned: cleaned.kind === 'preference',
          },
          writeCtx
        );

        if (res.action === 'inserted') {
          insertedCount += 1;
        } else if (res.action === 'dedup-hit') {
          deduplicatedCount += 1;
        }

        harvested.push({
          action: res.action,
          id: res.slip?.id ?? null,
          sessionId: session.sessionId,
          turnIndex,
          harness: session.harness,
          vault: res.vault,
          kind: cleaned.kind,
          domain,
          title: res.slip?.title || cleaned.title,
          text: cleaned.text,
          fix: cleaned.fix,
          rationale: cleaned.rationale,
          tags,
          files: cleaned.files,
        });
      }
    }
  };
  if (dryRun) run();
  else store.withDeferredPackSync(run, ctx);

  return {
    mode: 'deterministic',
    dryRun: Boolean(dryRun),
    sessionsScanned: sessions.length,
    turnsScanned,
    skippedAlreadyHarvested,
    insertedCount,
    deduplicatedCount,
    redactedSecretsCount,
    harvested,
  };
}

/**
 * Mode B (Step 1): Generate a secret-redacted, token-capped multi-session digest (`--agent-pack <outFile>`)
 * so any active coding agent can distill deep semantic slips in one pass.
 */
export function buildHarvestAgentPack({
  store,
  outPath,
  since,
  limit = 30,
  harness = 'all',
  project,
  vault,
  customDirs = [],
  includeHostDirs,
  tokenBudget = 6000,
  ctx = { actor: 'agent', sessionId: 'slipdex-harvest-pack', harness: 'cli' },
} = {}) {
  const safeOut = ensureSafeLocalFile(outPath, '--agent-pack', { mustExist: false });
  const sessions = loadMatchingSessions({
    customDirs,
    harnessFilter: harness,
    since,
    limit,
    includeHostDirs,
  });
  const alreadyHarvested = collectAlreadyHarvestedProvenance(store, ctx);

  let redactedSecretsCount = 0;
  let skippedAlreadyHarvested = 0;
  let unharvestedTurnsIncluded = 0;
  let sessionsIncluded = 0;

  const headerLines = [
    '# Slipdex Historical Session Distillation Pack',
    '',
    'Distill durable engineering memories from the unharvested session turns below.',
    '',
    '## Extraction Rules',
    '1. Extract ONLY high-signal reusable knowledge (`gotcha`, `decision`, `preference`, `pattern`). Skip routine status chatter and one-off typos.',
    '2. Keep each `text` concise and concrete (minimum 25 characters). Include `fix` on `gotcha` items and `rationale` on `decision` items.',
    '3. Never include secrets, credentials, or personal identity data.',
    '4. Preserve exact `sessionId`, `turnIndex`, and `harness` from the turn header so provenance remains idempotent.',
    '',
    '## Output JSON Schema (`distilled.json`)',
    '```json',
    '[',
    '  {',
    '    "sessionId": "<exact sessionId>",',
    '    "turnIndex": 1,',
    '    "harness": "antigravity",',
    '    "vault": "engineering",',
    '    "kind": "gotcha",',
    '    "domain": "database",',
    '    "title": "Short specific title",',
    '    "text": "Concrete root cause, architectural choice, or workflow preference (min 25 chars).",',
    '    "fix": "Exact remediation for gotchas (or empty string)",',
    '    "rationale": "Why this decision was chosen (or empty string)",',
    '    "tags": ["sqlite", "wal"],',
    '    "files": ["src/driver.mjs"]',
    '  }',
    ']',
    '```',
    '',
    '## Apply Command',
    'Save the JSON array to `distilled.json` and run:',
    '```bash',
    'slipdex harvest --apply-pack distilled.json --json',
    '```',
    '',
    '## Unharvested Session Digest',
  ];

  const sections = [];
  let runningTokens = estimateTokens(headerLines.join('\n'));
  const maxTokens = Math.max(600, Math.min(32_000, Number(tokenBudget) || 6000));

  for (const session of sessions) {
    const turnBlocks = [];
    const sessionFiles = [...new Set(session.turns.flatMap((t) => t.filesTouched || []))];
    const suggestedVault = inferHarvestVault({
      explicitVault: vault,
      explicitProject: project,
      filesTouched: sessionFiles,
    });

    for (let idx = 0; idx < session.turns.length; idx += 1) {
      const turnIndex = idx + 1;
      const provKey = `${session.sessionId}:${turnIndex}`;
      if (alreadyHarvested.has(provKey)) {
        skippedAlreadyHarvested += 1;
        continue;
      }
      const turn = session.turns[idx];
      if (turn.role === 'tool' && (!turn.filesTouched || turn.filesTouched.length === 0)) continue;
      const rawText = String(turn.text || '').trim();
      if (rawText.length < 20) continue;

      const hits = findSecretFingerprints(rawText);
      redactedSecretsCount += hits.length;
      const safeText = redactSecrets(rawText).replace(/\s+/g, ' ').trim().slice(0, 520);
      const safeFiles = normalizeFiles(turn.filesTouched || []).map((f) => redactSecrets(f));
      const filesSuffix = safeFiles.length > 0 ? ` | files: ${safeFiles.join(', ')}` : '';
      turnBlocks.push(`- Turn #${turnIndex} [${turn.role}]${filesSuffix}: ${safeText}`);
    }

    if (turnBlocks.length === 0) continue;

    const sessionBlock = [
      `### Session \`${redactSecrets(session.sessionId)}\` (harness: \`${redactSecrets(session.harness)}\`, suggested vault: \`${suggestedVault}\`)`,
      `Title: ${redactSecrets(session.title || session.sessionId)}`,
      ...turnBlocks,
      '',
    ].join('\n');

    const blockTokens = estimateTokens(sessionBlock);
    if (sections.length > 0 && runningTokens + blockTokens > maxTokens) {
      break;
    }
    sections.push(sessionBlock);
    runningTokens += blockTokens;
    sessionsIncluded += 1;
    unharvestedTurnsIncluded += turnBlocks.length;
  }

  const markdown = [
    ...headerLines,
    ...(sections.length > 0 ? sections : ['No unharvested session turns matched the filter.']),
    '',
  ].join('\n');

  atomicWriteUtf8(safeOut, markdown);

  return {
    mode: 'agent-pack',
    outPath: safeOut,
    sessionsScanned: sessions.length,
    sessionsIncluded,
    unharvestedTurnsIncluded,
    skippedAlreadyHarvested,
    redactedSecretsCount,
    estimatedTokens: estimateTokens(markdown),
    applyCommand: 'slipdex harvest --apply-pack <distilled.json>',
  };
}

/**
 * Mode B (Step 2): Validate and ingest an agent-distilled JSON array (`--apply-pack <inFile>` or `--stdin`).
 */
export function applyHarvestAgentPack({
  store,
  inPath,
  rawJson,
  defaultVault,
  defaultProject,
  dryRun = false,
  ctx = { actor: 'agent', sessionId: 'slipdex-harvest-apply', harness: 'cli' },
} = {}) {
  if (!store) {
    throw new SlipdexError('STORE_REQUIRED', 'applyHarvestAgentPack requires an initialized Slipdex store.', { status: 500 });
  }
  if (ctx?.offTheRecord && !dryRun) {
    throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Writes are blocked while off-the-record is active', {
      status: 403,
      exitCode: 1,
    });
  }

  let jsonSource = rawJson;
  let resolvedPath = null;
  if (jsonSource === undefined || jsonSource === null) {
    resolvedPath = ensureSafeLocalFile(inPath, '--apply-pack', { mustExist: true });
    jsonSource = fs.readFileSync(resolvedPath, 'utf8');
  }

  let parsed;
  try {
    parsed = JSON.parse(String(jsonSource).replace(/^\uFEFF/, ''));
  } catch {
    throw new SlipdexError('INVALID_HARVEST_JSON', 'Malformed JSON in --apply-pack payload.', {
      status: 400,
      exitCode: 2,
    });
  }

  const rawItems = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : null);

  if (!rawItems) {
    throw new SlipdexError(
      'INVALID_HARVEST_PACK',
      'Distilled harvest pack must be a JSON array of slip objects.',
      { status: 422, exitCode: 2 }
    );
  }

  const alreadyHarvested = collectAlreadyHarvestedProvenance(store, ctx);
  let insertedCount = 0;
  let deduplicatedCount = 0;
  let skippedAlreadyHarvested = 0;
  let redactedSecretsCount = 0;
  const results = [];

  const run = () => {
    for (let i = 0; i < rawItems.length; i += 1) {
      const entry = rawItems[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new SlipdexError('INVALID_HARVEST_ITEM', `Item at index ${i} must be an object.`, {
          status: 422,
          exitCode: 2,
        });
      }

      const sessionId = String(entry.sessionId || '').trim();
      const turnIndex = Number(entry.turnIndex);
      const harness = String(entry.harness || 'custom').trim() || 'custom';
      const kind = String(entry.kind || 'fact').trim().toLowerCase();

      if (!sessionId) {
        throw new SlipdexError('INVALID_HARVEST_ITEM', `Item at index ${i} is missing "sessionId".`, {
          status: 422,
          exitCode: 2,
        });
      }
      if (!Number.isInteger(turnIndex) || turnIndex < 1) {
        throw new SlipdexError('INVALID_HARVEST_ITEM', `Item at index ${i} requires integer "turnIndex" >= 1.`, {
          status: 422,
          exitCode: 2,
        });
      }
      if (!VALID_KINDS.includes(kind)) {
        throw new SlipdexError(
          'INVALID_HARVEST_ITEM',
          `Item at index ${i} has unsupported kind "${entry.kind}" (expected ${VALID_KINDS.join(', ')}).`,
          { status: 422, exitCode: 2 }
        );
      }

      const { cleaned, secretsRedacted } = scrubCandidateSecrets({
        title: entry.title,
        text: entry.text,
        fix: entry.fix,
        rationale: entry.rationale,
        files: entry.files,
      });
      redactedSecretsCount += secretsRedacted;

      if (cleaned.text.trim().length < 15) {
        throw new SlipdexError(
          'INVALID_HARVEST_ITEM',
          `Item at index ${i} requires "text" of at least 15 characters.`,
          { status: 422, exitCode: 2 }
        );
      }

      const provKey = `${sessionId}:${turnIndex}`;
      if (alreadyHarvested.has(provKey)) {
        skippedAlreadyHarvested += 1;
        results.push({
          action: 'skipped-already-harvested',
          sessionId,
          turnIndex,
          vault: entry.vault ? normalizeVaultName(entry.vault) : 'engineering',
        });
        continue;
      }

      const targetVault = inferHarvestVault({
        explicitVault: entry.vault || defaultVault,
        explicitProject: defaultProject,
        filesTouched: cleaned.files,
      });
      if (targetVault === 'sealed-journal' || targetVault === 'personal-profile') {
        throw new SlipdexError(
          'VAULT_ACCESS_DENIED',
          `Harvest apply-pack cannot target restricted vault "${targetVault}".`,
          { status: 403, exitCode: 1 }
        );
      }

      const domain = String(entry.domain || inferDomainFromSignal(cleaned.text, cleaned.files)).trim().toLowerCase() || 'general';
      const tags = normalizeTags(entry.tags || inferTagsFromSignal(kind, domain, cleaned.text, cleaned.files));

      if (dryRun) {
        results.push({
          action: 'preview',
          sessionId,
          turnIndex,
          harness,
          vault: targetVault,
          kind,
          domain,
          title: cleaned.title,
          text: cleaned.text,
        });
        continue;
      }

      const writeRes = store.rememberSlip(
        {
          vault: targetVault,
          kind,
          domain,
          title: cleaned.title,
          text: cleaned.text,
          fix: cleaned.fix || undefined,
          rationale: cleaned.rationale || undefined,
          tags,
          files: cleaned.files,
          pinned: kind === 'preference' && Boolean(entry.pinned),
        },
        {
          ...ctx,
          provenanceOverride: {
            sourceSessionId: sessionId,
            sourceHarness: harness,
            sourceTurn: String(turnIndex),
          },
        }
      );

      alreadyHarvested.add(provKey);
      if (writeRes.action === 'inserted') insertedCount += 1;
      else if (writeRes.action === 'dedup-hit') deduplicatedCount += 1;

      results.push({
        action: writeRes.action,
        id: writeRes.slip?.id ?? null,
        sessionId,
        turnIndex,
        harness,
        vault: writeRes.vault,
        kind,
        domain,
        title: writeRes.slip?.title || cleaned.title,
      });
    }
  };
  if (dryRun) run();
  else store.withDeferredPackSync(run, ctx);

  return {
    mode: 'apply-pack',
    sourcePath: resolvedPath,
    dryRun: Boolean(dryRun),
    processedCount: rawItems.length,
    insertedCount,
    deduplicatedCount,
    skippedAlreadyHarvested,
    redactedSecretsCount,
    items: results,
  };
}
