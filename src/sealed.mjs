import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SlipdexError, resolveDataPaths } from './contracts.mjs';
import {
  generateSealedKeypair,
  generateSealedKeypairWithRawKey,
  rewrapSealedPrivateKey,
  sealPayload,
  unlockSealedPrivateKey,
  unlockSealedPrivateKeyWithRawKey,
  unsealPayload,
  zeroBuffer,
} from './crypto.mjs';

const IS_BUN = Boolean(globalThis.Bun);
const sqliteMod = IS_BUN ? await import('bun:sqlite') : await import('node:sqlite');

const SEALED_DDL = `
CREATE TABLE IF NOT EXISTS sealed_keys (
  key_id            TEXT PRIMARY KEY NOT NULL,
  algorithm         TEXT NOT NULL CHECK (algorithm = 'x25519-hkdf-chacha20poly1305'),
  public_key_raw    BLOB NOT NULL,
  encrypted_privkey BLOB NOT NULL,
  kdf_params_json   TEXT NOT NULL CHECK (json_valid(kdf_params_json)),
  created_at        INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sealed_entries (
  receipt    TEXT PRIMARY KEY NOT NULL,
  key_id     TEXT NOT NULL REFERENCES sealed_keys(key_id) ON DELETE RESTRICT,
  ciphertext BLOB NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_sealed_entries_key ON sealed_entries(key_id);

CREATE TRIGGER IF NOT EXISTS sealed_no_update BEFORE UPDATE ON sealed_entries
BEGIN SELECT RAISE(ABORT, 'append only'); END;

CREATE TRIGGER IF NOT EXISTS sealed_no_delete BEFORE DELETE ON sealed_entries
BEGIN SELECT RAISE(ABORT, 'append only'); END;
`;

function openSqliteHandle(filePath, { readOnly = false } = {}) {
  if (readOnly) {
    if (!fs.existsSync(filePath)) return null;
    if (IS_BUN) {
      return new sqliteMod.Database(filePath, { readonly: true, create: false });
    }
    return new sqliteMod.DatabaseSync(filePath, { readOnly: true });
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const db = IS_BUN
    ? new sqliteMod.Database(filePath, { create: true })
    : new sqliteMod.DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  return db;
}

function withImmediateTx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (rbErr) {
      if (err && typeof err === 'object') {
        err.rollbackCause = rbErr;
      }
      throw err;
    }
    throw err;
  }
}

function writeFileOwnerOnlyAtomic(filePath, dataBuf) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, dataBuf, { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    if (process.platform !== 'win32') {
      fs.chmodSync(filePath, 0o600);
    }
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      fs.unlinkSync(tmpPath);
    }
    throw err;
  }
}

function shredFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const stat = fs.statSync(filePath);
  const size = Math.max(stat.size, 32);
  const zeroes = Buffer.alloc(size, 0);
  const noise = crypto.randomBytes(size);
  try {
    fs.writeFileSync(filePath, noise, { mode: 0o600 });
    fs.writeFileSync(filePath, zeroes, { mode: 0o600 });
  } finally {
    zeroBuffer(noise);
    fs.unlinkSync(filePath);
  }
}

function parseKdfMeta(kdfParamsJson) {
  try {
    return JSON.parse(kdfParamsJson);
  } catch {
    return null;
  }
}

function decodeSealedPayload(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && parsed.v === 1 && typeof parsed.text === 'string') {
      return {
        text: parsed.text,
        capturedAt: typeof parsed.capturedAt === 'number' ? parsed.capturedAt : null,
      };
    }
  } catch {
    return { text: rawText, capturedAt: null };
  }
  return { text: rawText, capturedAt: null };
}

/**
 * Create a write-while-locked X25519 + ChaCha20-Poly1305 sealed journal controller.
 * @param {{ dataDir?: string, dbPath?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createSealedStore(opts = {}) {
  const { leaseManager = null } = opts;
  const paths = resolveDataPaths(opts);
  const dbFilePath = path.join(paths.sealedDir, 'sealed-journal.db');
  const bootstrapKeyPath = path.join(paths.sealedDir, '.bootstrap.key');

  let rwDb = null;

  function assertSealedWritable(options = {}) {
    const envOtr = String((opts.env || process.env)?.SLIPDEX_OFF_THE_RECORD || '').trim().toLowerCase();
    const active =
      Boolean(options?.offTheRecord) ||
      envOtr === '1' ||
      envOtr === 'true' ||
      envOtr === 'yes' ||
      Boolean(leaseManager?.isOffTheRecord?.(opts.env, { sessionId: options?.sessionId }));
    if (active) {
      throw new SlipdexError('OFF_THE_RECORD_ACTIVE', 'Sealed journal writes are blocked while off-the-record is active', {
        status: 403,
        exitCode: 1,
      });
    }
  }

  function ensureWritableDb() {
    if (!rwDb) {
      rwDb = openSqliteHandle(dbFilePath, { readOnly: false });
      rwDb.exec(SEALED_DDL);
    }
    return rwDb;
  }

  function withReadDb(fn) {
    if (rwDb) return fn(rwDb);
    const ro = openSqliteHandle(dbFilePath, { readOnly: true });
    if (!ro) return null;
    try {
      return fn(ro);
    } finally {
      ro.close();
    }
  }

  function getActiveKeyRow(db) {
    try {
      return db
        .prepare(
          'SELECT key_id, algorithm, public_key_raw, encrypted_privkey, kdf_params_json, created_at FROM sealed_keys ORDER BY created_at DESC LIMIT 1'
        )
        .get();
    } catch {
      return null;
    }
  }

  function readBootstrapKey() {
    if (!fs.existsSync(bootstrapKeyPath)) {
      throw new SlipdexError('BOOTSTRAP_KEY_MISSING', 'Sealed journal bootstrap key is missing', {
        status: 401,
      });
    }
    const raw = fs.readFileSync(bootstrapKeyPath);
    if (raw.byteLength !== 32) {
      zeroBuffer(raw);
      throw new SlipdexError('BOOTSTRAP_KEY_CORRUPT', 'Sealed journal bootstrap key has invalid length', {
        status: 500,
      });
    }
    return raw;
  }

  function isInitialized() {
    return Boolean(withReadDb((db) => Boolean(getActiveKeyRow(db))));
  }

  function hasHumanPassphrase() {
    return Boolean(
      withReadDb((db) => {
        const row = getActiveKeyRow(db);
        if (!row) return false;
        const meta = parseKdfMeta(row.kdf_params_json);
        return Boolean(meta && meta.kdf === 'scrypt');
      })
    );
  }

  function initialize(passphrase, options = {}) {
    assertSealedWritable(options);
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      throw new SlipdexError('INVALID_PASSPHRASE', 'Passphrase is required to initialize sealed journal', {
        status: 422,
        exitCode: 2,
      });
    }

    const db = ensureWritableDb();
    const txResult = withImmediateTx(db, () => {
      assertSealedWritable(options);
      const existing = getActiveKeyRow(db);

      if (!existing) {
        const generated = generateSealedKeypair(passphrase);
        const createdAt = Date.now();
        db.prepare(
          'INSERT INTO sealed_keys (key_id, algorithm, public_key_raw, encrypted_privkey, kdf_params_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(
          generated.keyId,
          generated.algorithm,
          generated.publicKeyRaw,
          generated.encryptedPrivkey,
          generated.kdfParamsJson,
          createdAt
        );
        return { keyId: generated.keyId, createdAt, rekeyed: false, shredBootstrap: false };
      }

      const meta = parseKdfMeta(existing.kdf_params_json);
      if (meta && meta.kdf === 'bootstrap-file') {
        const bootstrapKey = readBootstrapKey();
        try {
          const privKeyObj = unlockSealedPrivateKeyWithRawKey(
            Buffer.from(existing.encrypted_privkey),
            bootstrapKey,
            existing.key_id
          );
          const rewrapped = rewrapSealedPrivateKey(privKeyObj, passphrase, existing.key_id);
          db.prepare(
            'UPDATE sealed_keys SET encrypted_privkey = ?, kdf_params_json = ? WHERE key_id = ?'
          ).run(rewrapped.encryptedPrivkey, rewrapped.kdfParamsJson, existing.key_id);
        } finally {
          zeroBuffer(bootstrapKey);
        }
        return { keyId: existing.key_id, createdAt: existing.created_at, rekeyed: true, shredBootstrap: true };
      }

      throw new SlipdexError(
        'SEALED_ALREADY_INITIALIZED',
        'Sealed journal is already protected by a human passphrase',
        { status: 409 }
      );
    });

    if (txResult.shredBootstrap) {
      shredFile(bootstrapKeyPath);
    }
    return { keyId: txResult.keyId, createdAt: txResult.createdAt, rekeyed: txResult.rekeyed };
  }

  function append(plaintextUtf8, options = {}) {
    assertSealedWritable(options);
    if (typeof plaintextUtf8 !== 'string' || plaintextUtf8.length === 0) {
      throw new SlipdexError('INVALID_SEALED_ENTRY', 'Sealed entry plaintext must be a non-empty string', {
        status: 422,
        exitCode: 2,
      });
    }

    const db = ensureWritableDb();
    return withImmediateTx(db, () => {
      assertSealedWritable(options);
      let keyRow = getActiveKeyRow(db);

      if (!keyRow) {
        const bootstrapKey = crypto.randomBytes(32);
        try {
          writeFileOwnerOnlyAtomic(bootstrapKeyPath, bootstrapKey);
          const generated = generateSealedKeypairWithRawKey(bootstrapKey);
          const createdAt = Date.now();
          db.prepare(
            'INSERT INTO sealed_keys (key_id, algorithm, public_key_raw, encrypted_privkey, kdf_params_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(
            generated.keyId,
            generated.algorithm,
            generated.publicKeyRaw,
            generated.encryptedPrivkey,
            generated.kdfParamsJson,
            createdAt
          );
          keyRow = {
            key_id: generated.keyId,
            public_key_raw: generated.publicKeyRaw,
          };
        } finally {
          zeroBuffer(bootstrapKey);
        }
      }

      const envelope = JSON.stringify({
        v: 1,
        text: plaintextUtf8,
        capturedAt: Date.now(),
      });
      const ciphertext = sealPayload(envelope, Buffer.from(keyRow.public_key_raw), keyRow.key_id);
      const receipt = `rcpt_${crypto.randomBytes(16).toString('hex')}`;

      db.prepare('INSERT INTO sealed_entries (receipt, key_id, ciphertext) VALUES (?, ?, ?)').run(
        receipt,
        keyRow.key_id,
        ciphertext
      );

      return { receipt, keyId: keyRow.key_id };
    });
  }

  function unlockAndRead(passphrase, options = {}) {
    const { receipt = null, allowBootstrap = false } = options || {};
    const result = withReadDb((db) => {
      const activeKeyRow = getActiveKeyRow(db);
      if (!activeKeyRow) {
        return [];
      }

      const keyCache = new Map();
      const entries = [];
      let bootstrapKey = null;

      function unlockKeyRow(keyRow) {
        const cached = keyCache.get(keyRow.key_id);
        if (cached) return cached;
        const meta = parseKdfMeta(keyRow.kdf_params_json);
        let privKeyObj;
        if (meta && meta.kdf === 'bootstrap-file') {
          if (!allowBootstrap) {
            throw new SlipdexError(
              'SEALED_BOOTSTRAP_REQUIRES_HUMAN_UI',
              'Sealed journal uses a temporary bootstrap key; pass allowBootstrap: true in human UI or call initialize(passphrase)',
              { status: 401 }
            );
          }
          if (!bootstrapKey) {
            bootstrapKey = readBootstrapKey();
          }
          privKeyObj = unlockSealedPrivateKeyWithRawKey(
            Buffer.from(keyRow.encrypted_privkey),
            bootstrapKey,
            keyRow.key_id
          );
        } else {
          if (typeof passphrase !== 'string' || passphrase.length === 0) {
            throw new SlipdexError('SEALED_PASSPHRASE_REQUIRED', 'Human passphrase required to unlock sealed entries', {
              status: 401,
            });
          }
          privKeyObj = unlockSealedPrivateKey(
            Buffer.from(keyRow.encrypted_privkey),
            passphrase,
            keyRow.kdf_params_json,
            keyRow.key_id
          );
        }
        keyCache.set(keyRow.key_id, privKeyObj);
        return privKeyObj;
      }

      try {
        // Authenticate active key before querying entries to prevent empty-vs-nonempty existence oracles
        unlockKeyRow(activeKeyRow);

        let rows;
        try {
          rows = receipt
            ? db.prepare('SELECT receipt, key_id, ciphertext FROM sealed_entries WHERE receipt = ?').all(receipt)
            : db.prepare('SELECT receipt, key_id, ciphertext FROM sealed_entries ORDER BY rowid ASC').all();
        } catch {
          return [];
        }

        for (const row of rows) {
          let privKeyObj = keyCache.get(row.key_id);
          if (!privKeyObj) {
            const keyRow = db
              .prepare('SELECT key_id, encrypted_privkey, kdf_params_json FROM sealed_keys WHERE key_id = ?')
              .get(row.key_id);
            if (!keyRow) {
              throw new SlipdexError('SEALED_KEY_NOT_FOUND', `Missing sealed key ${row.key_id}`, { status: 404 });
            }
            privKeyObj = unlockKeyRow(keyRow);
          }

          const rawText = unsealPayload(Buffer.from(row.ciphertext), privKeyObj, row.key_id);
          const decoded = decodeSealedPayload(rawText);
          entries.push({
            receipt: row.receipt,
            keyId: row.key_id,
            text: decoded.text,
            capturedAt: decoded.capturedAt,
          });
        }
        return entries;
      } finally {
        keyCache.clear();
        zeroBuffer(bootstrapKey);
      }
    });

    return result ?? [];
  }

  function close() {
    if (rwDb) {
      rwDb.close();
      rwDb = null;
    }
  }

  return {
    dbPath: dbFilePath,
    isInitialized,
    hasHumanPassphrase,
    initialize,
    rekey: initialize,
    append,
    unlockAndRead,
    close,
  };
}
