import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  HOBBY_FILTER_TOKENS,
  SlipdexError,
  VALID_KINDS,
  computeSlipHash,
  foldTurkish,
  normalizeFiles,
  normalizeTags,
  resolveDataPaths,
  slugifyProject,
} from './contracts.mjs';
import { onlineBackup, openSqlite, withImmediateTx } from './driver.mjs';
import { synthesizeTitle } from './classifier.mjs';
import {
  CATALOG_CHECKSUM,
  CATALOG_DDL,
  VAULT_CHECKSUM,
  VAULT_DDL,
  ftsIndexText,
  makeVaultId,
} from './store.mjs';
import { createLeaseManager } from './leases.mjs';

const TRADING_RE = /\b(?:midas|bist|borsa|viop|hisse|trading|hermes-quant|trading_memory|portfoy|portföy|spk|temettu|temettü|stop-loss|stop\s+loss)\b/i;

const OPS_DIRECT_RE = /\b(?:browser_hub|vault\s+slot|github-main|proton-main|outlook-main|claude-web|chatgpt-web|gemini-web|kimi-web|glm-web|grok-web|deepseek-web|vsllm-main|social-launch|cookiecount|account\s+credentials?|account\s+handles?|protonmail|outlook\s+account)\b/i;
const OPS_SOCIAL_PLATFORM_RE = /\b(?:reddit|instagram|tiktok|threads)\b/i;
const OPS_ACCOUNT_CONTEXT_RE = /\b(?:account|handle|login|cookie|profile|session|credential|vault|bot|token|password|email|post|reel|karma|signup|2fa)\b/i;
const OPS_DOMAINS = new Set(['accounts', 'ops', 'social', 'credentials', 'browser-hub']);

const HOBBY_RE = /\b(?:sillytavern|tavernai|tavern\s+ai|charcard|character_card_v2|roleplay|st\s+card|rp\s+card|waifu-card)\b/i;

function parseLegacyJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [String(raw)];
  } catch {
    return [String(raw)];
  }
}

function coerceEpochMs(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 1e12 ? Math.trunc(raw * 1000) : Math.trunc(raw);
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) {
    return num < 1e12 ? Math.trunc(num * 1000) : Math.trunc(num);
  }
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeLegacyKind(raw) {
  const lower = String(raw || 'fact').trim().toLowerCase();
  if (lower === 'prefer' || lower === 'pref') return 'preference';
  if (lower === 'rule') return 'pattern';
  return VALID_KINDS.includes(lower) ? lower : 'fact';
}

function normalizeLegacyDomain(raw) {
  const folded = foldTurkish(String(raw || 'general'))
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (folded || 'general').slice(0, 48);
}

function trySlugifyProject(rawProj) {
  try {
    return slugifyProject(rawProj);
  } catch {
    return null;
  }
}

function readLegacyMemoriesPaginated(srcDb) {
  const knownCols = [
    'id', 'kind', 'domain', 'project', 'text', 'fix', 'rationale', 'alternatives',
    'tags', 'files', 'confidence', 'pinned', 'immutable', 'repeat_count',
    'superseded_by', 'hit_count', 'created_at', 'updated_at', 'last_accessed_at',
  ];
  const presentCols = new Set(
    srcDb
      .prepare('PRAGMA table_info(memories)')
      .all()
      .map((c) => c.name)
  );
  const selectCols = knownCols.filter((c) => presentCols.has(c));
  if (!presentCols.has('id') || !presentCols.has('text')) {
    throw new SlipdexError('INVALID_LEGACY_DB', 'Legacy memories table is missing required id/text columns', {
      status: 422,
      exitCode: 1,
    });
  }
  const selectClause = selectCols.join(', ');
  const sql = ['SELECT ', selectClause, ' FROM memories WHERE id > ? ORDER BY id ASC LIMIT 500'].join('');
  const stmt = srcDb.prepare(sql);
  const rows = [];
  let cursor = -1;
  while (true) {
    const batch = stmt.all(cursor);
    if (batch.length === 0) break;
    for (const row of batch) rows.push(row);
    cursor = Number(batch[batch.length - 1].id);
    if (batch.length < 500) break;
  }
  return rows;
}

function buildConnectedComponents(rows) {
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const adj = new Map();
  for (const r of rows) {
    const id = Number(r.id);
    if (!adj.has(id)) adj.set(id, new Set());
    if (r.superseded_by != null) {
      const targetId = Number(r.superseded_by);
      if (byId.has(targetId)) {
        adj.get(id).add(targetId);
        if (!adj.has(targetId)) adj.set(targetId, new Set());
        adj.get(targetId).add(id);
      }
    }
  }

  const visited = new Set();
  const components = [];
  for (const r of rows) {
    const startId = Number(r.id);
    if (visited.has(startId)) continue;
    const queue = [startId];
    visited.add(startId);
    const comp = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      comp.push(byId.get(cur));
      for (const nxt of adj.get(cur) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    comp.sort((a, b) => Number(a.id) - Number(b.id));
    components.push(comp);
  }
  return components;
}

function classifyComponent(component) {
  let combinedRaw = '';
  let combinedFolded = '';
  const domains = new Set();
  const projects = [];

  for (const row of component) {
    const tags = normalizeTags(parseLegacyJsonArray(row.tags));
    const piece = [row.text, row.fix, row.rationale, row.alternatives, row.domain, row.project, tags.join(' ')]
      .filter(Boolean)
      .join(' ');
    combinedRaw += ` ${piece}`;
    combinedFolded += ` ${foldTurkish(piece)}`;
    domains.add(normalizeLegacyDomain(row.domain));
    if (row.project && String(row.project).trim().toLowerCase() !== 'global') {
      projects.push(String(row.project).trim());
    }
  }

  if (TRADING_RE.test(combinedRaw) || TRADING_RE.test(combinedFolded)) {
    return { name: 'trading', mode: 'on-demand', encryptionTier: 'gated' };
  }

  const hasOpsDomain = [...domains].some((d) => OPS_DOMAINS.has(d));
  const hasOpsDirect = OPS_DIRECT_RE.test(combinedRaw) || OPS_DIRECT_RE.test(combinedFolded);
  const hasOpsSocial =
    (OPS_SOCIAL_PLATFORM_RE.test(combinedRaw) || OPS_SOCIAL_PLATFORM_RE.test(combinedFolded)) &&
    (OPS_ACCOUNT_CONTEXT_RE.test(combinedRaw) || OPS_ACCOUNT_CONTEXT_RE.test(combinedFolded));

  if (hasOpsDomain || hasOpsDirect || hasOpsSocial) {
    return { name: 'ops', mode: 'on-demand', encryptionTier: 'gated' };
  }

  const hasHobbyToken = HOBBY_FILTER_TOKENS.some((tok) => combinedFolded.includes(tok));
  if (domains.has('hobby') || hasHobbyToken || HOBBY_RE.test(combinedRaw) || HOBBY_RE.test(combinedFolded)) {
    return { name: 'hobby', mode: 'on-demand', encryptionTier: 'gated' };
  }

  for (const rawProj of projects) {
    const slug = trySlugifyProject(rawProj);
    if (slug && slug !== 'global') {
      return { name: `project:${slug}`, mode: 'read-write', encryptionTier: 'open' };
    }
  }

  return { name: 'engineering', mode: 'read-write', encryptionTier: 'open' };
}

function resolveEffectiveSupersededBy(row, validIdSet) {
  const id = Number(row.id);
  const rawSup = row.superseded_by != null ? Number(row.superseded_by) : 0;
  if (!Number.isInteger(rawSup) || rawSup <= 0 || rawSup === id) return 0;
  return validIdSet.has(rawSup) ? rawSup : 0;
}

function normalizePreparedLegacyRow(row, now, validIdSet) {
  const id = Number(row.id);
  const kind = normalizeLegacyKind(row.kind);
  const domain = normalizeLegacyDomain(row.domain);
  const text = String(row.text || '').trim() || `Legacy entry #${id}`;
  const fix = String(row.fix || '').trim();
  const rationale = String(row.rationale || '').trim();
  const alternatives = String(row.alternatives || '').trim();
  const tags = normalizeTags(parseLegacyJsonArray(row.tags));
  const files = normalizeFiles(parseLegacyJsonArray(row.files));
  const confidence = Number.isFinite(Number(row.confidence))
    ? Math.max(0, Math.min(1, Number(row.confidence)))
    : 0.9;
  const pinned = Number(row.pinned) === 1;
  const legacyLocked = Number(row.immutable) === 1 ? 1 : 0;
  const supersededBy = resolveEffectiveSupersededBy(row, validIdSet);
  const isSuperseded = supersededBy > 0;
  const state = isSuperseded ? 'superseded' : 'active';
  const title = synthesizeTitle(text);
  const createdAt = coerceEpochMs(row.created_at, now);
  const updatedAt = coerceEpochMs(row.updated_at, createdAt);
  const lastAccessedAt = row.last_accessed_at ? coerceEpochMs(row.last_accessed_at, updatedAt) : null;
  const repeatCount = Math.max(1, Math.trunc(Number(row.repeat_count) || 1));
  const hitCount = Math.max(0, Math.trunc(Number(row.hit_count) || 0));

  const body = {
    kind,
    domain,
    text,
    fix,
    rationale,
    alternatives,
    tags,
    files,
    confidence,
    pinned,
  };

  return {
    id,
    title,
    body,
    bodyJson: JSON.stringify(body),
    state,
    legacyLocked,
    isSuperseded,
    createdAt,
    updatedAt,
    lastAccessedAt,
    repeatCount,
    hitCount,
    supersededBy,
  };
}

function isSameLegacyRevision(existing, prepared, legacyEdges) {
  if (!existing || existing.source_actor !== 'legacy') return false;
  const extRef = String(existing.external_ref || '');
  const arrowPrefix = `legacy-brain-v1:${prepared.id}->`;
  if (extRef.startsWith(arrowPrefix)) {
    const recordedSup = Number(extRef.slice(arrowPrefix.length));
    if (!Number.isInteger(recordedSup) || recordedSup !== prepared.supersededBy) return false;
  } else if (extRef !== `legacy-brain-v1:${prepared.id}` && !extRef.startsWith(`legacy-brain-v1:${prepared.id}:`)) {
    return false;
  } else if (Number(existing.head_rev) === 1 && existing.superseded_by != null && Number(existing.superseded_by) !== prepared.supersededBy) {
    return false;
  }
  if (prepared.supersededBy === 0 && legacyEdges.length > 0) {
    return false;
  }
  if (prepared.supersededBy > 0 && legacyEdges.some((e) => Number(e.from_id) !== prepared.supersededBy)) {
    return false;
  }
  if (String(existing.state) !== prepared.state) return false;
  if (Number(existing.legacy_locked) !== prepared.legacyLocked) return false;
  try {
    const parsed = JSON.parse(String(existing.body_json || '{}'));
    return JSON.stringify(parsed) === prepared.bodyJson;
  } catch {
    return false;
  }
}

function parseHandoffEpoch(rawText) {
  try {
    const obj = JSON.parse(rawText);
    const ts = obj?.updatedAt ?? obj?.updated_at ?? obj?.savedAt ?? obj?.createdAt;
    if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
    if (typeof ts === 'string' && ts.trim()) {
      const parsed = Date.parse(ts);
      if (Number.isFinite(parsed)) return parsed;
    }
  } catch {
    return 0;
  }
  return 0;
}

function collectLegacyHandoffPlan(sourceHandoffsDir, targetHandoffsDir, { mergeExisting = false } = {}) {
  if (!sourceHandoffsDir || !fs.existsSync(sourceHandoffsDir)) return [];
  const stat = fs.statSync(sourceHandoffsDir);
  if (!stat.isDirectory()) return [];

  const plan = [];
  const seenSlugs = new Set();
  for (const entry of fs.readdirSync(sourceHandoffsDir).sort()) {
    if (!entry.endsWith('.json')) continue;
    const srcFile = path.join(sourceHandoffsDir, entry);
    if (!fs.statSync(srcFile).isFile()) continue;
    const baseName = path.basename(entry, '.json');
    const slug = trySlugifyProject(baseName) ?? 'global';
    if (seenSlugs.has(slug)) {
      throw new SlipdexError(
        'MIGRATION_HANDOFF_CONFLICT',
        `Multiple legacy handoff files map to the same project slug "${slug}"`,
        { status: 409, exitCode: 1 }
      );
    }
    seenSlugs.add(slug);
    const content = fs.readFileSync(srcFile, 'utf8');
    const dstFile = path.join(targetHandoffsDir, `${slug}.json`);
    if (fs.existsSync(dstFile)) {
      const existingContent = fs.readFileSync(dstFile, 'utf8');
      if (existingContent === content) {
        plan.push({ slug, srcFile, dstFile, content, alreadyPresent: true });
        continue;
      }
      if (mergeExisting) {
        const srcEpoch = parseHandoffEpoch(content);
        const dstEpoch = parseHandoffEpoch(existingContent);
        if (srcEpoch > dstEpoch) {
          plan.push({ slug, srcFile, dstFile, content, alreadyPresent: false, overwriteExisting: true });
        } else {
          plan.push({ slug, srcFile, dstFile: dstFile, content: existingContent, alreadyPresent: true });
        }
        continue;
      }
      throw new SlipdexError(
        'MIGRATION_HANDOFF_CONFLICT',
        `Target handoff "${slug}.json" already exists with different content; refusing to overwrite`,
        { status: 409, exitCode: 1 }
      );
    }
    plan.push({ slug, srcFile, dstFile, content, alreadyPresent: false, overwriteExisting: false });
  }
  return plan;
}

function stagePlannedHandoffs(plan, targetHandoffsDir, stagedTempFiles) {
  const pending = plan.filter((item) => !item.alreadyPresent);
  if (pending.length === 0) return [];
  fs.mkdirSync(targetHandoffsDir, { recursive: true, mode: 0o700 });
  const staged = [];
  for (const item of pending) {
    const tmpFile = path.join(targetHandoffsDir, `.${item.slug}.tmp-${crypto.randomUUID()}`);
    fs.writeFileSync(tmpFile, item.content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    stagedTempFiles.push(tmpFile);
    staged.push({ ...item, tmpFile });
  }
  return staged;
}

function publishStagedHandoffs(plan, staged, { mergeExisting = false } = {}) {
  for (const item of staged) {
    try {
      if (fs.existsSync(item.dstFile)) {
        const currentDst = fs.readFileSync(item.dstFile, 'utf8');
        if (currentDst === item.content) {
          continue;
        }
        if (mergeExisting) {
          const srcEpoch = parseHandoffEpoch(item.content);
          const curDstEpoch = parseHandoffEpoch(currentDst);
          if (srcEpoch <= curDstEpoch) {
            continue;
          }
          fs.renameSync(item.tmpFile, item.dstFile);
          continue;
        }
      }
      if (item.overwriteExisting) {
        fs.renameSync(item.tmpFile, item.dstFile);
        continue;
      }
      fs.linkSync(item.tmpFile, item.dstFile);
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        const existingContent = fs.readFileSync(item.dstFile, 'utf8');
        if (existingContent === item.content) {
          continue;
        }
        if (mergeExisting && parseHandoffEpoch(item.content) <= parseHandoffEpoch(existingContent)) {
          continue;
        }
        throw new SlipdexError(
          'MIGRATION_HANDOFF_CONFLICT',
          `Target handoff "${item.slug}.json" was concurrently created with different content`,
          { status: 409, exitCode: 1 }
        );
      }
      throw err;
    } finally {
      fs.rmSync(item.tmpFile, { force: true });
    }
  }
  return plan.length;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, chunk)) > 0) {
      hash.update(chunk.subarray(0, bytes));
    }
    return hash.digest();
  } finally {
    fs.closeSync(fd);
  }
}

function backupLegacyDatabase(source, backupsDir) {
  const snapshot = path.join(backupsDir, `.brain-v1-${crypto.randomUUID()}.tmp`);
  onlineBackup(source, snapshot);
  try {
    const digest = sha256File(snapshot);
    const backups = fs.readdirSync(backupsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^brain-v1-.*\.db$/.test(entry.name))
      .map((entry) => {
        const file = path.join(backupsDir, entry.name);
        return { file, mtime: fs.statSync(file).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime || b.file.localeCompare(a.file));
    for (const { file } of backups) {
      if (crypto.timingSafeEqual(sha256File(file), digest)) return file;
    }

    const destination = path.join(backupsDir, `brain-v1-${digest.toString('hex')}.db`);
    try {
      fs.linkSync(snapshot, destination);
    } catch (error) {
      if (error.code === 'EEXIST' && fs.lstatSync(destination).isFile() && crypto.timingSafeEqual(sha256File(destination), digest)) {
        return destination;
      }
      throw error;
    }
    return destination;
  } finally {
    fs.rmSync(snapshot, { force: true });
  }
}

function cleanupMigrationHandle(db, { rollback = false } = {}) {
  try {
    if (rollback) db.exec('ROLLBACK;');
    else db.close();
    return true;
  } catch {
    return false;
  }
}

function checkFtsRankIntegrity(db) {
  try {
    db.exec("INSERT INTO current_fts(current_fts, rank) VALUES('integrity-check', 1);");
    return true;
  } catch {
    return false;
  }
}

/**
 * Lossless migration from legacy v1.1 brain.db to Slipdex Store Format 2.0.
 * Snapshots sourceDbPath via VACUUM INTO and never mutates sourceDbPath.
 *
 * @param {{ sourceDbPath: string, sourceHandoffsDir?: string, dataDir?: string, dryRun?: boolean, mergeExisting?: boolean, offTheRecord?: boolean, sessionId?: string, env?: NodeJS.ProcessEnv }} opts
 */
export function migrateLegacyBrainDb({
  sourceDbPath,
  sourceHandoffsDir,
  dataDir,
  dryRun = false,
  mergeExisting = false,
  offTheRecord = false,
  sessionId,
  env,
}) {
  const absSource = path.resolve(String(sourceDbPath || ''));
  if (!sourceDbPath || !fs.existsSync(absSource)) {
    throw new SlipdexError('DB_NOT_FOUND', `Legacy brain.db not found: ${absSource}`, { status: 404, exitCode: 1 });
  }

  const paths = resolveDataPaths({ dataDir, env });
  if (!fs.existsSync(paths.catalogPath) && fs.existsSync(paths.vaultsDir)) {
    const hasOrphanDb = fs.readdirSync(paths.vaultsDir).some((entry) => entry.endsWith('.db'));
    if (hasOrphanDb) {
      throw new SlipdexError(
        'CATALOG_MISSING',
        `Catalog database is missing while vault databases exist in ${paths.vaultsDir}`,
        { status: 500, exitCode: 1 }
      );
    }
  }
  const lm = !dryRun ? createLeaseManager({ dataDir: paths.dataRoot, env }) : null;
  if (!dryRun) {
    lm.assertWritableForSession({ offTheRecord, sessionId, env });
  }
  const plannedHandoffs = dryRun
    ? []
    : collectLegacyHandoffPlan(sourceHandoffsDir, paths.handoffsDir, { mergeExisting });
  const backupPath = dryRun ? null : backupLegacyDatabase(absSource, paths.backupsDir);

  const srcDb = openSqlite(backupPath ?? absSource, { readOnly: true });
  let legacyRows;
  try {
    const tableCheck = srcDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memories'")
      .get();
    if (!tableCheck) {
      throw new SlipdexError('INVALID_LEGACY_DB', 'Source database does not contain a legacy "memories" table', {
        status: 422,
        exitCode: 1,
      });
    }
    legacyRows = readLegacyMemoriesPaginated(srcDb);
  } finally {
    srcDb.close();
  }

  const validLegacyIds = new Set(legacyRows.map((r) => Number(r.id)));
  const components = buildConnectedComponents(legacyRows);
  const byVault = new Map();
  const vaultSpecs = new Map();

  let sourceActive = 0;
  let sourceSuperseded = 0;
  let sourceLocked = 0;

  for (const comp of components) {
    const targetSpec = classifyComponent(comp);
    if (!byVault.has(targetSpec.name)) {
      byVault.set(targetSpec.name, []);
      vaultSpecs.set(targetSpec.name, targetSpec);
    }
    for (const row of comp) {
      const isSuperseded = resolveEffectiveSupersededBy(row, validLegacyIds) > 0;
      if (isSuperseded) sourceSuperseded += 1;
      else sourceActive += 1;
      if (Number(row.immutable) === 1) sourceLocked += 1;
      byVault.get(targetSpec.name).push(row);
    }
  }

  const vaultBreakdown = {};
  for (const [vName, rows] of byVault.entries()) {
    const active = rows.filter((r) => resolveEffectiveSupersededBy(r, validLegacyIds) === 0).length;
    const superseded = rows.length - active;
    vaultBreakdown[vName] = {
      mode: vaultSpecs.get(vName).mode,
      encryptionTier: vaultSpecs.get(vName).encryptionTier,
      total: rows.length,
      active,
      superseded,
    };
  }

  if (dryRun) {
    return {
      dryRun: true,
      sourceDbPath: absSource,
      backupPath: null,
      dataDir: paths.dataRoot,
      sourceCounts: {
        total: legacyRows.length,
        active: sourceActive,
        superseded: sourceSuperseded,
        locked: sourceLocked,
      },
      migratedCounts: {
        total: legacyRows.length,
        active: sourceActive,
        superseded: sourceSuperseded,
        locked: sourceLocked,
        edges: sourceSuperseded,
      },
      reconciled: true,
      vaultBreakdown,
      handoffsMigrated: 0,
      verification: null,
    };
  }

  fs.mkdirSync(paths.dataRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(paths.vaultsDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(paths.runtimeDir, { recursive: true, mode: 0o700 });

  const now = Date.now();
  let migratedTotal = 0;
  let migratedActive = 0;
  let migratedSuperseded = 0;
  let migratedLocked = 0;
  let migratedEdges = 0;
  const vaultVerifications = [];
  let handoffsMigrated = 0;

  const openTxHandles = [];
  const stagedTempFiles = [];
  let catDb = null;
  let catTxActive = false;

  try {
    const stagedHandoffs = stagePlannedHandoffs(plannedHandoffs, paths.handoffsDir, stagedTempFiles);

    catDb = openSqlite(paths.catalogPath, { readOnly: false });
    catDb.exec(CATALOG_DDL);
    catDb.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE;');
    catTxActive = true;

    catDb
      .prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at, checksum) VALUES (?, ?, ?)')
      .run('2.0', now, CATALOG_CHECKSUM);

    const builtins = [
      { vaultId: 'engineering', name: 'engineering', storeKind: 'text', mode: 'read-write', tier: 'open' },
      { vaultId: 'personal-profile', name: 'personal-profile', storeKind: 'profile', mode: 'on-demand', tier: 'encrypted' },
      { vaultId: 'sealed-journal', name: 'sealed-journal', storeKind: 'sealed', mode: 'write-only', tier: 'encrypted' },
    ];
    const insBuiltin = catDb.prepare(
      'INSERT OR IGNORE INTO vaults(vault_id, name, store_kind, mode, encryption_tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const b of builtins) {
      insBuiltin.run(b.vaultId, b.name, b.storeKind, b.mode, b.tier, now, now);
    }

    const catRows = catDb.prepare('SELECT vault_id, name, mode, encryption_tier, updated_at FROM vaults').all();
    const byId = new Map(catRows.map((r) => [r.vault_id, r.name]));
    const byName = new Map(catRows.map((r) => [r.name, r]));

    for (const [vName, rows] of byVault.entries()) {
      const spec = vaultSpecs.get(vName);
      let rowMeta = byName.get(vName);
      if (!rowMeta) {
        const vaultId = makeVaultId(vName, byId);
        byId.set(vaultId, vName);
        catDb
          .prepare(
            'INSERT INTO vaults(vault_id, name, store_kind, mode, encryption_tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(vaultId, vName, 'text', spec.mode, spec.encryptionTier, now, now);
        rowMeta = { vault_id: vaultId, name: vName, mode: spec.mode, encryption_tier: spec.encryptionTier };
        byName.set(vName, rowMeta);
      } else {
        const needOnDemand = spec.mode === 'on-demand' && rowMeta.mode !== 'on-demand';
        const needGated = spec.encryptionTier === 'gated' && rowMeta.encryption_tier === 'open';
        if (needOnDemand || needGated) {
          const nextMode = needOnDemand ? 'on-demand' : rowMeta.mode;
          const nextTier = needGated ? 'gated' : rowMeta.encryption_tier;
          catDb
            .prepare('UPDATE vaults SET mode = ?, encryption_tier = ?, updated_at = ? WHERE name = ?')
            .run(nextMode, nextTier, now, vName);
          rowMeta = { ...rowMeta, mode: nextMode, encryption_tier: nextTier, updated_at: now };
          byName.set(vName, rowMeta);
        }
      }

      const vDbPath = path.join(paths.vaultsDir, `${rowMeta.vault_id}.db`);
      try {
        const exclFd = fs.openSync(vDbPath, 'wx', 0o600);
        fs.closeSync(exclFd);
      } catch (openErr) {
        if (!openErr || openErr.code !== 'EEXIST') throw openErr;
      }

      const vdb = openSqlite(vDbPath, { readOnly: false });
      const compIdSet = new Set(rows.map((r) => Number(r.id)));
      const preparedRows = rows.map((r) => normalizePreparedLegacyRow(r, now, compIdSet));
      const handleEntry = {
        vName,
        vaultId: rowMeta.vault_id,
        spec,
        vDbPath,
        preparedRows,
        alreadyMigratedIds: new Set(),
        pendingUpgrades: new Map(),
        idMap: new Map(),
        vdb,
        txOpen: false,
        committed: false,
      };
      openTxHandles.push(handleEntry);
      vdb.exec(VAULT_DDL);
      vdb.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE;');
      handleEntry.txOpen = true;
      vdb
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at, checksum) VALUES (?, ?, ?)')
        .run('2.0', now, VAULT_CHECKSUM);
    }

    for (const item of openTxHandles) {
      const { vName, preparedRows, vdb, idMap, pendingUpgrades } = item;
      const checkStmt = vdb.prepare(
        `SELECT m.id, m.head_rev, m.superseded_by, r.body_json, r.state, r.legacy_locked, o.source_actor, o.external_ref
         FROM memories m
         JOIN memory_revisions r ON r.memory_id = m.id AND r.rev = 1
         JOIN origins o ON o.origin_id = r.origin_id
         WHERE m.id = ?`
      );
      const findByOriginStmt = vdb.prepare(
        `SELECT m.id, m.head_rev, o.external_ref AS r1_ext_ref, rh.title, rh.body_json, rh.state, rh.human_verified, rh.legacy_locked
         FROM memories m
         JOIN memory_revisions r1 ON r1.memory_id = m.id AND r1.rev = 1
         JOIN origins o ON o.origin_id = r1.origin_id
         JOIN memory_revisions rh ON rh.memory_id = m.id AND rh.rev = m.head_rev
         WHERE o.source_actor = 'legacy' AND (o.external_ref = ? OR o.external_ref LIKE ?)
         LIMIT 1`
      );
      const findActiveByHashStmt = vdb.prepare(
        `SELECT m.id, m.head_rev, r.title, r.body_json, r.state, r.human_verified, r.legacy_locked
         FROM memories m
         JOIN memory_revisions r ON r.memory_id = m.id AND r.rev = m.head_rev
         WHERE r.state = 'active' AND m.active_hash = ?
         LIMIT 1`
      );
      const checkBareIdStmt = vdb.prepare('SELECT id FROM memories WHERE id = ?');
      const checkLegacyEdgesStmt = vdb.prepare(
        "SELECT from_id FROM memory_edges WHERE to_id = ? AND label = 'legacy-supersedes'"
      );
      let nextAllocatedId = Number(vdb.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM memories').get()?.max_id || 0);
      for (const prep of preparedRows) {
        nextAllocatedId = Math.max(nextAllocatedId, prep.id);
      }

      for (const prep of preparedRows) {
        if (mergeExisting) {
          const byOrigin = findByOriginStmt.get(`legacy-brain-v1:${prep.id}`, `legacy-brain-v1:${prep.id}->%`);
          if (byOrigin) {
            const targetId = Number(byOrigin.id);
            idMap.set(prep.id, targetId);
            item.alreadyMigratedIds.add(prep.id);
            const needSupersede =
              String(byOrigin.state) === 'active' &&
              prep.state === 'superseded' &&
              String(byOrigin.r1_ext_ref) === `legacy-brain-v1:${prep.id}`;
            const needLock = prep.legacyLocked === 1 && Number(byOrigin.legacy_locked) === 0 && Number(byOrigin.human_verified) === 0;
            if (needSupersede || needLock) {
              pendingUpgrades.set(prep.id, { targetMemId: targetId, needSupersede, needLock });
            }
            continue;
          }
        }

        const existing = checkStmt.get(prep.id);
        if (existing) {
          const legacyEdges = checkLegacyEdgesStmt.all(prep.id);
          if (isSameLegacyRevision(existing, prep, legacyEdges)) {
            idMap.set(prep.id, prep.id);
            item.alreadyMigratedIds.add(prep.id);
            continue;
          }
          if (mergeExisting) {
            if (prep.state === 'active') {
              const candHash = computeSlipHash({
                kind: prep.body.kind,
                domain: prep.body.domain,
                text: prep.body.text,
              });
              const dupActive = findActiveByHashStmt.get(candHash);
              if (dupActive) {
                const targetId = Number(dupActive.id);
                idMap.set(prep.id, targetId);
                item.alreadyMigratedIds.add(prep.id);
                const needLock = prep.legacyLocked === 1 && Number(dupActive.legacy_locked) === 0 && Number(dupActive.human_verified) === 0;
                if (needLock) {
                  pendingUpgrades.set(prep.id, { targetMemId: targetId, needSupersede: false, needLock: true });
                }
                continue;
              }
            }
            nextAllocatedId += 1;
            idMap.set(prep.id, nextAllocatedId);
            continue;
          }
          throw new SlipdexError(
            'MIGRATION_ID_CONFLICT',
            `Target vault "${vName}" already contains conflicting memory #${prep.id}; refusing partial migration`,
            { status: 409, exitCode: 1 }
          );
        }
        if (checkBareIdStmt.get(prep.id)) {
          if (mergeExisting) {
            nextAllocatedId += 1;
            idMap.set(prep.id, nextAllocatedId);
            continue;
          }
          throw new SlipdexError(
            'MIGRATION_ID_CONFLICT',
            `Target vault "${vName}" already contains memory #${prep.id}; refusing partial migration`,
            { status: 409, exitCode: 1 }
          );
        }
        idMap.set(prep.id, prep.id);
      }
    }

    for (const item of openTxHandles) {
      const { vName, preparedRows, alreadyMigratedIds, pendingUpgrades, idMap, vdb } = item;
      const idSet = new Set(preparedRows.map((r) => r.id));
      const existingHashes = vdb
        .prepare('SELECT active_hash FROM memories WHERE active_hash IS NOT NULL')
        .all()
        .map((r) => r.active_hash)
        .filter(Boolean);
      const usedActiveHashes = new Set(existingHashes);

      const insOrigin = vdb.prepare(
        `INSERT INTO origins(origin_id, source_session_id, source_harness, source_turn, source_actor, external_ref, recorded_at)
         VALUES (?, NULL, 'legacy-brain-v1', NULL, 'legacy', ?, ?)`
      );
      const insMem = vdb.prepare(
        `INSERT INTO memories(id, head_rev, active_hash, superseded_by, repeat_count, hit_count, created_at, updated_at, last_accessed_at)
         VALUES (?, 1, ?, NULL, ?, ?, ?, ?, ?)`
      );
      const insRev = vdb.prepare(
        `INSERT INTO memory_revisions(memory_id, rev, title, body_json, state, human_verified, legacy_locked, origin_id, created_at)
         VALUES (?, 1, ?, ?, ?, 0, ?, ?, ?)`
      );
      const insRevAny = vdb.prepare(
        `INSERT INTO memory_revisions(memory_id, rev, title, body_json, state, human_verified, legacy_locked, origin_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const getHeadStmt = vdb.prepare(
        `SELECT m.id, m.head_rev, r.title, r.body_json, r.state, r.human_verified, r.legacy_locked
         FROM memories m
         JOIN memory_revisions r ON r.memory_id = m.id AND r.rev = m.head_rev
         WHERE m.id = ?`
      );
      const updMemHeadOnly = vdb.prepare('UPDATE memories SET head_rev = ?, updated_at = ? WHERE id = ?');
      const updMemSupersededState = vdb.prepare(
        'UPDATE memories SET head_rev = ?, active_hash = NULL, updated_at = ? WHERE id = ?'
      );
      const delFtsRow = vdb.prepare('DELETE FROM current_fts WHERE rowid = ?');
      const insFts = vdb.prepare(
        `INSERT INTO current_fts(rowid, title, text, fix, rationale, tags, folded)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );

      for (const prep of preparedRows) {
        const targetMemId = idMap.get(prep.id) ?? prep.id;
        if (!alreadyMigratedIds.has(prep.id)) {
          let activeHash = null;
          if (prep.state === 'active') {
            let candidateHash = computeSlipHash({
              kind: prep.body.kind,
              domain: prep.body.domain,
              text: prep.body.text,
            });
            if (usedActiveHashes.has(candidateHash)) {
              candidateHash = crypto
                .createHash('sha256')
                .update(`${candidateHash}#legacy-${prep.id}`)
                .digest('hex');
            }
            usedActiveHashes.add(candidateHash);
            activeHash = candidateHash;
          }

          const originId = `orig_legacy_${prep.id}_${crypto.randomBytes(4).toString('hex')}`;
          const originExtRef =
            prep.supersededBy > 0 ? `legacy-brain-v1:${prep.id}->${prep.supersededBy}` : `legacy-brain-v1:${prep.id}`;
          insOrigin.run(originId, originExtRef, prep.createdAt);
          insMem.run(
            targetMemId,
            activeHash,
            prep.repeatCount,
            prep.hitCount,
            prep.createdAt,
            prep.updatedAt,
            prep.lastAccessedAt
          );
          insRev.run(targetMemId, prep.title, prep.bodyJson, prep.state, prep.legacyLocked, originId, prep.createdAt);

          if (prep.state === 'active') {
            const tagsStr = prep.body.tags.join(' ');
            const folded = ftsIndexText(prep.title, prep.body, tagsStr);
            insFts.run(targetMemId, prep.title, prep.body.text, prep.body.fix, prep.body.rationale, tagsStr, folded);
          }
        } else if (pendingUpgrades.has(prep.id)) {
          const upgrade = pendingUpgrades.get(prep.id);
          const curHead = getHeadStmt.get(upgrade.targetMemId);
          if (curHead) {
            const nextState = upgrade.needSupersede ? 'superseded' : String(curHead.state);
            const nextLegacyLocked = upgrade.needLock ? 1 : Number(curHead.legacy_locked);
            if (nextState !== String(curHead.state) || nextLegacyLocked !== Number(curHead.legacy_locked)) {
              const nextRev = Number(curHead.head_rev) + 1;
              const syncOriginId = `orig_legacy_sync_${prep.id}_${crypto.randomBytes(4).toString('hex')}`;
              const syncExtRef =
                prep.supersededBy > 0 ? `legacy-brain-v1:${prep.id}->${prep.supersededBy}` : `legacy-brain-v1:${prep.id}`;
              insOrigin.run(syncOriginId, syncExtRef, prep.updatedAt);
              insRevAny.run(
                upgrade.targetMemId,
                nextRev,
                curHead.title,
                curHead.body_json,
                nextState,
                Number(curHead.human_verified),
                nextLegacyLocked,
                syncOriginId,
                prep.updatedAt
              );
              if (nextState === 'superseded') {
                updMemSupersededState.run(nextRev, prep.updatedAt, upgrade.targetMemId);
                delFtsRow.run(upgrade.targetMemId);
              } else {
                updMemHeadOnly.run(nextRev, prep.updatedAt, upgrade.targetMemId);
              }
            }
          }
        }

        if (prep.state === 'active') {
          migratedActive += 1;
        } else {
          migratedSuperseded += 1;
        }
        if (prep.legacyLocked === 1) migratedLocked += 1;
        migratedTotal += 1;
      }

      const updSup = vdb.prepare(
        'UPDATE memories SET superseded_by = ? WHERE id = ? AND head_rev = 1 AND superseded_by IS NULL'
      );
      const updSupUpgraded = vdb.prepare(
        'UPDATE memories SET superseded_by = ? WHERE id = ? AND superseded_by IS NULL'
      );
      const checkEdge = vdb.prepare('SELECT edge_id FROM memory_edges WHERE edge_id = ?');
      const insEdge = vdb.prepare(
        `INSERT INTO memory_edges(edge_id, from_id, to_id, edge_kind, label, valid_from, valid_until, invalidated_at, origin_id, created_at)
         VALUES (?, ?, ?, 'supersedes', 'legacy-supersedes', ?, NULL, NULL, ?, ?)`
      );

      for (const prep of preparedRows) {
        const oldLegacyId = prep.id;
        const newLegacyId = prep.supersededBy;
        if (newLegacyId > 0 && newLegacyId !== oldLegacyId && idSet.has(newLegacyId)) {
          const oldId = idMap.get(oldLegacyId) ?? oldLegacyId;
          const newId = idMap.get(newLegacyId) ?? newLegacyId;
          if (oldId === newId) {
            migratedEdges += 1;
            continue;
          }
          if (pendingUpgrades.get(oldLegacyId)?.needSupersede) {
            updSupUpgraded.run(newId, oldId);
          } else {
            updSup.run(newId, oldId);
          }
          const edgeId = `edge_legacy_${newId}_${oldId}`;
          if (checkEdge.get(edgeId)) {
            migratedEdges += 1;
          } else {
            const edgeOriginId = `orig_edge_${newId}_${oldId}_${crypto.randomBytes(4).toString('hex')}`;
            insOrigin.run(edgeOriginId, `legacy-brain-v1:supersedes:${newId}->${oldId}`, prep.updatedAt);
            insEdge.run(edgeId, newId, oldId, prep.updatedAt, edgeOriginId, prep.updatedAt);
            migratedEdges += 1;
          }
        }
      }

      const integrity = String(vdb.prepare('PRAGMA integrity_check').get()?.integrity_check || 'error');
      const fkRows = vdb.prepare('PRAGMA foreign_key_check').all();
      const ftsRankOk = checkFtsRankIntegrity(vdb);

      vaultVerifications.push({
        vault: vName,
        integrity,
        foreignKeyErrors: fkRows.length,
        ftsRankIntegrity: ftsRankOk,
        ok: integrity === 'ok' && fkRows.length === 0 && ftsRankOk,
      });
    }

    const preCommitIntegrityOk = vaultVerifications.every((v) => v.integrity === 'ok');
    const preCommitFkErrors = vaultVerifications.reduce((sum, v) => sum + v.foreignKeyErrors, 0);
    const preCommitFtsOk = vaultVerifications.every((v) => v.ftsRankIntegrity);
    const preCommitReconciled =
      migratedTotal === legacyRows.length &&
      migratedActive === sourceActive &&
      migratedSuperseded === sourceSuperseded &&
      migratedEdges === sourceSuperseded &&
      preCommitIntegrityOk &&
      preCommitFkErrors === 0 &&
      preCommitFtsOk;

    if (!preCommitReconciled) {
      throw new SlipdexError(
        'MIGRATION_VERIFICATION_FAILED',
        `Migration verification failed (migrated=${migratedTotal}/${legacyRows.length}, edges=${migratedEdges}/${sourceSuperseded}, integrity=${preCommitIntegrityOk}, fkErrors=${preCommitFkErrors}, fts=${preCommitFtsOk})`,
        { status: 500, exitCode: 1 }
      );
    }

    lm.withWriteBarrier({ offTheRecord, sessionId, env }, () => {
      handoffsMigrated = publishStagedHandoffs(plannedHandoffs, stagedHandoffs, { mergeExisting });

      // Fail-closed: commit gated/on-demand catalog policy upgrades BEFORE exposing migrated rows in vault DBs,
      // then re-acquire catalog lock and verify zero concurrent policy downgrades occurred before committing vaults.
      catDb.exec('COMMIT;');
      catTxActive = false;

      let policyVerifiedUnderLock = false;
      for (let guardPass = 0; guardPass < 3; guardPass += 1) {
        catDb.exec('BEGIN IMMEDIATE;');
        catTxActive = true;
        let repairedAny = false;
        for (const item of openTxHandles) {
          const curCat = catDb
            .prepare('SELECT vault_id, mode, encryption_tier FROM vaults WHERE name = ?')
            .get(item.vName);
          if (!curCat) {
            catDb
              .prepare(
                'INSERT INTO vaults(vault_id, name, store_kind, mode, encryption_tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
              )
              .run(item.vaultId, item.vName, 'text', item.spec.mode, item.spec.encryptionTier, now, now);
            repairedAny = true;
          } else {
            const needOnDemand = item.spec.mode === 'on-demand' && curCat.mode !== 'on-demand';
            const needGated = item.spec.encryptionTier === 'gated' && curCat.encryption_tier === 'open';
            if (needOnDemand || needGated) {
              catDb
                .prepare('UPDATE vaults SET mode = ?, encryption_tier = ?, updated_at = ? WHERE name = ?')
                .run(
                  needOnDemand ? 'on-demand' : curCat.mode,
                  needGated ? 'gated' : curCat.encryption_tier,
                  now,
                  item.vName
                );
              repairedAny = true;
            }
          }
        }
        if (!repairedAny) {
          policyVerifiedUnderLock = true;
          break;
        }
        catDb.exec('COMMIT;');
        catTxActive = false;
      }

      if (!policyVerifiedUnderLock) {
        throw new SlipdexError(
          'MIGRATION_POLICY_CONFLICT',
          'Concurrent catalog policy downgrade detected during migration; aborting before vault commits',
          { status: 409, exitCode: 1 }
        );
      }

      for (const item of openTxHandles) {
        item.vdb.exec('COMMIT;');
        item.txOpen = false;
        item.committed = true;
        item.vdb.exec('PRAGMA synchronous = NORMAL;');
      }

      catDb.exec('COMMIT;');
      catTxActive = false;
      catDb.exec('PRAGMA synchronous = NORMAL;');
    });
  } catch (err) {
    for (const tmpFile of stagedTempFiles) {
      fs.rmSync(tmpFile, { force: true });
    }
    for (const item of openTxHandles) {
      if (item.txOpen && !item.committed) {
        cleanupMigrationHandle(item.vdb, { rollback: true });
        item.txOpen = false;
      }
    }
    if (catDb && catTxActive) {
      cleanupMigrationHandle(catDb, { rollback: true });
      catTxActive = false;
    }
    throw err;
  } finally {
    for (const item of openTxHandles) {
      cleanupMigrationHandle(item.vdb);
    }
    if (catDb) {
      cleanupMigrationHandle(catDb);
    }
  }

  const allIntegrityOk = vaultVerifications.every((v) => v.integrity === 'ok');
  const foreignKeyErrors = vaultVerifications.reduce((sum, v) => sum + v.foreignKeyErrors, 0);
  const allFtsRankOk = vaultVerifications.every((v) => v.ftsRankIntegrity);
  const reconciled =
    migratedTotal === legacyRows.length &&
    migratedActive === sourceActive &&
    migratedSuperseded === sourceSuperseded &&
    migratedEdges === sourceSuperseded &&
    allIntegrityOk &&
    foreignKeyErrors === 0 &&
    allFtsRankOk;

  if (!reconciled) {
    throw new SlipdexError(
      'MIGRATION_VERIFICATION_FAILED',
      `Migration verification failed (migrated=${migratedTotal}/${legacyRows.length}, integrity=${allIntegrityOk}, fkErrors=${foreignKeyErrors}, fts=${allFtsRankOk})`,
      { status: 500, exitCode: 1 }
    );
  }

  return {
    dryRun: false,
    sourceDbPath: absSource,
    backupPath,
    dataDir: paths.dataRoot,
    sourceCounts: {
      total: legacyRows.length,
      active: sourceActive,
      superseded: sourceSuperseded,
      locked: sourceLocked,
    },
    migratedCounts: {
      total: migratedTotal,
      active: migratedActive,
      superseded: migratedSuperseded,
      locked: migratedLocked,
      edges: migratedEdges,
    },
    reconciled,
    vaultBreakdown,
    handoffsMigrated,
    verification: {
      allIntegrityOk,
      foreignKeyErrors,
      allFtsRankOk,
      vaults: vaultVerifications,
    },
  };
}
