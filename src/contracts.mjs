import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

export const VERSION = '0.4.1';
export const STORE_FORMAT = '2.0';
export const DEFAULT_UI_PORT = 4377;
export const DEFAULT_MEMORY_LANGUAGE = 'en';

export const VALID_KINDS = Object.freeze([
  'fact',
  'gotcha',
  'decision',
  'preference',
  'pattern',
  'wisdom',
]);

export const VALID_STATES = Object.freeze([
  'active',
  'superseded',
  'archived',
]);

export const VALID_VAULT_MODES = Object.freeze([
  'read-write',
  'on-demand',
  'write-only',
]);

export const VALID_ENCRYPTION_TIERS = Object.freeze([
  'open',
  'gated',
  'encrypted',
]);

export const VALID_EDGE_KINDS = Object.freeze([
  'supersedes',
  'relates_to',
  'derived_from',
  'contradicts',
  'blocks',
]);

export const VALID_PROFILE_FIELDS = Object.freeze([
  'name',
  'role',
  'routine',
  'focus',
  'email',
  'age',
  'timezone',
  'location',
  'handles',
  'languages',
  'hardware',
]);

export const VALID_ADAPTERS = Object.freeze([
  'native-jsonl',
  'obsidian',
  'opencode',
  'antigravity',
  'claude-memory',
  'codex',
  'cursor',
  'mcp-memory',
]);

export const FORBIDDEN_PASSWORD_FLAGS = Object.freeze([
  'password',
  'passphrase',
  'vault-password',
  'secret-key',
  'master-password',
]);

export const HOBBY_FILTER_TOKENS = Object.freeze([
  'sillytavern',
  'charcard',
  'character_card_v2',
  'tavernai',
  'roleplay-card',
  'waifu-card',
]);

export class SlipdexError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ status?: number, exitCode?: number, detail?: string, errors?: Array<{pointer: string, detail: string}>, hint?: string }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'SlipdexError';
    this.code = code;
    this.status = opts.status ?? 400;
    this.exitCode = opts.exitCode ?? 1;
    this.detail = opts.detail ?? message;
    this.errors = opts.errors ?? undefined;
    this.hint = opts.hint ?? undefined;
  }

  toProblemDetails(instance = '/api/v1', traceId = crypto.randomUUID()) {
    const payload = {
      type: `https://slipdex.local/problems/${this.code.toLowerCase().replace(/_/g, '-')}`,
      title: this.code,
      status: this.status,
      detail: this.detail,
      instance,
      trace_id: traceId,
    };
    if (Array.isArray(this.errors) && this.errors.length > 0) {
      payload.errors = this.errors;
    }
    if (this.hint) {
      payload.hint = this.hint;
    }
    return payload;
  }
}

const TURKISH_CHAR_MAP = {
  ğ: 'g',
  Ğ: 'g',
  ü: 'u',
  Ü: 'u',
  ş: 's',
  Ş: 's',
  ı: 'i',
  İ: 'i',
  ö: 'o',
  Ö: 'o',
  ç: 'c',
  Ç: 'c',
  â: 'a',
  Â: 'a',
  î: 'i',
  Î: 'i',
  û: 'u',
  Û: 'u',
};

/**
 * Dual-index Turkish & diacritic folding for FTS5 recall parity.
 * @param {string} input
 * @returns {string}
 */
export function foldTurkish(input) {
  if (!input) return '';
  let out = '';
  for (const ch of String(input)) {
    out += TURKISH_CHAR_MAP[ch] ?? ch;
  }
  return out
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Split tags robustly across PowerShell space-flattened strings, commas, and semicolons.
 * @param {string | string[] | undefined | null} raw
 * @returns {string[]}
 */
export function normalizeTags(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [String(raw)];
  const set = new Set();
  for (const item of items) {
    for (const part of String(item).split(/[\s,;]+/)) {
      const cleaned = part
        .trim()
        .toLowerCase()
        .replace(/^#+/, '')
        .replace(/[^a-z0-9._:/-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (cleaned && cleaned.length <= 48) {
        set.add(cleaned);
      }
    }
  }
  return [...set].slice(0, 24);
}

/**
 * Normalize file list without touching network shares.
 * @param {string | string[] | undefined | null} raw
 * @returns {string[]}
 */
export function normalizeFiles(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(/[,;]+/);
  const set = new Set();
  for (const item of items) {
    const cleaned = String(item).trim().replace(/\\/g, '/');
    if (!cleaned) continue;
    if (cleaned.startsWith('//') || /^\\\\/.test(String(item).trim())) continue;
    set.add(cleaned.slice(0, 200));
  }
  return [...set].slice(0, 32);
}

/**
 * Canonicalize a project name or filesystem path into a clean project slug.
 * Example: "C:\\token-pulse" -> "token-pulse", "global" -> "global".
 * @param {string | undefined | null} raw
 * @returns {string}
 */
export function slugifyProject(raw) {
  if (!raw) return 'global';
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed.toLowerCase() === 'global' || trimmed.toLowerCase() === 'engineering') {
    return 'global';
  }
  const stripped = trimmed.replace(/^project:/i, '').replace(/[\\/]+$/, '');
  const base = stripped.includes('/') || stripped.includes('\\')
    ? stripped.split(/[\\/]/).filter(Boolean).pop() || stripped
    : stripped;
  const slug = foldTurkish(base)
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug || /^[a-z]$/i.test(slug)) {
    throw new SlipdexError('INVALID_PROJECT_SLUG', `Invalid project identifier: "${trimmed}"`, {
      status: 422,
      exitCode: 2,
    });
  }
  return slug.slice(0, 64);
}

/**
 * Normalize vault name.
 * @param {string | undefined | null} raw
 * @returns {string}
 */
export function normalizeVaultName(raw) {
  if (!raw) return 'engineering';
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed || trimmed === 'global') return 'engineering';
  if (trimmed.startsWith('project:')) {
    const slug = slugifyProject(trimmed.slice('project:'.length));
    return slug === 'global' ? 'engineering' : `project:${slug}`;
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(trimmed)) {
    throw new SlipdexError('INVALID_VAULT_NAME', `Invalid vault name: "${raw}"`, {
      status: 422,
      exitCode: 2,
    });
  }
  return trimmed;
}

/**
 * Resolve cross-platform Slipdex data root without touching ~/.gemini/config/vault.
 * @param {{ dataDir?: string, dbPath?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ dataRoot: string, vaultsDir: string, packsDir: string, profileDir: string, sealedDir: string, handoffsDir: string, backupsDir: string, runtimeDir: string, catalogPath: string, configPath: string }}
 */
export function resolveDataPaths(opts = {}) {
  const env = opts.env || process.env;
  let root = opts.dataDir || env.SLIPDEX_HOME || '';
  if (!root && opts.dbPath) {
    const resolvedDb = path.resolve(opts.dbPath);
    root = resolvedDb.endsWith('.db') || resolvedDb.endsWith('.sqlite')
      ? path.join(path.dirname(resolvedDb), path.basename(resolvedDb, path.extname(resolvedDb)) + '-slipdex')
      : resolvedDb;
  }
  if (!root) {
    if (process.platform === 'win32') {
      const base = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      root = path.join(base, 'slipdex');
    } else if (process.platform === 'darwin') {
      const base = env.XDG_DATA_HOME || path.join(os.homedir(), 'Library', 'Application Support');
      root = path.join(base, 'slipdex');
    } else {
      const base = env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
      root = path.join(base, 'slipdex');
    }
  }
  const dataRoot = path.resolve(root);
  return {
    dataRoot,
    vaultsDir: path.join(dataRoot, 'vaults'),
    packsDir: path.join(dataRoot, 'packs'),
    profileDir: path.join(dataRoot, 'profile'),
    sealedDir: path.join(dataRoot, 'sealed'),
    handoffsDir: path.join(dataRoot, 'handoffs'),
    backupsDir: path.join(dataRoot, 'backups'),
    runtimeDir: path.join(dataRoot, 'runtime'),
    catalogPath: path.join(dataRoot, 'catalog.db'),
    configPath: path.join(dataRoot, 'config.json'),
  };
}

/**
 * Normalize memory storage language ('en' default, 'native', or BCP-47 language tag like 'tr', 'de', 'pt-br').
 * @param {string | undefined | null} raw
 * @returns {string}
 */
export function normalizeMemoryLanguage(raw) {
  if (raw === undefined || raw === null) return DEFAULT_MEMORY_LANGUAGE;
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed || trimmed === 'en' || trimmed === 'english' || trimmed === 'default') {
    return 'en';
  }
  if (trimmed === 'native' || trimmed === 'user' || trimmed === 'auto') {
    return 'native';
  }
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(trimmed)) {
    return trimmed;
  }
  throw new SlipdexError(
    'INVALID_MEMORY_LANGUAGE',
    `Invalid memory language "${raw}". Expected "en", "native", or an ISO language code such as "tr", "de", "es", or "ja".`,
    { status: 422, exitCode: 2 }
  );
}

/**
 * Read persisted Slipdex configuration without creating directories on disk.
 * @param {{ dataDir?: string, dbPath?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ memoryLanguage: string, configPath: string }}
 */
export function readSlipdexConfig(opts = {}) {
  const paths = resolveDataPaths(opts);
  try {
    if (!fs.existsSync(paths.configPath)) {
      return { memoryLanguage: DEFAULT_MEMORY_LANGUAGE, configPath: paths.configPath };
    }
    const stat = fs.lstatSync(paths.configPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return { memoryLanguage: DEFAULT_MEMORY_LANGUAGE, configPath: paths.configPath };
    }
    const parsed = JSON.parse(fs.readFileSync(paths.configPath, 'utf8'));
    const memoryLanguage = normalizeMemoryLanguage(parsed?.memoryLanguage);
    return { memoryLanguage, configPath: paths.configPath };
  } catch {
    return { memoryLanguage: DEFAULT_MEMORY_LANGUAGE, configPath: paths.configPath };
  }
}

/**
 * Persist Slipdex configuration atomically inside the confined dataRoot.
 * @param {{ memoryLanguage?: string }} patch
 * @param {{ dataDir?: string, dbPath?: string, env?: NodeJS.ProcessEnv, dryRun?: boolean, offTheRecord?: boolean }} [opts]
 * @returns {{ memoryLanguage: string, configPath: string, changed: boolean, dryRun: boolean }}
 */
export function writeSlipdexConfig(patch = {}, opts = {}) {
  if (opts.offTheRecord) {
    throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Configuration writes are blocked while off-the-record is active.', {
      status: 403,
      exitCode: 1,
    });
  }
  const paths = resolveDataPaths(opts);
  if (/^[\\/]{2}/.test(paths.dataRoot)) {
    throw new SlipdexError('INVALID_PATH', 'Refusing to write config to a network UNC path.', {
      status: 422,
      exitCode: 2,
    });
  }
  const current = readSlipdexConfig(opts);
  const nextMemoryLanguage = patch.memoryLanguage !== undefined
    ? normalizeMemoryLanguage(patch.memoryLanguage)
    : current.memoryLanguage;
  const payloadObj = {
    memoryLanguage: nextMemoryLanguage,
  };
  const nextRaw = `${JSON.stringify(payloadObj, null, 2)}\n`;

  if (opts.dryRun) {
    const existingRaw = fs.existsSync(paths.configPath) ? fs.readFileSync(paths.configPath, 'utf8') : null;
    return {
      memoryLanguage: nextMemoryLanguage,
      configPath: paths.configPath,
      changed: existingRaw !== nextRaw,
      dryRun: true,
    };
  }

  fs.mkdirSync(paths.dataRoot, { recursive: true, mode: 0o700 });
  const realRoot = fs.realpathSync(paths.dataRoot);
  const target = path.resolve(realRoot, 'config.json');
  const tmp = path.resolve(realRoot, `.slipdex-config-${process.pid}-${crypto.randomUUID()}.tmp`);
  if (!target.startsWith(realRoot + path.sep) || !tmp.startsWith(realRoot + path.sep)) {
    throw new SlipdexError('INVALID_PATH', 'Config path escaped dataRoot confinement.', {
      status: 422,
      exitCode: 2,
    });
  }
  if (fs.existsSync(target)) {
    const st = fs.lstatSync(target);
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new SlipdexError('INVALID_PATH', 'Refusing to overwrite non-regular config.json.', {
        status: 422,
        exitCode: 2,
      });
    }
    const existingRaw = fs.readFileSync(target, 'utf8');
    if (existingRaw === nextRaw) {
      return { memoryLanguage: nextMemoryLanguage, configPath: target, changed: false, dryRun: false };
    }
  }
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, nextRaw, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { memoryLanguage: nextMemoryLanguage, configPath: target, changed: true, dryRun: false };
}

/**
 * Passive zero-flag provenance capture across Antigravity, Claude Code, Codex, and OpenCode.
 * @param {{ env?: NodeJS.ProcessEnv, actor?: 'agent'|'human'|'legacy'|'import', sessionId?: string, harness?: string, turn?: string, externalRef?: string }} [opts]
 */
export function detectProvenance(opts = {}) {
  const env = opts.env || process.env;
  const actor = opts.actor || 'agent';
  if (actor === 'legacy' || actor === 'import') {
    return {
      sourceActor: actor,
      sourceSessionId: opts.sessionId || null,
      sourceHarness: opts.harness || null,
      sourceTurn: opts.turn != null ? String(opts.turn) : null,
      externalRef: opts.externalRef || null,
    };
  }
  let harness = opts.harness || '';
  let sessionId = opts.sessionId || '';
  let externalRef = opts.externalRef || null;

  if (!sessionId && env.ANTIGRAVITY_CONVERSATION_ID) {
    sessionId = env.ANTIGRAVITY_CONVERSATION_ID;
    harness = harness || 'antigravity';
    externalRef = externalRef || env.ANTIGRAVITY_TRAJECTORY_ID || null;
  } else if (!sessionId && env.CLAUDE_SESSION_ID) {
    sessionId = env.CLAUDE_SESSION_ID;
    harness = harness || 'claude-code';
  } else if (!sessionId && env.CODEX_THREAD_ID) {
    sessionId = env.CODEX_THREAD_ID;
    harness = harness || 'codex';
  } else if (!sessionId && env.OPENCODE_SESSION_ID) {
    sessionId = env.OPENCODE_SESSION_ID;
    harness = harness || 'opencode';
  } else if (!sessionId && env.SLIPDEX_SESSION_ID) {
    sessionId = env.SLIPDEX_SESSION_ID;
    harness = harness || (actor === 'human' ? 'web-ui' : 'cli');
  }

  if (!sessionId) {
    sessionId = `local-${actor}-${process.pid}`;
  }
  if (!harness) {
    harness = actor === 'human' ? 'web-ui' : 'cli';
  }
  const turn = opts.turn != null ? String(opts.turn) : (env.SLIPDEX_TURN ? String(env.SLIPDEX_TURN) : null);

  return {
    sourceActor: actor,
    sourceSessionId: String(sessionId).slice(0, 128),
    sourceHarness: String(harness).slice(0, 48),
    sourceTurn: turn ? turn.slice(0, 32) : null,
    externalRef: externalRef ? String(externalRef).slice(0, 160) : null,
  };
}

/**
 * Detect whether the current process is executing inside an AI coding agent harness.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isAgentHarnessEnv(env = process.env) {
  return Boolean(
    env.ANTIGRAVITY_CONVERSATION_ID ||
    env.ANTIGRAVITY_TRAJECTORY_ID ||
    env.CLAUDE_SESSION_ID ||
    env.CODEX_THREAD_ID ||
    env.OPENCODE_SESSION_ID ||
    env.SLIPDEX_AGENT_MODE === '1'
  );
}

export const SECRET_PATTERNS = Object.freeze([
  { id: 'openai-key', re: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'github-pat', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{24,}\b|\bgithub_pat_[A-Za-z0-9_]{24,}\b/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{32,}\b/g },
  { id: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/g },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'stripe-secret', re: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/g },
  { id: 'private-key-pem', re: /-----BEGIN ((?:ENCRYPTED |RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g },
  { id: 'jwt-bearer', re: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{16,}\b/g },
]);

/**
 * Fingerprint secret matches without ever echoing raw secret text.
 * @param {string} text
 * @returns {Array<{ rule: string, sha256Prefix: string, length: number }>}
 */
export function findSecretFingerprints(text) {
  if (!text) return [];
  const hits = [];
  for (const { id, re } of SECRET_PATTERNS) {
    const matcher = new RegExp(re.source, re.flags);
    let m;
    while ((m = matcher.exec(String(text))) !== null) {
      const raw = m[0];
      const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
      hits.push({ rule: id, sha256Prefix: digest, length: raw.length });
    }
  }
  return hits;
}

/**
 * Replace any secret token in arbitrary text with a safe SHA-256 fingerprint marker.
 * @param {string} text
 * @returns {string}
 */
export function redactSecrets(text) {
  if (!text) return '';
  let out = String(text);
  for (const { id, re } of SECRET_PATTERNS) {
    const matcher = new RegExp(re.source, re.flags);
    out = out.replace(matcher, (raw) => {
      const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 10);
      return `[REDACTED:${id}:sha256=${digest}]`;
    });
  }
  return out;
}

/**
 * Recursively redact secrets on string leaves before JSON serialization so redaction never crosses JSON delimiters.
 * @param {any} value
 * @returns {any}
 */
export function redactValueDeep(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactValueDeep(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = redactValueDeep(v);
    }
    return out;
  }
  return value;
}

/**
 * Compute deterministic SHA-256 content hash for active slip deduplication within a single vault.
 * @param {{ kind: string, domain: string, text: string }} item
 * @returns {string}
 */
export function computeSlipHash({ kind, domain, text }) {
  const canonical = `${String(kind || 'fact').trim().toLowerCase()}|${String(domain || 'general').trim().toLowerCase()}|${String(text || '').trim().replace(/\s+/g, ' ')}`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Estimate token count conservatively (~4 chars/token).
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 4);
}

/**
 * Confine candidate file path inside workspaceRoot without probing UNC shares.
 * @param {string} candidatePath
 * @param {string} workspaceRoot
 * @returns {string | null}
 */
export function resolveConfinedWorkspaceFile(candidatePath, workspaceRoot) {
  if (!candidatePath || !workspaceRoot) return null;
  const raw = String(candidatePath).trim();
  if (!raw || raw.startsWith('\\\\') || raw.startsWith('//')) return null;
  let cleaned = raw;
  if (cleaned.startsWith('file://')) {
    try {
      const u = new URL(cleaned);
      if (u.hostname && u.hostname !== 'localhost') return null;
      cleaned = decodeURIComponent(u.pathname);
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(cleaned)) {
        cleaned = cleaned.slice(1);
      }
    } catch {
      return null;
    }
  }
  cleaned = cleaned.replace(/#L\d+(?:-L?\d+)?$/i, '');
  let realBase;
  try {
    realBase = fs.realpathSync(workspaceRoot);
  } catch {
    return null;
  }
  const absTarget = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(realBase, cleaned);
  const rel = path.relative(realBase, absTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    const realTarget = fs.realpathSync(absTarget);
    if (realTarget === realBase || realTarget.startsWith(realBase + path.sep)) {
      return realTarget;
    }
    return null;
  } catch {
    return null;
  }
}
