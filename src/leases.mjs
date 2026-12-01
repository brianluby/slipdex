import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  SlipdexError,
  detectProvenance,
  normalizeTags,
  normalizeVaultName,
  resolveDataPaths,
} from './contracts.mjs';
import { decryptAead, derivePassphraseKey, encryptAead, zeroBuffer } from './crypto.mjs';

const IS_BUN = Boolean(globalThis.Bun);
const sqliteMod = IS_BUN ? await import('bun:sqlite') : await import('node:sqlite');

const VALID_SCOPES = new Set(['read', 'read-write']);
const MIN_TTL_MS = 1000;
const MAX_TTL_MS = 86_400_000;
const DEFAULT_LEASE_TTL_MS = 1_800_000;
const DEFAULT_OTR_TTL_MS = 14_400_000;

const MAX_HOOK_SESSIONS = 64;

const LEASES_DDL = `
CREATE TABLE IF NOT EXISTS leases (
  lease_id    TEXT PRIMARY KEY NOT NULL,
  vault       TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  scope       TEXT NOT NULL CHECK (scope IN ('read','read-write')),
  tags_json   TEXT NOT NULL CHECK (json_valid(tags_json)),
  has_key     INTEGER NOT NULL CHECK (has_key IN (0,1)),
  wrapped_key BLOB,
  reason      TEXT NOT NULL,
  granted_by  TEXT NOT NULL,
  granted_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_leases_vault_exp ON leases(vault, expires_at);

CREATE TABLE IF NOT EXISTS otr_sessions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_otr_exp ON otr_sessions(expires_at);

CREATE TABLE IF NOT EXISTS lease_meta (
  key   TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS hook_sessions (
  session_id             TEXT PRIMARY KEY NOT NULL,
  radar_injected         INTEGER NOT NULL DEFAULT 0 CHECK (radar_injected IN (0,1)),
  baseline_revisions     INTEGER,
  last_nudged_invocation INTEGER NOT NULL DEFAULT 0,
  user_turn_count        INTEGER NOT NULL DEFAULT 0,
  last_prompt_hash       TEXT,
  updated_at             INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_hook_sessions_updated ON hook_sessions(updated_at);
`;

// Static WinForms out-of-band approval dialog; dynamic values arrive exclusively via environment variables.
const WIN32_OOB_PS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$vault = $env:SLIPDEX_OOB_VAULT
$sessionId = $env:SLIPDEX_OOB_SESSION
$reason = $env:SLIPDEX_OOB_REASON
$needPw = ($env:SLIPDEX_OOB_NEED_PW -eq '1')
$defaultScope = $env:SLIPDEX_OOB_SCOPE
$defaultTtl = $env:SLIPDEX_OOB_TTL_LABEL

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Slipdex Out-of-Band Vault Access Request'
$form.Size = New-Object System.Drawing.Size(480, $(if ($needPw) { 385 } else { 320 }))
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(24, 24, 28)
$form.ForeColor = [System.Drawing.Color]::FromArgb(240, 240, 245)
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)

$titleLbl = New-Object System.Windows.Forms.Label
$titleLbl.Text = 'Authorize Temporary Vault Lease'
$titleLbl.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 12)
$titleLbl.Location = New-Object System.Drawing.Point(18, 14)
$titleLbl.Size = New-Object System.Drawing.Size(430, 26)
$form.Controls.Add($titleLbl)

$infoBox = New-Object System.Windows.Forms.TextBox
$infoBox.Multiline = $true
$infoBox.ReadOnly = $true
$infoBox.BorderStyle = 'FixedSingle'
$infoBox.BackColor = [System.Drawing.Color]::FromArgb(34, 34, 40)
$infoBox.ForeColor = [System.Drawing.Color]::FromArgb(228, 228, 234)
$infoBox.Location = New-Object System.Drawing.Point(18, 48)
$infoBox.Size = New-Object System.Drawing.Size(428, 86)
$infoBox.Text = "Vault: $vault\`r\`nAgent Session: $sessionId\`r\`nReason: $reason"
$form.Controls.Add($infoBox)

$scopeLbl = New-Object System.Windows.Forms.Label
$scopeLbl.Text = 'Scope:'
$scopeLbl.Location = New-Object System.Drawing.Point(18, 150)
$scopeLbl.Size = New-Object System.Drawing.Size(70, 22)
$form.Controls.Add($scopeLbl)

$scopeBox = New-Object System.Windows.Forms.ComboBox
$scopeBox.DropDownStyle = 'DropDownList'
$scopeBox.Items.AddRange(@('Read-Only', 'Read-Write'))
$scopeBox.SelectedIndex = $(if ($defaultScope -eq 'read-write') { 1 } else { 0 })
$scopeBox.Location = New-Object System.Drawing.Point(94, 146)
$scopeBox.Size = New-Object System.Drawing.Size(145, 26)
$form.Controls.Add($scopeBox)

$ttlLbl = New-Object System.Windows.Forms.Label
$ttlLbl.Text = 'TTL:'
$ttlLbl.Location = New-Object System.Drawing.Point(258, 150)
$ttlLbl.Size = New-Object System.Drawing.Size(40, 22)
$form.Controls.Add($ttlLbl)

$ttlBox = New-Object System.Windows.Forms.ComboBox
$ttlBox.DropDownStyle = 'DropDownList'
$ttlBox.Items.AddRange(@('15m', '30m', '1h'))
$ttlIdx = 1
if ($defaultTtl -eq '15m') { $ttlIdx = 0 } elseif ($defaultTtl -eq '1h') { $ttlIdx = 2 }
$ttlBox.SelectedIndex = $ttlIdx
$ttlBox.Location = New-Object System.Drawing.Point(304, 146)
$ttlBox.Size = New-Object System.Drawing.Size(142, 26)
$form.Controls.Add($ttlBox)

$pwBox = $null
$btnY = 232
if ($needPw) {
  $pwLbl = New-Object System.Windows.Forms.Label
  $pwLbl.Text = 'Vault Passphrase (never visible to agent):'
  $pwLbl.Location = New-Object System.Drawing.Point(18, 192)
  $pwLbl.Size = New-Object System.Drawing.Size(428, 22)
  $form.Controls.Add($pwLbl)

  $pwBox = New-Object System.Windows.Forms.TextBox
  $pwBox.UseSystemPasswordChar = $true
  $pwBox.Location = New-Object System.Drawing.Point(18, 218)
  $pwBox.Size = New-Object System.Drawing.Size(428, 26)
  $form.Controls.Add($pwBox)
  $btnY = 295
}

$approveBtn = New-Object System.Windows.Forms.Button
$approveBtn.Text = 'Approve Lease'
$approveBtn.DialogResult = [System.Windows.Forms.DialogResult]::OK
$approveBtn.BackColor = [System.Drawing.Color]::FromArgb(46, 138, 87)
$approveBtn.ForeColor = [System.Drawing.Color]::White
$approveBtn.FlatStyle = 'Flat'
$approveBtn.Location = New-Object System.Drawing.Point(224, $btnY)
$approveBtn.Size = New-Object System.Drawing.Size(112, 32)
$form.AcceptButton = $approveBtn
$form.Controls.Add($approveBtn)

$denyBtn = New-Object System.Windows.Forms.Button
$denyBtn.Text = 'Deny'
$denyBtn.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$denyBtn.BackColor = [System.Drawing.Color]::FromArgb(72, 72, 82)
$denyBtn.ForeColor = [System.Drawing.Color]::White
$denyBtn.FlatStyle = 'Flat'
$denyBtn.Location = New-Object System.Drawing.Point(346, $btnY)
$denyBtn.Size = New-Object System.Drawing.Size(100, 32)
$form.CancelButton = $denyBtn
$form.Controls.Add($denyBtn)

$res = $form.ShowDialog()
if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
  $ttlMin = 30
  if ($ttlBox.SelectedItem -eq '15m') { $ttlMin = 15 }
  elseif ($ttlBox.SelectedItem -eq '1h') { $ttlMin = 60 }
  $scopeVal = if ($scopeBox.SelectedItem -eq 'Read-Write') { 'read-write' } else { 'read' }
  $out = @{
    approved = $true
    scope = $scopeVal
    ttlMinutes = $ttlMin
    passphrase = $(if ($pwBox -ne $null) { $pwBox.Text } else { '' })
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress))
} else {
  [Console]::Out.WriteLine('{"approved":false}')
}
`;

const DARWIN_OOB_APPLESCRIPT = `
on run argv
  set vaultName to item 1 of argv
  set sessId to item 2 of argv
  set reqReason to item 3 of argv
  set needPw to item 4 of argv
  set promptMsg to "Slipdex Vault Access Request" & return & "Vault: " & vaultName & return & "Session: " & sessId & return & "Reason: " & reqReason
  try
    if needPw is "1" then
      set dlg to display dialog promptMsg default answer "" with hidden answer buttons {"Deny", "Approve"} default button "Approve"
      return "APPROVED:" & (text returned of dlg)
    else
      display dialog promptMsg buttons {"Deny", "Approve"} default button "Approve"
      return "APPROVED:"
    end if
  on error
    return "DENIED"
  end try
end run
`;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.byteLength === bufB.byteLength && crypto.timingSafeEqual(bufA, bufB);
}

function clampTtl(ttlMs, fallback) {
  const n = ttlMs == null ? fallback : Number(ttlMs);
  if (!Number.isFinite(n) || n < MIN_TTL_MS || n > MAX_TTL_MS) {
    throw new SlipdexError(
      'INVALID_TTL',
      `TTL must be between ${MIN_TTL_MS}ms and ${MAX_TTL_MS}ms`,
      { status: 422, exitCode: 2 }
    );
  }
  return Math.trunc(n);
}

function withImmediateTx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error after primary failure
    }
    throw err;
  }
}

function safeParseTags(tagsJson) {
  try {
    const parsed = JSON.parse(tagsJson);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function rowToLeaseRecord(row) {
  const rec = {
    leaseId: row.lease_id,
    vault: row.vault,
    sessionId: row.session_id,
    scope: row.scope,
    allowedTags: safeParseTags(row.tags_json),
    hasKey: row.has_key === 1,
    reason: row.reason,
    grantedBy: row.granted_by,
    grantedAt: Number(row.granted_at),
    expiresAt: Number(row.expires_at),
  };
  if (row.wrapped_key) {
    Object.defineProperty(rec, '_wrappedKey', {
      value: Buffer.from(row.wrapped_key),
      enumerable: false,
    });
  }
  return rec;
}

function runExecFile(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { ...options, shell: false }, (err, stdout, stderr) => {
      if (err) {
        reject(Object.assign(err, { stdout, stderr }));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function resolveSessionId(envObj, explicitSessionId) {
  if (explicitSessionId && String(explicitSessionId).trim()) {
    return String(explicitSessionId).trim().slice(0, 128);
  }
  const env = envObj || process.env;
  const fromEnv =
    env.SLIPDEX_SESSION_ID ||
    env.ANTIGRAVITY_CONVERSATION_ID ||
    env.CLAUDE_SESSION_ID ||
    env.CODEX_THREAD_ID ||
    env.OPENCODE_SESSION_ID ||
    '';
  return fromEnv ? String(fromEnv).trim().slice(0, 128) : '';
}

function ttlToLabel(ttlMs) {
  if (ttlMs <= 15 * 60_000) return '15m';
  if (ttlMs >= 50 * 60_000) return '1h';
  return '30m';
}

/**
 * Prompt for a hidden passphrase from an interactive TTY without ever accepting CLI argv secrets.
 * @param {string} [promptLabel]
 * @returns {Promise<string>}
 */
export async function promptPassphraseInteractive(promptLabel = 'Passphrase: ') {
  if (process.stdin.isTTY) {
    return new Promise((resolve, reject) => {
      const stdin = process.stdin;
      const stderr = process.stderr;
      const chars = [];
      const wasRaw = Boolean(stdin.isRaw);

      function cleanup() {
        stdin.removeListener('data', onData);
        if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
          stdin.setRawMode(wasRaw);
        }
        stdin.pause();
      }

      function onData(chunk) {
        const text = chunk.toString('utf8');
        for (const ch of text) {
          if (ch === '\r' || ch === '\n') {
            stderr.write('\n');
            cleanup();
            resolve(chars.join(''));
            return;
          }
          if (ch === '\u0003') {
            stderr.write('\n');
            cleanup();
            reject(new SlipdexError('PROMPT_CANCELLED', 'Passphrase prompt cancelled by user', {
              status: 400,
              exitCode: 130,
            }));
            return;
          }
          if (ch === '\u007f' || ch === '\b') {
            chars.pop();
            continue;
          }
          if (ch >= ' ') {
            chars.push(ch);
          }
        }
      }

      stderr.write(promptLabel);
      stdin.resume();
      if (typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(true);
      }
      stdin.on('data', onData);
    });
  }

  throw new SlipdexError(
    'TTY_REQUIRED',
    'Interactive TTY required for passphrase input; use the local Slipdex UI or run in a terminal.',
    { status: 400, exitCode: 2 }
  );
}

/**
 * Create the Out-of-Band Session Lease & Monotonic Off-the-Record Broker.
 * @param {{ dataDir?: string, dbPath?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createLeaseManager(opts = {}) {
  const baseEnv = opts.env || process.env;
  const paths = resolveDataPaths(opts);
  const leasesFilePath = path.join(paths.runtimeDir, 'leases.db');
  const legacyLeasesJsonPath = path.join(paths.runtimeDir, 'leases.json');
  const wrapKeyPath = path.join(paths.runtimeDir, '.lease-wrap.key');

  // Decrypted vault keys remain strictly in process RAM or sealed under an ephemeral local wrap key shredded on panicLockAll.
  const keySlots = new Map();

  function ensureWrapKey() {
    fs.mkdirSync(paths.runtimeDir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(wrapKeyPath)) {
      const fresh = crypto.randomBytes(32);
      try {
        fs.writeFileSync(wrapKeyPath, fresh, { mode: 0o600, flag: 'wx' });
        return fresh;
      } catch (err) {
        zeroBuffer(fresh);
        if (!err || err.code !== 'EEXIST') throw err;
      }
    }
    const raw = fs.readFileSync(wrapKeyPath);
    if (raw.byteLength !== 32) {
      zeroBuffer(raw);
      throw new SlipdexError('LEASE_WRAP_KEY_CORRUPT', 'Runtime lease wrap key has invalid length', { status: 500 });
    }
    return raw;
  }

  function shredWrapKeyFile() {
    if (!fs.existsSync(wrapKeyPath)) return;
    const noise = crypto.randomBytes(32);
    const zeroes = Buffer.alloc(32, 0);
    try {
      fs.writeFileSync(wrapKeyPath, noise, { mode: 0o600 });
      fs.writeFileSync(wrapKeyPath, zeroes, { mode: 0o600 });
    } finally {
      zeroBuffer(noise);
      try {
        fs.unlinkSync(wrapKeyPath);
      } catch {
        // ignore concurrent unlink
      }
    }
  }

  function tryHydrateLeaseKey(lease) {
    if (!lease || !lease.hasKey) return false;
    if (keySlots.has(lease.leaseId)) return true;
    if (!lease._wrappedKey || !fs.existsSync(wrapKeyPath)) return false;
    let wrapKey = null;
    try {
      wrapKey = fs.readFileSync(wrapKeyPath);
      if (wrapKey.byteLength !== 32) return false;
      const unwrapped = decryptAead(
        Buffer.from(lease._wrappedKey),
        wrapKey,
        Buffer.from(`slipdex-lease-wrap-v1:${lease.leaseId}`, 'utf8')
      );
      if (unwrapped.byteLength !== 32) {
        zeroBuffer(unwrapped);
        return false;
      }
      keySlots.set(lease.leaseId, unwrapped);
      return true;
    } catch {
      return false;
    } finally {
      zeroBuffer(wrapKey);
    }
  }

  function readLegacyJsonIfPresent(now) {
    let raw;
    try {
      raw = fs.readFileSync(legacyLeasesJsonPath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { leases: [], offTheRecord: [], foundFile: false };
      }
      return { leases: [], offTheRecord: [], foundFile: true };
    }
    try {
      const parsed = JSON.parse(raw);
      const leases = Array.isArray(parsed?.leases)
        ? parsed.leases.filter((l) => l && typeof l.leaseId === 'string' && Number(l.expiresAt) > now)
        : [];
      const offTheRecord = Array.isArray(parsed?.offTheRecord)
        ? parsed.offTheRecord.filter((o) => o && typeof o.sessionId === 'string' && Number(o.expiresAt) > now)
        : [];
      return { leases, offTheRecord, foundFile: true };
    } catch {
      return { leases: [], offTheRecord: [], foundFile: true };
    }
  }

  function migrateLegacyJsonIntoDb(db) {
    withImmediateTx(db, () => {
      const already = db.prepare("SELECT value FROM lease_meta WHERE key = 'legacy_migrated'").get();
      if (already) return;
      if (fs.existsSync(legacyLeasesJsonPath)) {
        const now = Date.now();
        const legacy = readLegacyJsonIfPresent(now);
        for (const l of legacy.leases) {
          db.prepare(
            `INSERT OR IGNORE INTO leases (lease_id, vault, session_id, scope, tags_json, has_key, reason, granted_by, granted_at, expires_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
          ).run(
            String(l.leaseId),
            normalizeVaultName(l.vault || 'engineering'),
            String(l.sessionId || '*').slice(0, 128),
            VALID_SCOPES.has(l.scope) ? l.scope : 'read',
            JSON.stringify(normalizeTags(l.allowedTags || [])),
            String(l.reason || '').slice(0, 200),
            String(l.grantedBy || 'human'),
            Number(l.grantedAt || now),
            Number(l.expiresAt)
          );
        }
        for (const o of legacy.offTheRecord) {
          db.prepare(
            'INSERT INTO otr_sessions (session_id, token_hash, started_at, expires_at) VALUES (?, ?, ?, ?)'
          ).run(
            String(o.sessionId).slice(0, 128),
            String(o.tokenHash || sha256Hex('legacy-otr')),
            Number(o.startedAt || now),
            Number(o.expiresAt)
          );
        }
      }
      db.prepare("INSERT OR REPLACE INTO lease_meta (key, value) VALUES ('legacy_migrated', '1')").run();
    });
    if (fs.existsSync(legacyLeasesJsonPath)) {
      try {
        fs.unlinkSync(legacyLeasesJsonPath);
      } catch {
        // ignore if concurrently removed
      }
    }
  }

  function openSqliteHandle(filePath, { readOnly = false } = {}) {
    if (IS_BUN) {
      const db = new sqliteMod.Database(filePath, readOnly ? { readonly: true, create: false } : { create: true });
      db.exec('PRAGMA busy_timeout = 5000;');
      return db;
    }
    return new sqliteMod.DatabaseSync(
      filePath,
      readOnly ? { readOnly: true, timeout: 5000 } : { timeout: 5000 }
    );
  }

  function initSchema(db) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    withImmediateTx(db, () => {
      db.exec(LEASES_DDL);
      const cols = db.prepare('PRAGMA table_info(leases)').all();
      if (!cols.some((c) => c.name === 'wrapped_key')) {
        db.exec('ALTER TABLE leases ADD COLUMN wrapped_key BLOB');
      }
    });
  }

  function withLeasesDb({ readOnly = false } = {}, fn) {
    if (readOnly && !fs.existsSync(leasesFilePath)) {
      return null;
    }
    if (!readOnly) {
      fs.mkdirSync(path.dirname(leasesFilePath), { recursive: true, mode: 0o700 });
    }
    const db = openSqliteHandle(leasesFilePath, { readOnly });
    try {
      if (!readOnly) {
        initSchema(db);
        migrateLegacyJsonIntoDb(db);
      } else {
        db.exec('PRAGMA busy_timeout = 5000;');
      }
      return fn(db);
    } finally {
      db.close();
    }
  }

  function readQueryState() {
    const now = Date.now();
    let migrated = false;
    const state = withLeasesDb({ readOnly: true }, (db) => {
      try {
        migrated = Boolean(db.prepare("SELECT value FROM lease_meta WHERE key = 'legacy_migrated'").get());
        const cols = db.prepare('PRAGMA table_info(leases)').all();
        const hasWrappedCol = cols.some((c) => c.name === 'wrapped_key');
        const leaseRows = db
          .prepare(
            hasWrappedCol
              ? 'SELECT lease_id, vault, session_id, scope, tags_json, has_key, wrapped_key, reason, granted_by, granted_at, expires_at FROM leases WHERE expires_at > ? ORDER BY granted_at ASC'
              : 'SELECT lease_id, vault, session_id, scope, tags_json, has_key, NULL AS wrapped_key, reason, granted_by, granted_at, expires_at FROM leases WHERE expires_at > ? ORDER BY granted_at ASC'
          )
          .all(now);
        const otrRows = db
          .prepare('SELECT session_id, token_hash, started_at, expires_at FROM otr_sessions WHERE expires_at > ?')
          .all(now);
        return {
          leases: leaseRows.map(rowToLeaseRecord),
          offTheRecord: otrRows.map((r) => ({
            sessionId: r.session_id,
            tokenHash: r.token_hash,
            startedAt: Number(r.started_at),
            expiresAt: Number(r.expires_at),
          })),
        };
      } catch {
        return { leases: [], offTheRecord: [] };
      }
    });
    return { now, migrated, state };
  }

  function syncFromDiskReadOnly() {
    const legacyExistedBefore = fs.existsSync(legacyLeasesJsonPath);
    let { now, migrated, state } = readQueryState();
    let legacy = migrated ? { leases: [], offTheRecord: [], foundFile: false } : readLegacyJsonIfPresent(now);
    if (!migrated && legacyExistedBefore && !legacy.foundFile) {
      ({ now, migrated, state } = readQueryState());
      legacy = { leases: [], offTheRecord: [], foundFile: false };
    }

    if (!state) {
      if (legacy.leases.length === 0 && legacy.offTheRecord.length === 0) {
        for (const buf of keySlots.values()) {
          zeroBuffer(buf);
        }
        keySlots.clear();
        return { leases: [], offTheRecord: [] };
      }
      return legacy;
    }

    const combinedLeases = [...state.leases, ...legacy.leases];
    const combinedOtr = [...state.offTheRecord, ...legacy.offTheRecord];

    const activeIds = new Set(combinedLeases.map((item) => item.leaseId));
    for (const [leaseId, buf] of keySlots.entries()) {
      if (!activeIds.has(leaseId)) {
        zeroBuffer(buf);
        keySlots.delete(leaseId);
      }
    }

    return { leases: combinedLeases, offTheRecord: combinedOtr };
  }

  function isOffTheRecord(envOverride, flags = {}) {
    const envObj = envOverride || baseEnv;
    const rawEnv = String(envObj?.SLIPDEX_OFF_THE_RECORD || '').trim().toLowerCase();
    if (rawEnv === '1' || rawEnv === 'true' || rawEnv === 'yes') {
      return true;
    }
    if (flags?.offTheRecord === true || flags?.['off-the-record'] === true) {
      return true;
    }

    const { offTheRecord } = syncFromDiskReadOnly();
    if (offTheRecord.length === 0) return false;

    const sid = resolveSessionId(envObj, flags?.sessionId);
    const now = Date.now();
    return offTheRecord.some(
      (latch) => latch.expiresAt > now && (latch.sessionId === '*' || (sid && latch.sessionId === sid))
    );
  }

  function startOffTheRecordSession({ sessionId, ttlMs = DEFAULT_OTR_TTL_MS } = {}) {
    const safeTtl = clampTtl(ttlMs, DEFAULT_OTR_TTL_MS);
    const sid =
      sessionId && String(sessionId).trim()
        ? String(sessionId).trim().slice(0, 128)
        : resolveSessionId(baseEnv) || '*';
    const now = Date.now();
    const expiresAt = now + safeTtl;
    const sessionToken = `otr_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(sessionToken);

    withLeasesDb({ readOnly: false }, (db) => {
      withImmediateTx(db, () => {
        db.prepare('DELETE FROM otr_sessions WHERE expires_at <= ?').run(now);
        db.prepare('INSERT INTO otr_sessions (session_id, token_hash, started_at, expires_at) VALUES (?, ?, ?, ?)').run(
          sid,
          tokenHash,
          now,
          expiresAt
        );
      });
    });

    return { sessionToken, sessionId: sid, expiresAt };
  }

  function stopOffTheRecordSession({ sessionId, sessionToken, clearAll = false, actor = 'human' } = {}) {
    if (actor !== 'human') {
      throw new SlipdexError(
        'OFF_THE_RECORD_MONOTONIC',
        'Off-the-record latch cannot be cleared by an agent session',
        { status: 403, exitCode: 1 }
      );
    }

    if (!fs.existsSync(leasesFilePath) && !fs.existsSync(legacyLeasesJsonPath)) {
      return { stopped: false };
    }

    const expectedHash = sessionToken ? sha256Hex(sessionToken) : null;
    const targetSid =
      !expectedHash && !clearAll
        ? (sessionId && String(sessionId).trim()
            ? String(sessionId).trim().slice(0, 128)
            : resolveSessionId(baseEnv) || '*')
        : null;
    const now = Date.now();
    const stopped = withLeasesDb({ readOnly: false }, (db) => {
      return withImmediateTx(db, () => {
        db.prepare('DELETE FROM otr_sessions WHERE expires_at <= ?').run(now);
        if (expectedHash) {
          const rows = db.prepare('SELECT id, token_hash FROM otr_sessions').all();
          let removed = 0;
          for (const row of rows) {
            if (timingSafeHexEqual(row.token_hash, expectedHash)) {
              removed += db.prepare('DELETE FROM otr_sessions WHERE id = ?').run(row.id).changes;
            }
          }
          return removed > 0;
        }
        if (clearAll) {
          return db.prepare('DELETE FROM otr_sessions').run().changes > 0;
        }
        return db.prepare('DELETE FROM otr_sessions WHERE session_id = ?').run(targetSid).changes > 0;
      });
    });
    return { stopped: Boolean(stopped) };
  }

  function isAnyRelatedSessionOtr(envObj, explicitTargetSid) {
    const callerSid = resolveSessionId(envObj, undefined);
    if (isOffTheRecord(envObj, callerSid ? { sessionId: callerSid } : {})) {
      return true;
    }
    const cleanTarget =
      explicitTargetSid && String(explicitTargetSid).trim() && String(explicitTargetSid).trim() !== '*'
        ? String(explicitTargetSid).trim().slice(0, 128)
        : '';
    if (cleanTarget && cleanTarget !== callerSid && isOffTheRecord(envObj, { sessionId: cleanTarget })) {
      return true;
    }
    if (!explicitTargetSid || String(explicitTargetSid).trim() === '*') {
      const { offTheRecord } = syncFromDiskReadOnly();
      const now = Date.now();
      if (offTheRecord.some((latch) => latch.expiresAt > now)) {
        return true;
      }
    }
    return false;
  }

  function assertNoActiveOtrInTx(db, { offTheRecord = false, callerSid = '', targetSid = '', blockAnyActive = false, now = Date.now() } = {}) {
    if (Boolean(offTheRecord)) {
      throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Writes are blocked while off-the-record is active', {
        status: 403,
        exitCode: 1,
      });
    }
    const activeRow = blockAnyActive
      ? db.prepare('SELECT 1 FROM otr_sessions WHERE expires_at > ? LIMIT 1').get(now)
      : db
          .prepare(
            `SELECT 1 FROM otr_sessions
             WHERE expires_at > ?
               AND (
                 session_id = '*'
                 OR (? <> '' AND session_id = ?)
                 OR (? <> '' AND session_id = ?)
               )
             LIMIT 1`
          )
          .get(now, callerSid, callerSid, targetSid, targetSid);
    if (activeRow) {
      throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Writes are blocked while off-the-record is active', {
        status: 403,
        exitCode: 1,
      });
    }
  }

  function assertWritableForSession({ offTheRecord = false, sessionId, env: callEnv } = {}) {
    const effEnv = callEnv || baseEnv;
    if (Boolean(offTheRecord) || isAnyRelatedSessionOtr(effEnv, sessionId)) {
      throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Writes are blocked while off-the-record is active', {
        status: 403,
        exitCode: 1,
      });
    }
  }

  function withWriteBarrier({ offTheRecord = false, sessionId, env: callEnv } = {}, fn) {
    const effEnv = callEnv || baseEnv;
    assertWritableForSession({ offTheRecord, sessionId, env: effEnv });
    const callerSid = resolveSessionId(effEnv, undefined) || '';
    const targetSid =
      sessionId && String(sessionId).trim() && String(sessionId).trim() !== '*'
        ? String(sessionId).trim().slice(0, 128)
        : '';
    const blockAnyActive = !sessionId || String(sessionId).trim() === '*';
    return withLeasesDb({ readOnly: false }, (db) => {
      return withImmediateTx(db, () => {
        assertNoActiveOtrInTx(db, {
          offTheRecord,
          callerSid,
          targetSid,
          blockAnyActive,
          now: Date.now(),
        });
        return fn();
      });
    });
  }

  function grantLease({
    vault,
    sessionId = '*',
    scope = 'read',
    allowedTags = [],
    ttlMs = DEFAULT_LEASE_TTL_MS,
    derivedKeyBuf = null,
    actor = 'human',
    reason = '',
    offTheRecord = false,
  }) {
    if (actor !== 'human') {
      throw new SlipdexError('FORBIDDEN_ACTOR', 'Only human actions may grant vault leases', {
        status: 403,
        exitCode: 1,
      });
    }
    if (Boolean(offTheRecord) || isAnyRelatedSessionOtr(baseEnv, sessionId)) {
      throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Cannot persist new vault leases while off-the-record is active', {
        status: 403,
        exitCode: 1,
      });
    }

    const vaultName = normalizeVaultName(vault);
    if (vaultName === 'sealed-journal' || vaultName === 'personal-profile' || vaultName === 'off-the-record') {
      throw new SlipdexError(
        'UNLEASABLE_VAULT',
        `Vault "${vaultName}" cannot be leased through general vault leases`,
        { status: 422, exitCode: 2 }
      );
    }
    if (!VALID_SCOPES.has(scope)) {
      throw new SlipdexError('INVALID_LEASE_SCOPE', `Lease scope must be "read" or "read-write", got "${scope}"`, {
        status: 422,
        exitCode: 2,
      });
    }

    const safeTtl = clampTtl(ttlMs, DEFAULT_LEASE_TTL_MS);
    const normalizedTags = normalizeTags(allowedTags);
    let copiedKey = null;
    if (derivedKeyBuf != null) {
      const view = Buffer.isBuffer(derivedKeyBuf)
        ? derivedKeyBuf
        : ArrayBuffer.isView(derivedKeyBuf)
          ? Buffer.from(derivedKeyBuf.buffer, derivedKeyBuf.byteOffset, derivedKeyBuf.byteLength)
          : null;
      if (!view || view.byteLength !== 32) {
        throw new SlipdexError('INVALID_KEY_LENGTH', 'derivedKeyBuf must be a 32-byte Buffer or Uint8Array', {
          status: 422,
          exitCode: 2,
        });
      }
      copiedKey = Buffer.from(view);
    }

    const now = Date.now();
    const leaseId = `ls_${crypto.randomBytes(12).toString('hex')}`;
    const record = {
      leaseId,
      vault: vaultName,
      sessionId: String(sessionId || '*').trim().slice(0, 128) || '*',
      scope,
      allowedTags: normalizedTags,
      hasKey: Boolean(copiedKey),
      reason: String(reason || '').trim().slice(0, 200),
      grantedBy: actor,
      grantedAt: now,
      expiresAt: now + safeTtl,
    };

    try {
      withLeasesDb({ readOnly: false }, (db) => {
        withImmediateTx(db, () => {
          const callerSid = resolveSessionId(baseEnv, undefined) || '';
          const targetSid = record.sessionId !== '*' ? record.sessionId : '';
          assertNoActiveOtrInTx(db, {
            offTheRecord,
            callerSid,
            targetSid,
            blockAnyActive: record.sessionId === '*',
            now,
          });

          let wrappedKey = null;
          if (copiedKey) {
            const wrapKey = ensureWrapKey();
            try {
              wrappedKey = encryptAead(
                copiedKey,
                wrapKey,
                Buffer.from(`slipdex-lease-wrap-v1:${leaseId}`, 'utf8')
              );
            } finally {
              zeroBuffer(wrapKey);
            }
          }
          db.prepare('DELETE FROM leases WHERE expires_at <= ?').run(now);
          db.prepare(
            `INSERT INTO leases (lease_id, vault, session_id, scope, tags_json, has_key, wrapped_key, reason, granted_by, granted_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            record.leaseId,
            record.vault,
            record.sessionId,
            record.scope,
            JSON.stringify(record.allowedTags),
            record.hasKey ? 1 : 0,
            wrappedKey,
            record.reason,
            record.grantedBy,
            record.grantedAt,
            record.expiresAt
          );
        });
      });
    } catch (err) {
      zeroBuffer(copiedKey);
      throw err;
    }

    if (copiedKey) {
      keySlots.set(leaseId, copiedKey);
    }
    return { ...record, allowedTags: [...record.allowedTags] };
  }

  function getLeaseKey(leaseId) {
    if (!leaseId) return null;
    const { leases } = syncFromDiskReadOnly();
    const active = leases.find((l) => l.leaseId === leaseId && l.expiresAt > Date.now());
    if (!active) {
      const stale = keySlots.get(leaseId);
      zeroBuffer(stale);
      keySlots.delete(leaseId);
      return null;
    }
    if (!tryHydrateLeaseKey(active)) {
      return null;
    }
    const stored = keySlots.get(leaseId);
    return stored ? Buffer.from(stored) : null;
  }

  function listActiveLeases() {
    const { leases } = syncFromDiskReadOnly();
    return leases.map((item) => ({ ...item, allowedTags: [...item.allowedTags] }));
  }

  function revokeLease(leaseId) {
    if (typeof leaseId !== 'string' || !leaseId) return false;
    const keyBuf = keySlots.get(leaseId);
    if (keyBuf) {
      zeroBuffer(keyBuf);
      keySlots.delete(leaseId);
    }
    if (!fs.existsSync(leasesFilePath) && !fs.existsSync(legacyLeasesJsonPath)) return false;

    const now = Date.now();
    const removed = Boolean(
      withLeasesDb({ readOnly: false }, (db) => {
        return withImmediateTx(db, () => {
          const chg = db.prepare('DELETE FROM leases WHERE lease_id = ?').run(leaseId).changes > 0;
          const remainingKeyLeases = Number(
            db.prepare('SELECT COUNT(*) AS c FROM leases WHERE has_key = 1 AND expires_at > ?').get(now)?.c ?? 0
          );
          if (remainingKeyLeases === 0) {
            shredWrapKeyFile();
          }
          return chg;
        });
      })
    );
    return removed;
  }

  function panicLockAll() {
    const clearedKeys = keySlots.size;
    for (const buf of keySlots.values()) {
      zeroBuffer(buf);
    }
    keySlots.clear();

    if (!fs.existsSync(leasesFilePath) && !fs.existsSync(legacyLeasesJsonPath) && !fs.existsSync(wrapKeyPath)) {
      return { clearedLeases: 0, clearedKeys };
    }

    const now = Date.now();
    const clearedLeases = withLeasesDb({ readOnly: false }, (db) => {
      return withImmediateTx(db, () => {
        shredWrapKeyFile();
        const activeCount = Number(
          db.prepare('SELECT COUNT(*) AS c FROM leases WHERE expires_at > ?').get(now)?.c ?? 0
        );
        db.prepare('DELETE FROM leases').run();
        return activeCount;
      });
    });

    return { clearedLeases: Number(clearedLeases || 0), clearedKeys };
  }

  function checkAccess({
    vault,
    mode = 'read-write',
    encryptionTier = 'open',
    sessionId = '*',
    explicitVault = false,
    operation = 'read',
    tags = [],
    tagSets = null,
    allowDeferredTagCheck = false,
    env: callEnv,
    flags,
  }) {
    const vaultName = normalizeVaultName(vault);
    const op = operation === 'write' ? 'write' : 'read';

    if (op === 'write' && isOffTheRecord(callEnv || baseEnv, { ...(flags || {}), sessionId })) {
      return { allowed: false, reason: 'OFF_THE_RECORD_WRITE_BLOCKED' };
    }

    if (mode === 'write-only' || vaultName === 'sealed-journal') {
      if (op === 'read') {
        return { allowed: false, reason: 'VAULT_WRITE_ONLY' };
      }
      return { allowed: true };
    }

    if (mode === 'on-demand' && op === 'read' && !explicitVault) {
      return { allowed: false, reason: 'EXPLICIT_VAULT_REQUIRED' };
    }

    if (encryptionTier === 'open') {
      return { allowed: true };
    }

    const { leases } = syncFromDiskReadOnly();
    const now = Date.now();
    const reqTags = normalizeTags(tags);
    const normTagSets = Array.isArray(tagSets) && tagSets.length > 0 ? tagSets.map((s) => normalizeTags(s)) : null;
    const candidates = leases.filter(
      (l) =>
        l.vault === vaultName &&
        l.expiresAt > now &&
        (l.sessionId === '*' || l.sessionId === sessionId)
    );

    if (candidates.length === 0) {
      return { allowed: false, reason: 'LEASE_REQUIRED' };
    }

    let sawScopeMismatch = false;
    let sawTagMismatch = false;
    let sawMissingKey = false;
    const deferredEligible = [];

    for (const lease of candidates) {
      if (op === 'write' && lease.scope !== 'read-write') {
        sawScopeMismatch = true;
        continue;
      }
      if (encryptionTier === 'encrypted') {
        if (!tryHydrateLeaseKey(lease)) {
          sawMissingKey = true;
          continue;
        }
      }
      if (lease.allowedTags.length > 0) {
        if (op === 'write') {
          if (normTagSets) {
            const coversAllSets = normTagSets.every(
              (ts) => ts.length > 0 && ts.every((t) => lease.allowedTags.includes(t))
            );
            if (!coversAllSets) {
              sawTagMismatch = true;
              continue;
            }
          } else if (reqTags.length === 0 && allowDeferredTagCheck) {
            deferredEligible.push(lease);
            continue;
          } else {
            const writeTagOk = reqTags.length > 0 && reqTags.every((t) => lease.allowedTags.includes(t));
            if (!writeTagOk) {
              sawTagMismatch = true;
              continue;
            }
          }
        } else if (reqTags.length > 0) {
          const readTagOk = reqTags.some((t) => lease.allowedTags.includes(t));
          if (!readTagOk) {
            sawTagMismatch = true;
            continue;
          }
        } else {
          deferredEligible.push(lease);
          continue;
        }
      }
      const filterTags = lease.allowedTags.length > 0 ? [...lease.allowedTags] : null;
      return {
        allowed: true,
        lease: { ...lease, allowedTags: [...lease.allowedTags] },
        filterTags,
      };
    }

    if (deferredEligible.length > 0) {
      const primary = deferredEligible[0];
      const mergedTags = [...new Set(deferredEligible.flatMap((l) => l.allowedTags))];
      return {
        allowed: true,
        lease: { ...primary, allowedTags: [...primary.allowedTags] },
        filterTags: mergedTags,
      };
    }

    if (sawMissingKey) return { allowed: false, reason: 'ENCRYPTION_KEY_LOCKED' };
    if (sawTagMismatch) return { allowed: false, reason: 'LEASE_TAG_DENIED' };
    if (sawScopeMismatch) return { allowed: false, reason: 'LEASE_SCOPE_INSUFFICIENT' };
    return { allowed: false, reason: 'LEASE_REQUIRED' };
  }

  async function runNativeOutOfBandPrompt({ vaultName, sessionId, reason, scope, ttlMs, requiresPassphrase }) {
    if (process.platform === 'win32') {
      const encoded = Buffer.from(WIN32_OOB_PS_SCRIPT, 'utf16le').toString('base64');
      const { stdout } = await runExecFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
        {
          env: {
            ...baseEnv,
            SLIPDEX_OOB_VAULT: vaultName,
            SLIPDEX_OOB_SESSION: sessionId,
            SLIPDEX_OOB_REASON: reason || 'Agent requested temporary access',
            SLIPDEX_OOB_NEED_PW: requiresPassphrase ? '1' : '0',
            SLIPDEX_OOB_SCOPE: scope,
            SLIPDEX_OOB_TTL_LABEL: ttlToLabel(ttlMs),
          },
          timeout: 120_000,
        }
      );
      const line = stdout.trim().split(/\r?\n/).pop() || '{"approved":false}';
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        return { approved: false };
      }
      return {
        approved: Boolean(parsed.approved),
        scope: VALID_SCOPES.has(parsed.scope) ? parsed.scope : scope,
        ttlMs: Number.isFinite(parsed.ttlMinutes) ? parsed.ttlMinutes * 60_000 : ttlMs,
        passphrase: typeof parsed.passphrase === 'string' ? parsed.passphrase : '',
      };
    }

    if (process.platform === 'darwin') {
      const { stdout } = await runExecFile(
        'osascript',
        ['-e', DARWIN_OOB_APPLESCRIPT, vaultName, sessionId, reason || 'Agent requested temporary access', requiresPassphrase ? '1' : '0'],
        { timeout: 120_000 }
      );
      const out = stdout.trim();
      if (!out.startsWith('APPROVED:')) {
        return { approved: false };
      }
      return {
        approved: true,
        scope,
        ttlMs,
        passphrase: out.slice('APPROVED:'.length),
      };
    }

    try {
      const args = requiresPassphrase
        ? ['--password', '--title', `Slipdex Access: ${vaultName}`]
        : [
            '--question',
            '--title',
            `Slipdex Access: ${vaultName}`,
            '--text',
            `Approve ${scope} lease for vault "${vaultName}" (session: ${sessionId})?\nReason: ${reason || 'Agent request'}`,
          ];
      const { stdout } = await runExecFile('zenity', args, { timeout: 120_000 });
      return {
        approved: true,
        scope,
        ttlMs,
        passphrase: requiresPassphrase ? stdout.replace(/\r?\n$/, '') : '',
      };
    } catch (err) {
      if (err && err.code === 'ENOENT' && process.stdin.isTTY) {
        const answer = await promptPassphraseInteractive(
          requiresPassphrase
            ? `Approve lease for "${vaultName}" (enter passphrase): `
            : `Approve lease for "${vaultName}" (type yes): `
        );
        if (!requiresPassphrase) {
          return { approved: answer.trim().toLowerCase() === 'yes', scope, ttlMs, passphrase: '' };
        }
        return { approved: answer.length > 0, scope, ttlMs, passphrase: answer };
      }
      return { approved: false };
    }
  }

  async function requestOutOfBandAccess({
    vault,
    reason = '',
    sessionId = '*',
    scope = 'read',
    requiresPassphrase = false,
    ttlMs = DEFAULT_LEASE_TTL_MS,
    verifyPassphrase = null,
    nonInteractiveApproveForTest = null,
    offTheRecord = false,
  }) {
    const vaultName = normalizeVaultName(vault);
    if (Boolean(offTheRecord) || isAnyRelatedSessionOtr(baseEnv, sessionId)) {
      throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Cannot persist new vault leases while off-the-record is active', {
        status: 403,
        exitCode: 1,
      });
    }
    const safeScope = VALID_SCOPES.has(scope) ? scope : 'read';
    const safeTtl = clampTtl(ttlMs, DEFAULT_LEASE_TTL_MS);

    let decision;
    if (nonInteractiveApproveForTest != null) {
      decision =
        typeof nonInteractiveApproveForTest === 'function'
          ? await nonInteractiveApproveForTest({
              vault: vaultName,
              reason,
              sessionId,
              scope: safeScope,
              requiresPassphrase,
              ttlMs: safeTtl,
            })
          : nonInteractiveApproveForTest;
    } else {
      decision = await runNativeOutOfBandPrompt({
        vaultName,
        sessionId,
        reason,
        scope: safeScope,
        ttlMs: safeTtl,
        requiresPassphrase,
      });
    }

    if (!decision || !decision.approved) {
      return {
        approved: false,
        reason: decision?.reason || 'DENIED_BY_HUMAN',
      };
    }

    let derivedKeyBuf = null;
    try {
      if (decision.derivedKeyBuf) {
        derivedKeyBuf = Buffer.from(decision.derivedKeyBuf);
      } else if (requiresPassphrase) {
        const pw = typeof decision.passphrase === 'string' ? decision.passphrase : '';
        if (!pw) {
          return { approved: false, reason: 'PASSPHRASE_REQUIRED' };
        }
        if (typeof verifyPassphrase === 'function') {
          const verified = await verifyPassphrase(pw);
          if (!verified) {
            return { approved: false, reason: 'PASSPHRASE_INVALID' };
          }
          if (Buffer.isBuffer(verified) || ArrayBuffer.isView(verified)) {
            derivedKeyBuf = Buffer.from(verified);
          } else {
            derivedKeyBuf = derivePassphraseKey(pw).key;
          }
        } else {
          derivedKeyBuf = derivePassphraseKey(pw).key;
        }
      }

      const lease = grantLease({
        vault: vaultName,
        sessionId,
        scope: VALID_SCOPES.has(decision.scope) ? decision.scope : safeScope,
        allowedTags: decision.allowedTags || [],
        ttlMs: decision.ttlMs != null ? decision.ttlMs : safeTtl,
        derivedKeyBuf,
        actor: 'human',
        reason,
        offTheRecord: Boolean(offTheRecord),
      });

      return { approved: true, lease };
    } finally {
      zeroBuffer(derivedKeyBuf);
    }
  }

  function getHookSessionState(sessionId) {
    const sid = sessionId && String(sessionId).trim() ? String(sessionId).trim().slice(0, 128) : '';
    if (!sid || !fs.existsSync(leasesFilePath)) {
      return null;
    }
    try {
      return withLeasesDb({ readOnly: true }, (db) => {
        try {
          const row = db
            .prepare(
              `SELECT session_id, radar_injected, baseline_revisions, last_nudged_invocation,
                      user_turn_count, last_prompt_hash, updated_at
               FROM hook_sessions
               WHERE session_id = ?`
            )
            .get(sid);
          if (!row) return null;
          return {
            sessionId: String(row.session_id),
            radarInjected: Number(row.radar_injected) === 1,
            baselineRevisions:
              row.baseline_revisions === null || row.baseline_revisions === undefined
                ? null
                : Number(row.baseline_revisions),
            lastNudgedInvocation: Number(row.last_nudged_invocation || 0),
            userTurnCount: Number(row.user_turn_count || 0),
            lastPromptHash:
              row.last_prompt_hash === null || row.last_prompt_hash === undefined
                ? null
                : String(row.last_prompt_hash),
            updatedAt: Number(row.updated_at || 0),
          };
        } catch {
          // intentional: pre-upgrade read-only leases.db may not yet contain hook_sessions
          return null;
        }
      });
    } catch {
      // intentional: hook session state lookup must fail open without breaking callers
      return null;
    }
  }

  function upsertHookSessionState(sessionId, patch = {}, opts = {}) {
    const sid = sessionId && String(sessionId).trim() ? String(sessionId).trim().slice(0, 128) : '';
    if (!sid) {
      return false;
    }
    const callEnv = opts?.env || undefined;
    if (
      isOffTheRecord(undefined, opts) ||
      isOffTheRecord(callEnv, { ...opts, sessionId: opts?.sessionId || sid })
    ) {
      return false;
    }

    const written = withLeasesDb({ readOnly: false }, (db) => {
      return withImmediateTx(db, () => {
        const now = Date.now();
        const activeOtr = db
          .prepare(
            `SELECT 1 FROM otr_sessions
             WHERE expires_at > ? AND (session_id = '*' OR session_id = ?)
             LIMIT 1`
          )
          .get(now, sid);
        if (activeOtr) {
          return false;
        }

        const existing = db
          .prepare(
            `SELECT radar_injected, baseline_revisions, last_nudged_invocation,
                    user_turn_count, last_prompt_hash, updated_at
             FROM hook_sessions
             WHERE session_id = ?`
          )
          .get(sid);

        const rawRadar = patch.radarInjected ?? patch.radar_injected;
        const radarInjected =
          rawRadar !== undefined ? (rawRadar ? 1 : 0) : (existing ? Number(existing.radar_injected) : 0);

        const hasBaseline =
          Object.hasOwn(patch, 'baselineRevisions') || Object.hasOwn(patch, 'baseline_revisions');
        const rawBaseline = Object.hasOwn(patch, 'baselineRevisions')
          ? patch.baselineRevisions
          : patch.baseline_revisions;
        const baselineRevisions = hasBaseline
          ? (rawBaseline === null || rawBaseline === undefined || !Number.isFinite(Number(rawBaseline))
              ? null
              : Math.trunc(Number(rawBaseline)))
          : (existing && existing.baseline_revisions !== null && existing.baseline_revisions !== undefined
              ? Math.trunc(Number(existing.baseline_revisions))
              : null);

        const rawLastNudged = patch.lastNudgedInvocation ?? patch.last_nudged_invocation;
        const lastNudgedInvocation =
          rawLastNudged !== undefined && Number.isFinite(Number(rawLastNudged))
            ? Math.max(0, Math.trunc(Number(rawLastNudged)))
            : (existing ? Number(existing.last_nudged_invocation || 0) : 0);

        const rawTurnCount = patch.userTurnCount ?? patch.user_turn_count;
        const userTurnCount =
          rawTurnCount !== undefined && Number.isFinite(Number(rawTurnCount))
            ? Math.max(0, Math.trunc(Number(rawTurnCount)))
            : (existing ? Number(existing.user_turn_count || 0) : 0);

        const hasPromptHash =
          Object.hasOwn(patch, 'lastPromptHash') || Object.hasOwn(patch, 'last_prompt_hash');
        const rawPromptHash = Object.hasOwn(patch, 'lastPromptHash')
          ? patch.lastPromptHash
          : patch.last_prompt_hash;
        const lastPromptHash = hasPromptHash
          ? (rawPromptHash === null || rawPromptHash === undefined || rawPromptHash === ''
              ? null
              : String(rawPromptHash))
          : (existing && existing.last_prompt_hash !== null && existing.last_prompt_hash !== undefined
              ? String(existing.last_prompt_hash)
              : null);

        const rawUpdated = patch.updatedAt ?? patch.updated_at;
        const updatedAt =
          rawUpdated !== undefined && Number.isFinite(Number(rawUpdated))
            ? Math.trunc(Number(rawUpdated))
            : now;

        db.prepare(
          `INSERT OR REPLACE INTO hook_sessions
           (session_id, radar_injected, baseline_revisions, last_nudged_invocation, user_turn_count, last_prompt_hash, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          sid,
          radarInjected,
          baselineRevisions,
          lastNudgedInvocation,
          userTurnCount,
          lastPromptHash,
          updatedAt
        );

        const totalRows = Number(db.prepare('SELECT COUNT(*) AS c FROM hook_sessions').get()?.c ?? 0);
        if (totalRows > MAX_HOOK_SESSIONS) {
          db.prepare(
            `DELETE FROM hook_sessions
             WHERE session_id IN (
               SELECT session_id FROM hook_sessions
               ORDER BY updated_at DESC, session_id DESC
               LIMIT -1 OFFSET ?
             )`
          ).run(MAX_HOOK_SESSIONS);
        }
        return true;
      });
    });

    return Boolean(written);
  }

  return {
    leasesPath: leasesFilePath,
    isOffTheRecord,
    assertWritableForSession,
    startOffTheRecordSession,
    stopOffTheRecordSession,
    getHookSessionState,
    upsertHookSessionState,
    grantLease,
    withWriteBarrier,
    checkAccess,
    getLeaseKey,
    listActiveLeases,
    revokeLease,
    panicLockAll,
    promptPassphraseInteractive,
    requestOutOfBandAccess,
  };
}
