import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

import { openSqlite } from '../src/driver.mjs';
import { foldTurkish, redactSecrets } from '../src/contracts.mjs';
import { classifyIngest, enforceSecretGuard } from '../src/classifier.mjs';
import { createSlipdexStore } from '../src/store.mjs';
import { migrateLegacyBrainDb } from '../src/migrate.mjs';
import {
  decryptAead,
  derivePassphraseKey,
  encryptAead,
  generateSealedKeypair,
  sealPayload,
  unlockSealedPrivateKey,
  unsealPayload,
} from '../src/crypto.mjs';
import { createSealedStore } from '../src/sealed.mjs';
import { createProfileStore } from '../src/profile.mjs';
import { createLeaseManager } from '../src/leases.mjs';
import { exportExternal, importExternal } from '../src/interop.mjs';
import {
  compileForkCapsule,
  discoverSessions,
  distillTurnToSlip,
  readSessionTimeline,
} from '../src/sessions.mjs';
import { runMcpStdioServer, setupMcpClient } from '../src/mcp.mjs';
import { exportStaticStudio, startStudioServer } from '../src/server.mjs';
import { seedDemoWorkspace } from '../src/demo-seed.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLIPDEX_BIN = path.join(REPO_ROOT, 'bin', 'slipdex.mjs');
const BRAIN_SHIM_BIN = path.join(REPO_ROOT, 'bin', 'brain-shim.mjs');

function makeTempDir(prefix = 'slipdex-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createStack(dataDir) {
  const leaseManager = createLeaseManager({ dataDir });
  const profileStore = createProfileStore({ dataDir, leaseManager });
  const sealedStore = createSealedStore({ dataDir });
  const store = createSlipdexStore({ dataDir, leaseManager, profileStore, sealedStore });
  return {
    leaseManager,
    profileStore,
    sealedStore,
    store,
    close() {
      store.close();
      profileStore.close();
      sealedStore.close();
    },
  };
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in test payload: ${err.message}`);
  }
}

async function runMcpRequests(stack, requests, { framed = false, customSessionDirs = [] } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (chunk) => chunks.push(Buffer.from(chunk)));

  const serverPromise = runMcpStdioServer({
    store: stack.store,
    profileStore: stack.profileStore,
    leaseManager: stack.leaseManager,
    customSessionDirs,
    input,
    output,
  });

  for (const req of requests) {
    const json = JSON.stringify(req);
    if (framed) {
      input.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      input.write(`${json}\n`);
    }
  }
  input.end();
  await serverPromise;

  const raw = Buffer.concat(chunks).toString('utf8');
  if (!framed) {
    return raw
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => parseJsonSafe(line));
  }

  const parsed = [];
  let offset = 0;
  const buf = Buffer.concat(chunks);
  while (offset < buf.length) {
    const headerEnd = buf.indexOf('\r\n\r\n', offset);
    assert.ok(headerEnd > offset, 'MCP Content-Length frame must include CRLF header delimiter');
    const header = buf.subarray(offset, headerEnd).toString('ascii');
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    assert.ok(match, 'MCP framed response must include Content-Length header');
    const len = Number(match[1]);
    const bodyStart = headerEnd + 4;
    const body = buf.subarray(bodyStart, bodyStart + len).toString('utf8');
    parsed.push(parseJsonSafe(body));
    offset = bodyStart + len;
  }
  return parsed;
}

function rawHttpRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const parts = [];
        res.on('data', (d) => parts.push(Buffer.from(d)));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(parts).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

function readAllFilesRecursive(dir) {
  let acc = '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      acc += readAllFilesRecursive(full);
    } else if (entry.isFile()) {
      acc += fs.readFileSync(full, 'utf8') + '\n';
    }
  }
  return acc;
}

test('Canary isolation excludes gated vault, share=0 profile, and sealed-journal across all 8 agent surfaces', async () => {
  const tmp = makeTempDir('slipdex-canary-');
  const dataDir = path.join(tmp, 'data');
  const stack = createStack(dataDir);

  const CANARY_OPS = 'CANARY_GATED_OPS_948172_NEVER_LEAK';
  const CANARY_PROFILE = 'canary-private-552910@example.test';
  const CANARY_SEALED = 'CANARY_SEALED_JOURNAL_773641_OPAQUE';
  const allCanaries = [CANARY_OPS, CANARY_PROFILE, CANARY_SEALED];

  try {
    // Default recall (noTouch=false) on an uninitialized empty directory must succeed with 0 disk files created
    const emptyRecall = stack.store.recallSlips('anything');
    assert.equal(emptyRecall.hits.length, 0);
    assert.equal(fs.existsSync(path.join(dataDir, 'catalog.db')), false, 'Empty recall must not create catalog.db');
    assert.equal(fs.existsSync(path.join(dataDir, 'vaults', 'engineering.db')), false, 'Empty recall must not create orphan engineering.db');
    stack.store.rememberSlip(
      {
        kind: 'pattern',
        domain: 'database',
        text: 'Use keyset cursor pagination instead of deep SQL OFFSET queries.',
        tags: ['sqlite', 'pagination'],
        pinned: true,
      },
      { actor: 'human', sessionId: 'human-1', harness: 'web-ui' }
    );

    stack.store.ensureVault('ops', { mode: 'on-demand', encryptionTier: 'gated' });
    stack.store.rememberSlip(
      {
        vault: 'ops',
        kind: 'fact',
        domain: 'ops',
        text: `Internal browser account metadata ${CANARY_OPS} kept gated.`,
      },
      { actor: 'human', sessionId: 'human-1', harness: 'web-ui' }
    );

    stack.profileStore.setCardEnabled(true, { actor: 'human' });
    stack.profileStore.setField('timezone', 'Europe/Istanbul', {
      shareWithAgents: true,
      confirmShare: true,
      actor: 'human',
    });
    stack.profileStore.setField('email', CANARY_PROFILE, {
      shareWithAgents: false,
      actor: 'human',
    });

    const sealedReceipt = stack.sealedStore.append(`Private note ${CANARY_SEALED}`);
    assert.ok(sealedReceipt.receipt.length >= 8);

    const agentCtx = { actor: 'agent', sessionId: 'agent-canary', harness: 'codex' };

    const recallDefault = stack.store.recallSlips(CANARY_OPS, { ctx: agentCtx, noTouch: true });
    const recallExplicitOps = stack.store.recallSlips(CANARY_OPS, { vault: 'ops', ctx: agentCtx, noTouch: true });
    const recallSealed = stack.store.recallSlips(CANARY_SEALED, { vault: 'sealed-journal', ctx: agentCtx, noTouch: true });
    const recallProfile = stack.store.recallSlips(CANARY_PROFILE, { ctx: agentCtx, noTouch: true });
    const pack = stack.store.buildContextPack(`${CANARY_OPS} ${CANARY_SEALED} pagination`, { budget: 1200, ctx: agentCtx });
    const packExplicitOps = stack.store.buildContextPack(CANARY_OPS, { vault: 'ops', budget: 800, ctx: agentCtx });
    const stats = stack.store.getStats({ ctx: agentCtx });
    const audit = stack.store.runAudit({ ctx: agentCtx });
    const graph = stack.store.getGraph({ query: CANARY_OPS, ctx: agentCtx });
    const vaultsWithSealed = stack.store.listVaults({ includeSealed: true, sessionContext: agentCtx });

    assert.equal(recallExplicitOps.hits.length, 0);
    assert.equal(recallExplicitOps.vaultsQueried.length, 0);
    assert.equal(packExplicitOps.vaultsQueried.length, 0);
    assert.throws(
      () =>
        exportExternal({
          store: stack.store,
          profileStore: stack.profileStore,
          targetPath: path.join(tmp, 'ops-denied.jsonl'),
          format: 'native-jsonl',
          vault: 'ops',
          ctx: agentCtx,
        }),
      (err) => err.code === 'VAULT_LEASE_REQUIRED'
    );

    assert.throws(
      () => stack.store.ensureVault('drop-box', { mode: 'write-only', encryptionTier: 'open' }),
      /constraint failed|write-only/i
    );
    assert.throws(
      () => stack.store.listSlips({ vault: 'sealed-journal', ctx: agentCtx }),
      (err) => err.code === 'VAULT_ACCESS_DENIED'
    );

    const sealedMeta = vaultsWithSealed.find((v) => v.name === 'sealed-journal');
    assert.ok(sealedMeta, 'includeSealed should expose locked metadata row for UI rail');
    assert.equal('slipCount' in sealedMeta, false, 'sealed-journal must omit slipCount when locked');
    assert.equal(stats.vaults.some((v) => v.name === 'sealed-journal' || v.name === 'ops'), false);
    assert.deepEqual(pack.sharedProfile, { timezone: 'Europe/Istanbul' });
    assert.ok(pack.markdown.includes('## Shared profile\n{"timezone":"Europe/Istanbul"}'));

    const jsonlOut = path.join(tmp, 'export.jsonl');
    exportExternal({
      store: stack.store,
      profileStore: stack.profileStore,
      targetPath: jsonlOut,
      format: 'native-jsonl',
      includeSharedProfile: true,
      ctx: agentCtx,
    });
    const jsonlText = fs.readFileSync(jsonlOut, 'utf8');

    const obsidianDir = path.join(tmp, 'obsidian-out');
    exportExternal({
      store: stack.store,
      profileStore: stack.profileStore,
      targetPath: obsidianDir,
      format: 'obsidian',
      includeSharedProfile: true,
      ctx: agentCtx,
    });
    const obsidianText = readAllFilesRecursive(obsidianDir);

    const mcpReplies = await runMcpRequests(stack, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slipdex_recall', arguments: { query: CANARY_OPS, vault: 'ops' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'slipdex_context_pack', arguments: { query: 'pagination', includeSharedProfile: true } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'slipdex_vault_status', arguments: {} } },
    ]);
    assert.equal(mcpReplies.length, 3);
    const mcpRecallPayload = JSON.parse(mcpReplies[0].result.content[0].text);
    const mcpPackPayload = JSON.parse(mcpReplies[1].result.content[0].text);
    const mcpStatusPayload = JSON.parse(mcpReplies[2].result.content[0].text);
    assert.equal(mcpRecallPayload.hits.length, 0);
    const mcpText = JSON.stringify({
      recall: { vaultsQueried: mcpRecallPayload.vaultsQueried, hits: mcpRecallPayload.hits },
      pack: {
        vaultsQueried: mcpPackPayload.vaultsQueried,
        sharedProfile: mcpPackPayload.sharedProfile,
        sections: mcpPackPayload.sections,
        markdown: mcpPackPayload.markdown,
      },
      status: mcpStatusPayload,
    });
    assert.ok(mcpText.includes('Europe/Istanbul'));

    assert.equal(recallDefault.hits.length, 0);
    assert.equal(recallSealed.hits.length, 0);
    assert.equal(recallProfile.hits.length, 0);

    const surfaces = [
      [
        'recall',
        JSON.stringify({
          default: { vaultsQueried: recallDefault.vaultsQueried, hits: recallDefault.hits },
          sealed: { vaultsQueried: recallSealed.vaultsQueried, hits: recallSealed.hits },
          profile: { vaultsQueried: recallProfile.vaultsQueried, hits: recallProfile.hits },
        }),
      ],
      ['context-pack-md', pack.markdown],
      [
        'context-pack-json',
        JSON.stringify({
          vaultsQueried: pack.vaultsQueried,
          sharedProfile: pack.sharedProfile,
          sections: pack.sections,
          markdown: pack.markdown,
        }),
      ],
      ['stats', JSON.stringify(stats)],
      ['audit', JSON.stringify(audit)],
      ['export-jsonl', jsonlText],
      ['export-obsidian', obsidianText],
      ['graph', JSON.stringify(graph)],
      ['mcp', mcpText],
    ];

    for (const [surfaceName, payload] of surfaces) {
      for (const canary of allCanaries) {
        assert.equal(
          payload.includes(canary),
          false,
          `Canary "${canary}" leaked on surface "${surfaceName}"`
        );
      }
    }
  } finally {
    stack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI enforces forbidden password flags, unknown flag exit 2, tag splitting, stdin literal $, BRAIN-001 redaction, and brain shim', () => {
  const tmp = makeTempDir('slipdex-cli-');
  const dataDir = path.join(tmp, 'data');
  const env = { ...process.env, SLIPDEX_HOME: dataDir };

  try {
    const pwRes = spawnSync(process.execPath, [SLIPDEX_BIN, 'unlock', 'ops', '--password', 'hunter2'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(pwRes.status, 2);
    assert.match(pwRes.stderr, /password|passphrase|forbidden/i);

    const pwEqRes = spawnSync(process.execPath, [SLIPDEX_BIN, 'sealed', 'read', '--passphrase=hunter2'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(pwEqRes.status, 2);
    assert.equal(fs.existsSync(path.join(dataDir, 'catalog.db')), false);

    const unknownRes = spawnSync(
      process.execPath,
      [SLIPDEX_BIN, 'handoff', 'save', '--goal', 'Ship v0.1', '--state', 'done'],
      { encoding: 'utf8', env }
    );
    assert.equal(unknownRes.status, 2);
    assert.match(unknownRes.stderr, /unknown flag|--state/i);

    const tagStdinRes = spawnSync(
      process.execPath,
      [
        SLIPDEX_BIN,
        'gotcha',
        '--stdin',
        '--domain',
        'shell',
        '--tags',
        'alpha beta,gamma;delta',
        '--tag',
        'epsilon',
        '--fix',
        'Pipe sensitive text over stdin',
        '--json',
      ],
      {
        encoding: 'utf8',
        env,
        input: 'Keep $5 price and $HOME literal without PowerShell variable expansion.',
      }
    );
    assert.equal(tagStdinRes.status, 0, tagStdinRes.stderr);
    const saved = JSON.parse(tagStdinRes.stdout);
    assert.equal(saved.action, 'inserted');
    assert.ok(saved.slip.text.includes('$5 price and $HOME'));
    assert.deepEqual(saved.slip.tags, ['alpha', 'beta', 'gamma', 'delta', 'epsilon']);

    const syntheticSecret = ['sk', 'proj', 'SyntheticCliTestToken998877665544332211'].join('-');
    const secRes = spawnSync(
      process.execPath,
      [SLIPDEX_BIN, 'remember', '--stdin', '--json'],
      {
        encoding: 'utf8',
        env,
        input: `Do not persist ${syntheticSecret} in memory stores`,
      }
    );
    assert.equal(secRes.status, 1);
    const combinedOut = `${secRes.stdout}\n${secRes.stderr}`;
    assert.ok(combinedOut.includes('sha256='), 'BRAIN-001 rejection must report SHA-256 fingerprint');
    assert.equal(combinedOut.includes(syntheticSecret), false, 'BRAIN-001 rejection must never echo raw secret');

    const shimRes = spawnSync(
      process.execPath,
      [BRAIN_SHIM_BIN, 'recall', 'PowerShell', '--json'],
      { encoding: 'utf8', env }
    );
    assert.equal(shimRes.status, 0, shimRes.stderr);
    assert.match(shimRes.stderr, /deprecated/i);
    const shimPayload = parseJsonSafe(shimRes.stdout);
    assert.equal(shimPayload.hits.length, 1);
    assert.ok(shimPayload.hits[0].text.includes('$5'));

    const agentEscalateHuman = spawnSync(
      process.execPath,
      [SLIPDEX_BIN, 'remember', 'Agent trying to spoof human flag', '--human', '--json'],
      { encoding: 'utf8', env: { ...env, ANTIGRAVITY_CONVERSATION_ID: 'conv-spoof-1' } }
    );
    assert.equal(agentEscalateHuman.status, 1);
    assert.match(`${agentEscalateHuman.stdout}\n${agentEscalateHuman.stderr}`, /HUMAN_TTY_REQUIRED/i);

    const agentEscalateGrant = spawnSync(
      process.execPath,
      [SLIPDEX_BIN, 'lease', 'grant', 'ops', '--json'],
      { encoding: 'utf8', env: { ...env, CODEX_THREAD_ID: 'thr-spoof-2' } }
    );
    assert.equal(agentEscalateGrant.status, 1);
    assert.match(`${agentEscalateGrant.stdout}\n${agentEscalateGrant.stderr}`, /HUMAN_TTY_REQUIRED/i);

    const tmpLm = createLeaseManager({ dataDir });
    tmpLm.grantLease({ vault: 'ops', sessionId: 'other-secret-session-777', scope: 'read', ttlMs: 60_000, actor: 'human' });
    const agentLeaseList = spawnSync(
      process.execPath,
      [SLIPDEX_BIN, 'lease', 'list', '--json'],
      { encoding: 'utf8', env: { ...env, CODEX_THREAD_ID: 'thr-caller-999' } }
    );
    assert.equal(agentLeaseList.status, 0);
    assert.equal(agentLeaseList.stdout.includes('other-secret-session-777'), false, 'Agent lease list must never disclose other session IDs');

    const pemBegin = `-----${['BEGIN', 'ENCRYPTED', 'PRIVATE', 'KEY'].join(' ')}-----`;
    const pemEnd = `-----${['END', 'ENCRYPTED', 'PRIVATE', 'KEY'].join(' ')}-----`;
    const pemSample = [
      pemBegin,
      'MIIFDjBABgkqhkiG9w0BBQ0wMzAbBgkqhkiG9w0BBQwwDgQISyntheticEncryptedBody',
      pemEnd,
    ].join('\n');
    const serializedJsonWithPem = JSON.stringify({ note: pemSample, trailingField: 'must-remain-valid-json' });
    const redactedJson = redactSecrets(serializedJsonWithPem);
    assert.equal(redactedJson.includes('MIIFDjBABgkqhkiG9w0BBQ0wMzAbBgkqhkiG9w0BBQwwDgQISyntheticEncryptedBody'), false);
    const reparsed = parseJsonSafe(redactedJson);
    assert.equal(reparsed.trailingField, 'must-remain-valid-json');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Pre-ingest classifier routes hobby and PII properly and profileStore enforces double-lock and re-consent', () => {
  const tmp = makeTempDir('slipdex-profile-');
  const dataDir = path.join(tmp, 'data');
  const stack = createStack(dataDir);

  try {
    const hobby = classifyIngest({
      text: 'SillyTavern character_card_v2 roleplay persona card tips',
      targetVault: 'engineering',
    });
    assert.equal(hobby.action, 'redirect-vault');
    assert.equal(hobby.targetVault, 'hobby');

    const hobbyWrite = stack.store.rememberSlip(
      { text: 'SillyTavern st card lorebook ordering tricks', vault: 'engineering' },
      { actor: 'agent', sessionId: 's-hobby', harness: 'codex' }
    );
    assert.equal(hobbyWrite.vault, 'hobby');
    assert.equal(stack.store.recallSlips('SillyTavern', { noTouch: true }).hits.length, 0);

    const piiWrite = stack.store.rememberSlip(
      { text: 'My email is engineer@example.test' },
      { actor: 'agent', sessionId: 's-pii', harness: 'antigravity' }
    );
    assert.equal(piiWrite.action, 'profile-candidate');
    assert.equal(piiWrite.vault, 'personal-profile');

    const humanViewBefore = stack.profileStore.getHumanView();
    assert.equal(humanViewBefore.candidates.length, 1);
    assert.equal(humanViewBefore.candidates[0].field, 'email');

    assert.throws(
      () =>
        stack.store.rememberSlip(
          { text: 'My timezone is Europe/Istanbul and always set PRAGMA foreign_keys = ON in SQLite' },
          { actor: 'agent' }
        ),
      (err) => err.code === 'PROFILE_REVIEW_REQUIRED'
    );

    const sysRule = stack.store.rememberSlip(
      { text: 'Cron jobs run in Europe/Istanbul across scheduled containers' },
      { actor: 'agent' }
    );
    assert.equal(sysRule.action, 'inserted');
    assert.equal(sysRule.vault, 'engineering');

    stack.profileStore.setField('timezone', 'Europe/Istanbul', {
      shareWithAgents: true,
      confirmShare: true,
      actor: 'human',
    });
    assert.equal(stack.profileStore.getAgentProjection(), null, 'card_enabled=0 must suppress all shared fields');
    assert.equal(stack.profileStore.formatMarkdownProjection(), '');

    stack.profileStore.setCardEnabled(true, { actor: 'human' });
    assert.deepEqual(stack.profileStore.getAgentProjection(), { timezone: 'Europe/Istanbul' });
    assert.equal(
      stack.profileStore.formatMarkdownProjection(),
      '## Shared profile\n{"timezone":"Europe/Istanbul"}'
    );

    stack.profileStore.setField('timezone', 'UTC', { actor: 'human' });
    assert.equal(
      stack.profileStore.getAgentProjection(),
      null,
      'Changing field value without confirmShare must reset share_with_agents to 0'
    );

    stack.profileStore.setField('timezone', 'America/New_York', {
      shareWithAgents: true,
      confirmShare: true,
      actor: 'human',
    });
    assert.deepEqual(stack.profileStore.getAgentProjection(), { timezone: 'America/New_York' });

    const secretToken = ['ghp', 'SyntheticProfileGuardToken1234567890ABCD'].join('_');
    assert.throws(
      () => enforceSecretGuard(`Token ${secretToken}`),
      (err) => err.code === 'BRAIN_001_SECRET_BLOCKED' && !err.message.includes(secretToken)
    );
  } finally {
    stack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Sealed journal & crypto enforce X25519/ChaCha20-Poly1305 AEAD, tamper rejection, triggers, and bootstrap rekey', () => {
  const tmp = makeTempDir('slipdex-sealed-');
  const dataDir = path.join(tmp, 'data');
  const sealedStore = createSealedStore({ dataDir });

  try {
    const derived = derivePassphraseKey('strong-local-passphrase');
    const aad = Buffer.from('unit-aad-v1', 'utf8');
    const blob = encryptAead(Buffer.from('classified payload', 'utf8'), derived.key, aad);
    assert.equal(decryptAead(blob, derived.key, aad).toString('utf8'), 'classified payload');

    const tampered = Buffer.from(blob);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => decryptAead(tampered, derived.key, aad), (err) => err.code === 'DECRYPT_FAILED' && err.status === 401);
    assert.throws(
      () => decryptAead(blob, derived.key, Buffer.from('wrong-aad', 'utf8')),
      (err) => err.code === 'DECRYPT_FAILED' && err.status === 401
    );

    const kp = generateSealedKeypair('seal-pass-1');
    const sealedBytes = sealPayload('asymmetric test body', kp.publicKeyRaw, kp.keyId);
    const privKey = unlockSealedPrivateKey(kp.encryptedPrivkey, 'seal-pass-1', kp.kdfParamsJson, kp.keyId);
    assert.equal(unsealPayload(sealedBytes, privKey, kp.keyId), 'asymmetric test body');

    const tamperedSealed = Buffer.from(sealedBytes);
    tamperedSealed[tamperedSealed.length - 2] ^= 0x01;
    assert.throws(
      () => unsealPayload(tamperedSealed, privKey, kp.keyId),
      (err) => err.code === 'DECRYPT_FAILED' && err.status === 401
    );

    const rec1 = sealedStore.append('First sealed entry written while locked');
    assert.ok(rec1.receipt && rec1.keyId);
    const bootstrapKeyPath = path.join(dataDir, 'sealed', '.bootstrap.key');
    assert.equal(fs.existsSync(bootstrapKeyPath), true);

    const rawDb = openSqlite(sealedStore.dbPath, { readOnly: false });
    try {
      assert.throws(
        () => rawDb.exec("UPDATE sealed_entries SET ciphertext = X'00'"),
        /append only/
      );
      assert.throws(
        () => rawDb.exec('DELETE FROM sealed_entries'),
        /append only/
      );
    } finally {
      rawDb.close();
    }

    sealedStore.initialize('human-master-passphrase-2026');
    assert.equal(sealedStore.hasHumanPassphrase(), true);
    assert.equal(fs.existsSync(bootstrapKeyPath), false, 'Bootstrap key must be shredded after passphrase rekey');

    const rec2 = sealedStore.append('Second sealed entry appended while locked after rekey');
    assert.throws(
      () => sealedStore.unlockAndRead('wrong-passphrase'),
      (err) => err.status === 401
    );

    const entries = sealedStore.unlockAndRead('human-master-passphrase-2026');
    assert.equal(entries.length, 2);
    assert.equal(entries[0].receipt, rec1.receipt);
    assert.equal(entries[0].text, 'First sealed entry written while locked');
    assert.equal(entries[1].receipt, rec2.receipt);
    assert.equal(entries[1].text, 'Second sealed entry appended while locked after rekey');
  } finally {
    sealedStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Out-of-band session leases enforce scope, tags, TTL expiry, panicLockAll, and off-the-record zero WAL writes', async () => {
  const tmp = makeTempDir('slipdex-leases-');
  const dataDir = path.join(tmp, 'data');
  const stack = createStack(dataDir);

  try {
    stack.store.ensureVault('ops', { mode: 'on-demand', encryptionTier: 'gated' });
    const seedSlip = stack.store.rememberSlip(
      { vault: 'ops', text: 'Deployment checklist for staging runners', tags: ['deploy'] },
      { actor: 'human', sessionId: 'human-1', harness: 'web-ui' }
    );
    const restrictedSlip = stack.store.rememberSlip(
      { vault: 'ops', text: 'Restricted billing ledger rotation checklist', tags: ['billing'], pinned: true },
      { actor: 'human', sessionId: 'human-1', harness: 'web-ui' }
    );

    const deniedBefore = stack.leaseManager.checkAccess({
      vault: 'ops',
      mode: 'on-demand',
      encryptionTier: 'gated',
      sessionId: 'agent-sess-1',
      explicitVault: true,
      operation: 'read',
      tags: ['deploy'],
    });
    assert.equal(deniedBefore.allowed, false);

    const oob = await stack.leaseManager.requestOutOfBandAccess({
      vault: 'ops',
      reason: 'Verify staging checklist',
      sessionId: 'agent-sess-1',
      ttlMs: 1100,
      nonInteractiveApproveForTest: {
        approved: true,
        scope: 'read',
        allowedTags: ['deploy'],
        ttlMs: 1100,
      },
    });
    assert.equal(oob.approved, true);
    assert.ok(oob.lease.leaseId);

    const okRead = stack.leaseManager.checkAccess({
      vault: 'ops',
      mode: 'on-demand',
      encryptionTier: 'gated',
      sessionId: 'agent-sess-1',
      explicitVault: true,
      operation: 'read',
      tags: ['deploy'],
    });
    assert.equal(okRead.allowed, true);

    const scopedRecall = stack.store.recallSlips('checklist', {
      vault: 'ops',
      noTouch: true,
      ctx: { actor: 'agent', sessionId: 'agent-sess-1' },
    });
    assert.equal(scopedRecall.hits.length, 1);
    assert.equal(scopedRecall.hits[0].id, seedSlip.slip.id);

    const scopedPack = stack.store.buildContextPack('checklist', {
      vault: 'ops',
      budget: 800,
      ctx: { actor: 'agent', sessionId: 'agent-sess-1' },
    });
    assert.equal(scopedPack.markdown.includes('billing ledger'), false);
    assert.throws(
      () => stack.store.getSlip('ops', restrictedSlip.slip.id, { actor: 'agent', sessionId: 'agent-sess-1' }),
      (err) => err.code === 'VAULT_LEASE_REQUIRED'
    );
    const scopedStats = stack.store.getStats({ vault: 'ops', ctx: { actor: 'agent', sessionId: 'agent-sess-1' } });
    assert.equal(scopedStats.vaults[0].activeCount, 1, 'Tag-scoped lease stats must count only authorized slips');

    const denyWrite = stack.leaseManager.checkAccess({
      vault: 'ops',
      mode: 'on-demand',
      encryptionTier: 'gated',
      sessionId: 'agent-sess-1',
      explicitVault: true,
      operation: 'write',
      tags: ['deploy'],
    });
    assert.equal(denyWrite.allowed, false);

    const denyTag = stack.leaseManager.checkAccess({
      vault: 'ops',
      mode: 'on-demand',
      encryptionTier: 'gated',
      sessionId: 'agent-sess-1',
      explicitVault: true,
      operation: 'read',
      tags: ['billing'],
    });
    assert.equal(denyTag.allowed, false);

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const afterExpiry = stack.leaseManager.checkAccess({
      vault: 'ops',
      mode: 'on-demand',
      encryptionTier: 'gated',
      sessionId: 'agent-sess-1',
      explicitVault: true,
      operation: 'read',
      tags: ['deploy'],
    });
    assert.equal(afterExpiry.allowed, false, 'Lease must expire after ttlMs');

    const keyBuf = crypto.randomBytes(32);
    const encLease = stack.leaseManager.grantLease({
      vault: 'ops',
      sessionId: 'agent-sess-2',
      scope: 'read-write',
      ttlMs: 60_000,
      derivedKeyBuf: keyBuf,
      actor: 'human',
    });
    assert.equal(stack.leaseManager.listActiveLeases().length, 1);

    const peerProcessLeaseManager = createLeaseManager({ dataDir });
    const hydratedKey = peerProcessLeaseManager.getLeaseKey(encLease.leaseId);
    assert.ok(hydratedKey && Buffer.compare(hydratedKey, keyBuf) === 0, 'Separate CLI/MCP process must hydrate active wrapped lease key');
    const wrapKeyFile = path.join(dataDir, 'runtime', '.lease-wrap.key');
    assert.equal(fs.existsSync(wrapKeyFile), true);

    const panic = stack.leaseManager.panicLockAll();
    assert.equal(panic.clearedLeases, 1);
    assert.equal(stack.leaseManager.listActiveLeases().length, 0);
    assert.equal(fs.existsSync(wrapKeyFile), false, 'PANIC LOCK ALL must shred .lease-wrap.key');
    assert.equal(peerProcessLeaseManager.getLeaseKey(encLease.leaseId), null);

    const otr = stack.leaseManager.startOffTheRecordSession({ sessionId: 'agent-otr', ttlMs: 60_000 });
    const otrOther = stack.leaseManager.startOffTheRecordSession({ sessionId: 'agent-otr-2', ttlMs: 60_000 });
    assert.ok(otr.sessionToken);
    assert.ok(otrOther.sessionToken);
    assert.equal(stack.leaseManager.isOffTheRecord(undefined, { sessionId: 'agent-otr' }), true);
    assert.throws(
      () => stack.leaseManager.stopOffTheRecordSession({ sessionId: 'agent-otr', actor: 'agent' }),
      (err) => err.code === 'OFF_THE_RECORD_MONOTONIC'
    );
    stack.leaseManager.stopOffTheRecordSession({ sessionId: 'agent-otr-2', actor: 'human' });
    assert.equal(stack.leaseManager.isOffTheRecord(undefined, { sessionId: 'agent-otr-2' }), false);
    assert.equal(
      stack.leaseManager.isOffTheRecord(undefined, { sessionId: 'agent-otr' }),
      true,
      'Stopping one scoped OTR session must never clear another active OTR session'
    );

    assert.throws(
      () => stack.store.rememberSlip({ text: 'Must not persist during OTR' }, { actor: 'agent', sessionId: 'agent-otr' }),
      (err) => err.code === 'OFF_THE_RECORD_ACTIVE'
    );

    // Caller in OTR must not be able to grant a lease for a different target session
    const callerOtrLm = createLeaseManager({
      dataDir,
      env: { ...process.env, SLIPDEX_SESSION_ID: 'agent-otr' },
    });
    assert.throws(
      () =>
        callerOtrLm.grantLease({
          vault: 'ops',
          sessionId: 'clean-recipient-session',
          scope: 'read',
          ttlMs: 60_000,
          actor: 'human',
        }),
      (err) => err.code === 'OFF_THE_RECORD_ACTIVE'
    );

    const opsWalPath = path.join(dataDir, 'vaults', 'ops.db-wal');
    const walBefore = fs.existsSync(opsWalPath) ? fs.statSync(opsWalPath).size : 0;
    const hitBefore = stack.store.getSlip('ops', seedSlip.slip.id, { actor: 'human', sessionId: 'agent-otr' }).slip.hitCount;
    stack.store.recallSlips('Deployment checklist', { vault: 'ops', ctx: { actor: 'human', sessionId: 'agent-otr' } });
    const hitAfter = stack.store.getSlip('ops', seedSlip.slip.id, { actor: 'human', sessionId: 'agent-otr' }).slip.hitCount;
    const walAfter = fs.existsSync(opsWalPath) ? fs.statSync(opsWalPath).size : 0;

    assert.equal(hitAfter, hitBefore, 'Off-the-record reads must never mutate hit_count');
    assert.equal(walAfter, walBefore, 'Off-the-record reads must produce 0 WAL writes');
  } finally {
    stack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Anti-Self-Lobotomy routes locked edits to proposals, enforces CAS race winner/409, and supports non-destructive undo', async () => {
  const tmp = makeTempDir('slipdex-cas-');
  const dataDir = path.join(tmp, 'data');
  const stack = createStack(dataDir);

  try {
    const locked = stack.store.rememberSlip(
      {
        kind: 'preference',
        domain: 'security',
        text: 'Never commit secrets or unredacted environment variables into Git history.',
        humanVerified: true,
        pinned: true,
      },
      { actor: 'human', sessionId: 'human-1', harness: 'web-ui' }
    );
    assert.equal(locked.slip.humanVerified, true);
    assert.equal(locked.slip.headRev, 1);

    const p1 = stack.store.editSlip(
      'engineering',
      locked.slip.id,
      { ifRev: 1, text: 'Always block secrets with pre-commit hooks and SHA-256 redaction.' },
      { actor: 'agent', sessionId: 'agent-1', harness: 'codex' }
    );
    const p2 = stack.store.editSlip(
      'engineering',
      locked.slip.id,
      { ifRev: 1, text: 'Block secrets using pre-commit hooks plus CI secret scanning.' },
      { actor: 'agent', sessionId: 'agent-2', harness: 'claude-code' }
    );
    const pArch = stack.store.archiveSlip(
      'engineering',
      locked.slip.id,
      { ifRev: 1 },
      { actor: 'agent', sessionId: 'agent-3', harness: 'opencode' }
    );

    assert.equal(p1.action, 'proposed');
    assert.equal(p2.action, 'proposed');
    assert.equal(pArch.action, 'proposed');
    assert.equal(stack.store.getSlip('engineering', locked.slip.id).slip.headRev, 1);

    assert.throws(
      () => stack.store.decideProposal('engineering', p1.proposal.proposalId, { outcome: 'accepted' }, { actor: 'agent' }),
      (err) => err.code === 'HUMAN_APPROVAL_REQUIRED' && err.status === 403
    );

    const barrierBuf = new SharedArrayBuffer(8);
    const barrier = new Int32Array(barrierBuf);
    const storeModUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'store.mjs')).href;
    const workerCode = `
      import { parentPort, workerData } from 'node:worker_threads';
      const { createSlipdexStore } = await import(workerData.storeModUrl);
      const sync = new Int32Array(workerData.barrierBuf);
      const s = createSlipdexStore({ dataDir: workerData.dataDir });
      try {
        const arrived = Atomics.add(sync, 0, 1) + 1;
        if (arrived === 2) {
          Atomics.store(sync, 1, 1);
          Atomics.notify(sync, 1, 2);
        } else {
          Atomics.wait(sync, 1, 0, 5000);
        }
        const res = s.decideProposal('engineering', workerData.proposalId, { outcome: 'accepted' }, {
          actor: 'human',
          sessionId: workerData.sessionId,
          harness: 'web-ui',
        });
        parentPort.postMessage({ ok: true, appliedRev: res.appliedRev });
      } catch (err) {
        parentPort.postMessage({ ok: false, code: err.code, status: err.status });
      } finally {
        s.close();
      }
    `;
    const runDecideWorker = (proposalId, sessionId) =>
      new Promise((resolve, reject) => {
        const w = new Worker(workerCode, {
          eval: true,
          workerData: { storeModUrl, dataDir, proposalId, sessionId, barrierBuf },
        });
        w.once('message', resolve);
        w.once('error', reject);
      });

    const raceOutcomes = await Promise.all([
      runDecideWorker(p1.proposal.proposalId, 'human-w1'),
      runDecideWorker(p2.proposal.proposalId, 'human-w2'),
    ]);
    const winners = raceOutcomes.filter((r) => r.ok);
    const losers = raceOutcomes.filter((r) => !r.ok);
    assert.equal(winners.length, 1, 'Exactly one concurrent worker must win proposal approval');
    assert.equal(winners[0].appliedRev, 2);
    assert.equal(losers.length, 1, 'Concurrent stale proposal worker must be rejected');
    assert.equal(losers[0].code, 'STALE_PROPOSAL_CONFLICT');
    assert.equal(losers[0].status, 409);

    const restored = stack.store.undoSlip(
      'engineering',
      locked.slip.id,
      { toRev: 1, ifRev: 2 },
      { actor: 'human', sessionId: 'human-1', harness: 'web-ui' }
    );
    assert.equal(restored.action, 'restored');
    assert.equal(restored.slip.headRev, 3);
    assert.equal(restored.slip.text, 'Never commit secrets or unredacted environment variables into Git history.');

    const full = stack.store.getSlip('engineering', locked.slip.id);
    assert.equal(full.revisions.length, 3);
  } finally {
    stack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Legacy brain.db v1.1 lossless migration reconciles 100%, repairs tags, builds supersedes edges, and leaves source untouched', () => {
  const tmp = makeTempDir('slipdex-migrate-');
  const legacyDir = path.join(tmp, 'legacy');
  const targetDir = path.join(tmp, 'migrated');
  fs.mkdirSync(path.join(legacyDir, 'handoffs'), { recursive: true });
  fs.writeFileSync(
    path.join(legacyDir, 'handoffs', 'global.json'),
    JSON.stringify({ project: 'global', goal: 'Legacy handoff', done: [], next: [], files: [], blockers: [] }),
    'utf8'
  );

  const legacyDbPath = path.join(legacyDir, 'brain.db');
  const ldb = new DatabaseSync(legacyDbPath);
  const now = Date.now();
  try {
    ldb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_hash TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'general',
        project TEXT NOT NULL DEFAULT 'global',
        text TEXT NOT NULL,
        fix TEXT NOT NULL DEFAULT '',
        rationale TEXT NOT NULL DEFAULT '',
        alternatives TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        files TEXT NOT NULL DEFAULT '[]',
        text_ascii TEXT NOT NULL DEFAULT '',
        fix_ascii TEXT NOT NULL DEFAULT '',
        confidence REAL NOT NULL DEFAULT 0.9,
        pinned INTEGER NOT NULL DEFAULT 0,
        immutable INTEGER NOT NULL DEFAULT 0,
        repeat_count INTEGER NOT NULL DEFAULT 1,
        superseded_by INTEGER DEFAULT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_accessed_at INTEGER NOT NULL
      );
    `);
    const ins = ldb.prepare(
      `INSERT INTO memories(id, content_hash, kind, domain, project, text, fix, tags, immutable, repeat_count, superseded_by, hit_count, created_at, updated_at, last_accessed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    ins.run(73, 'h73', 'decision', 'backend', 'C:\\token-pulse', 'Old polling interval config', '', '["polling"]', 0, 1, 74, 2, now - 4000, now - 3000, now - 2000);
    ins.run(74, 'h74', 'decision', 'backend', 'C:\\token-pulse', 'New SSE streaming listener config', '', '["sse"]', 1, 1, null, 7, now - 2000, now - 1000, now);
    ins.run(85, 'h85', 'gotcha', 'frontend', 'global', 'Old blur transition frame drop', 'Use transform', '["css"]', 0, 1, 87, 1, now - 4000, now - 3000, now - 2000);
    ins.run(87, 'h87', 'gotcha', 'frontend', 'global', 'Use compositor-only transform and opacity animations', 'Avoid layout thrashing', '["threejs glsl showcase webaudio"]', 1, 2, null, 4, now - 2000, now - 1000, now);
    ins.run(90, 'h90', 'fact', 'finance', 'global', 'Midas BIST hisse stop-loss rules in TRADING_MEMORY', '', '["midas","bist"]', 0, 1, null, 2, now, now, now);
    ins.run(91, 'h91', 'fact', 'ops', 'global', 'browser_hub vault slot github-main cookieCount active', '', '["browser"]', 0, 1, null, 1, now, now, now);
  } finally {
    ldb.close();
  }

  let migratedStore = null;
  try {
    const srcHashBefore = crypto.createHash('sha256').update(fs.readFileSync(legacyDbPath)).digest('hex');

    const dry = migrateLegacyBrainDb({ sourceDbPath: legacyDbPath, dataDir: targetDir, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.sourceCounts.total, 6);
    assert.equal(fs.existsSync(targetDir), false);

    const preExistingStore = createSlipdexStore({ dataDir: targetDir });
    preExistingStore.ensureVault('trading', { mode: 'read-write', encryptionTier: 'open' });
    preExistingStore.close();

    const report = migrateLegacyBrainDb({
      sourceDbPath: legacyDbPath,
      sourceHandoffsDir: path.join(legacyDir, 'handoffs'),
      dataDir: targetDir,
      dryRun: false,
    });
    const srcHashAfter = crypto.createHash('sha256').update(fs.readFileSync(legacyDbPath)).digest('hex');

    assert.equal(srcHashAfter, srcHashBefore, 'Source brain.db must never be modified');
    assert.equal(report.reconciled, true);
    assert.equal(report.migratedCounts.total, 6);
    assert.equal(report.migratedCounts.active, 4);
    assert.equal(report.migratedCounts.superseded, 2);
    assert.equal(report.migratedCounts.edges, 2);
    assert.equal(report.handoffsMigrated, 1);
    assert.equal(report.vaultBreakdown['project:token-pulse'].total, 2);
    assert.equal(report.vaultBreakdown.engineering.total, 2);
    assert.equal(report.vaultBreakdown.trading.total, 1);
    assert.equal(report.vaultBreakdown.ops.total, 1);
    assert.equal(report.verification.allIntegrityOk, true);
    assert.equal(report.verification.foreignKeyErrors, 0);
    assert.equal(report.verification.allFtsRankOk, true);

    migratedStore = createSlipdexStore({ dataDir: targetDir });
    const migratedVaults = migratedStore.listVaults({ sessionContext: { actor: 'human' } });
    const tradingMeta = migratedVaults.find((v) => v.name === 'trading');
    assert.equal(tradingMeta.mode, 'on-demand', 'Pre-existing trading vault must be upgraded to on-demand');
    assert.equal(tradingMeta.encryptionTier, 'gated', 'Pre-existing trading vault must be upgraded to gated');
    const slip87 = migratedStore.getSlip('engineering', 87);
    assert.deepEqual(slip87.slip.tags, ['threejs', 'glsl', 'showcase', 'webaudio']);
    assert.equal(slip87.slip.legacyLocked, true);
    assert.equal(slip87.slip.humanVerified, false);
    assert.equal(slip87.edges.some((e) => e.edgeKind === 'supersedes' && e.fromId === 87 && e.toId === 85), true);
    migratedStore.close();
    migratedStore = null;

    // Local supersede and local undo on migrated slips must survive an unchanged migration retry without conflict or pointer clobbering
    const postMigStore = createSlipdexStore({ dataDir: targetDir });
    postMigStore.supersedeSlip(
      'project:token-pulse',
      74,
      { title: 'Local v3 SSE config', text: 'Updated local SSE streaming listener config v3' },
      { actor: 'human', sessionId: 'h-mig', harness: 'web-ui' }
    );
    postMigStore.undoSlip(
      'engineering',
      85,
      { toRev: 1, ifRev: 1 },
      { actor: 'human', sessionId: 'h-mig', harness: 'web-ui' }
    );
    postMigStore.editSlip(
      'engineering',
      85,
      { ifRev: 2, state: 'active', text: 'Restored active blur transition note locally' },
      { actor: 'human', sessionId: 'h-mig', harness: 'web-ui' }
    );
    postMigStore.close();

    const retryAfterLocalEdits = migrateLegacyBrainDb({
      sourceDbPath: legacyDbPath,
      sourceHandoffsDir: path.join(legacyDir, 'handoffs'),
      dataDir: targetDir,
      dryRun: false,
    });
    assert.equal(retryAfterLocalEdits.reconciled, true);
    const checkAfterLocal = createSlipdexStore({ dataDir: targetDir });
    assert.equal(checkAfterLocal.getSlip('engineering', 85).slip.state, 'active', 'Local active edit on #85 must survive retry');
    assert.equal(checkAfterLocal.getSlip('engineering', 85).slip.supersededBy, null, 'Local cleared supersededBy must not be clobbered');
    assert.ok(checkAfterLocal.getSlip('project:token-pulse', 74).slip.supersededBy != null, 'Local supersede on #74 must survive retry');
    checkAfterLocal.close();

    // Caller in OTR must fail before creating any migration backup or directory
    const otrCallerDir = path.join(tmp, 'otr-caller-mig');
    const otrLm = createLeaseManager({ dataDir: otrCallerDir });
    otrLm.startOffTheRecordSession({ sessionId: 'caller-in-otr', ttlMs: 60_000 });
    const backupsDir = path.join(otrCallerDir, 'backups');
    assert.throws(
      () =>
        migrateLegacyBrainDb({
          sourceDbPath: legacyDbPath,
          dataDir: otrCallerDir,
          sessionId: 'different-explicit-target',
          env: { ...process.env, SLIPDEX_SESSION_ID: 'caller-in-otr' },
          dryRun: false,
        }),
      (err) => err.code === 'OFF_THE_RECORD_ACTIVE'
    );
    assert.equal(fs.existsSync(backupsDir), false, 'OTR caller migration must fail before creating backup snapshot');

    // Conflicting legacy DB reusing id 87 with different content must fail pre-commit with MIGRATION_ID_CONFLICT
    const conflictLegacyDb = path.join(tmp, 'conflict-brain.db');
    const cdb = new DatabaseSync(conflictLegacyDb);
    try {
      cdb.exec(`
        CREATE TABLE memories (
          id INTEGER PRIMARY KEY,
          kind TEXT NOT NULL,
          domain TEXT NOT NULL,
          project TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      cdb.prepare('INSERT INTO memories(id, kind, domain, project, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        87,
        'fact',
        'frontend',
        'global',
        'Conflicting legacy content at id 87',
        now,
        now
      );
    } finally {
      cdb.close();
    }
    assert.throws(
      () => migrateLegacyBrainDb({ sourceDbPath: conflictLegacyDb, dataDir: targetDir, dryRun: false }),
      (err) => err.code === 'MIGRATION_ID_CONFLICT' && err.status === 409
    );
  } finally {
    if (migratedStore) migratedStore.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('All 8 cross-harness adapters export and re-import cleanly with Obsidian JSON Canvas 1.0 and guardrails', () => {
  const tmp = makeTempDir('slipdex-interop-');
  const srcStack = createStack(path.join(tmp, 'src-data'));

  try {
    const a = srcStack.store.rememberSlip(
      {
        kind: 'gotcha',
        domain: 'backend',
        title: 'Index all foreign keys',
        text: 'PostgreSQL never auto-indexes foreign key columns on child tables.',
        fix: 'Declare an explicit index on every FK column.',
        tags: ['postgres', 'drizzle'],
        files: ['src/schema.ts'],
        pinned: true,
      },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );
    const b = srcStack.store.rememberSlip(
      {
        kind: 'decision',
        domain: 'security',
        title: 'Use RFC 9457 error payloads',
        text: 'Return application/problem+json with trace_id on all API failures.',
        rationale: 'Uniform machine-readable error parsing across CLI and UI.',
        tags: ['http', 'rfc9457'],
      },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );
    srcStack.store.linkSlips('engineering', {
      fromId: b.slip.id,
      toId: a.slip.id,
      edgeKind: 'relates_to',
      label: 'api-db',
    });

    assert.throws(
      () =>
        exportExternal({
          store: srcStack.store,
          profileStore: srcStack.profileStore,
          targetPath: path.join(tmp, 'GEMINI.md'),
          format: 'antigravity',
        }),
      (err) => err.code === 'GEMINI_MD_PROTECTED'
    );

    const adapters = [
      'native-jsonl',
      'obsidian',
      'opencode',
      'antigravity',
      'claude-memory',
      'codex',
      'cursor',
      'mcp-memory',
    ];

    for (const format of adapters) {
      const exportTarget = path.join(tmp, `exp-${format}`);
      const exp = exportExternal({
        store: srcStack.store,
        profileStore: srcStack.profileStore,
        targetPath: exportTarget,
        format,
        vault: 'engineering',
      });
      assert.equal(exp.exportedCount, 2, `${format} should export 2 slips`);
      assert.ok(exp.filesWritten.length >= 1, `${format} should write at least 1 file`);

      if (format === 'obsidian') {
        assert.ok(exp.canvasPath && fs.existsSync(exp.canvasPath), 'Obsidian export must write memory-graph.canvas');
        const canvas = JSON.parse(fs.readFileSync(exp.canvasPath, 'utf8'));
        assert.ok(Array.isArray(canvas.nodes) && canvas.nodes.length >= 2);
        assert.ok(Array.isArray(canvas.edges) && canvas.edges.length >= 1);
      }

      if (format === 'antigravity') {
        for (const written of exp.filesWritten) {
          assert.ok(fs.statSync(written).size <= 22528, 'Antigravity rule export must stay <= 22 KB');
        }
      }

      if (format === 'claude-memory') {
        const memMd = path.join(exportTarget, 'MEMORY.md');
        const raw = fs.readFileSync(memMd, 'utf8');
        assert.ok(raw.split(/\r?\n/).length <= 180, 'Claude MEMORY.md must stay <= 180 lines');
        assert.ok(Buffer.byteLength(raw, 'utf8') <= 22528, 'Claude MEMORY.md must stay <= 22 KB');
      }

      const dstStack = createStack(path.join(tmp, `imp-${format}`));
      try {
        const dryImp = importExternal({
          store: dstStack.store,
          profileStore: dstStack.profileStore,
          sourcePath: exportTarget,
          format,
          dryRun: true,
        });
        assert.equal(dryImp.dryRun, true);
        assert.equal(
          fs.existsSync(path.join(tmp, `imp-${format}`, 'catalog.db')),
          false,
          `${format} dryRun must never create catalog.db on an empty dataDir`
        );
        assert.equal(dstStack.store.listSlips({ vault: 'engineering' }).items.length, 0);

        const realImp = importExternal({
          store: dstStack.store,
          profileStore: dstStack.profileStore,
          sourcePath: exportTarget,
          format,
          dryRun: false,
        });
        assert.ok(realImp.imported >= 1, `${format} round-trip import must import >= 1 slip`);
      } finally {
        dstStack.close();
      }
    }

    const cursorPruneDir = path.join(tmp, 'exp-cursor');
    const customUserMdc = path.join(cursorPruneDir, '.cursor', 'rules', 'custom-team-rule.mdc');
    fs.writeFileSync(customUserMdc, '---\ndescription: "User authored rule"\n---\nKeep user rules untouched.\n', 'utf8');

    const retired = srcStack.store.rememberSlip(
      { kind: 'fact', domain: 'ops', title: 'Retired flag 東京 猫', text: 'ARCHIVED_CANARY_RULE_9922 東京 猫' },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );
    srcStack.store.archiveSlip('engineering', retired.slip.id, { ifRev: 1 }, { actor: 'human', sessionId: 'h1', harness: 'web-ui' });

    const archSearch = srcStack.store.listSlips({ vault: 'engineering', state: 'archived', q: '東京' });
    assert.equal(archSearch.items.length, 1, 'Non-Latin archived slip search via listSlips(q) must return matching archived slip');

    const dupeActiveAfterArchive = srcStack.store.rememberSlip(
      { kind: 'fact', domain: 'ops', title: 'Obsolete rev1 A text', text: 'OBSOLETE_REV1_TEXT_MUST_STAY_HISTORICAL_4411', humanVerified: true },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );
    srcStack.store.editSlip(
      'engineering',
      dupeActiveAfterArchive.slip.id,
      {
        ifRev: 1,
        kind: 'decision',
        domain: 'security',
        title: 'Retired flag 東京 猫',
        text: 'ARCHIVED_CANARY_RULE_9922 東京 猫',
        fix: 'Verified replacement note',
        humanVerified: true,
      },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );
    const singleCjkRecall = srcStack.store.recallSlips('猫', { vault: 'engineering', noTouch: true, includeSuperseded: true });
    assert.equal(singleCjkRecall.hits.length, 1, 'Single-character CJK recall must return only matching slip');
    const singleCharZ = srcStack.store.recallSlips('z', { vault: 'engineering', noTouch: true });
    assert.equal(
      singleCharZ.hits.every((h) =>
        foldTurkish([h.title, h.text, h.fix, h.rationale, h.alternatives, ...(h.tags || [])].join(' ')).includes('z')
      ),
      true
    );
    const singleCharQ = srcStack.store.recallSlips('q', { vault: 'engineering', noTouch: true });
    assert.equal(
      singleCharQ.hits.every((h) =>
        foldTurkish([h.title, h.text, h.fix, h.rationale, h.alternatives, ...(h.tags || [])].join(' ')).includes('q')
      ),
      true,
      'Single-character fallback must never match JSON schema keys'
    );
    const retiredDistinct2 = srcStack.store.rememberSlip(
      { kind: 'fact', domain: 'ops', title: 'Retired flag 東京 猫', text: 'ARCHIVED_CANARY_RULE_9922 東京 猫', fix: 'Second distinct archived fix' },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );
    srcStack.store.archiveSlip('engineering', retiredDistinct2.slip.id, { ifRev: 1 }, { actor: 'human', sessionId: 'h1', harness: 'web-ui' });
    const supRes = srcStack.store.supersedeSlip(
      'engineering',
      a.slip.id,
      { title: 'Index all foreign keys v2', text: 'Always add explicit indexes on PostgreSQL FK columns.' },
      { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
    );

    srcStack.store.archiveSlip('engineering', b.slip.id, { ifRev: 1 }, { actor: 'human', sessionId: 'h1', harness: 'web-ui' });
    const customProfileRule = path.join(cursorPruneDir, '.cursor', 'rules', 'slipdex-shared-profile.mdc');
    fs.writeFileSync(customProfileRule, '---\ndescription: "User custom profile rule"\n---\nMust survive.\n', 'utf8');
    const reExpCursor = exportExternal({
      store: srcStack.store,
      profileStore: srcStack.profileStore,
      targetPath: cursorPruneDir,
      format: 'cursor',
      vault: 'engineering',
    });
    assert.equal(reExpCursor.exportedCount, 2);
    assert.equal(fs.existsSync(customUserMdc), true, 'User-authored Cursor .mdc file must remain untouched');
    assert.equal(fs.existsSync(customProfileRule), true, 'Unmarked user slipdex-shared-profile.mdc must remain untouched');
    const remainingMdc = fs.readdirSync(path.join(cursorPruneDir, '.cursor', 'rules')).filter((f) => f.endsWith('.mdc'));
    assert.equal(remainingMdc.length, 4, 'Withdrawn Slipdex Cursor .mdc rule must be pruned while keeping active + user rules');

    assert.throws(
      () =>
        exportExternal({
          store: srcStack.store,
          profileStore: srcStack.profileStore,
          targetPath: cursorPruneDir,
          format: 'cursor',
          vault: 'engineering',
          ctx: { actor: 'human', offTheRecord: true },
        }),
      (err) => err.code === 'OFF_THE_RECORD_ACTIVE'
    );

    const nativeArchiveDir = path.join(tmp, 'exp-native-archived');
    exportExternal({
      store: srcStack.store,
      profileStore: srcStack.profileStore,
      targetPath: nativeArchiveDir,
      format: 'native-jsonl',
      vault: 'engineering',
    });
    const archiveRestoreStack = createStack(path.join(tmp, 'imp-native-archived'));
    try {
      importExternal({
        store: archiveRestoreStack.store,
        profileStore: archiveRestoreStack.profileStore,
        sourcePath: nativeArchiveDir,
        format: 'native-jsonl',
      });
      // Repeat restore idempotency check (must NOT resurrect obsolete rev 1 text)
      const secondImp = importExternal({
        store: archiveRestoreStack.store,
        profileStore: archiveRestoreStack.profileStore,
        sourcePath: nativeArchiveDir,
        format: 'native-jsonl',
      });
      assert.equal(secondImp.imported, 0, 'Repeat native-jsonl restore must be 100% idempotent');
      const leakSearch = archiveRestoreStack.store.recallSlips('OBSOLETE_REV1_TEXT_MUST_STAY_HISTORICAL_4411', {
        vault: 'engineering',
        noTouch: true,
      });
      assert.equal(leakSearch.hits.length, 0, 'Repeat restore must never reactivate historical revision text');

      const restoredActive = archiveRestoreStack.store.listSlips({ vault: 'engineering', state: 'active' }).items;
      const restoredArchived = archiveRestoreStack.store.listSlips({ vault: 'engineering', state: 'archived' }).items;
      const restoredSuperseded = archiveRestoreStack.store.listSlips({ vault: 'engineering', state: 'superseded' }).items;
      assert.equal(restoredActive.length, 2, 'Active slips must remain active after native-jsonl restore');
      assert.equal(restoredArchived.length, 3, 'Distinct archived slips sharing canonical text must all survive restore');
      assert.equal(restoredSuperseded.length, 1, 'Superseded slips must remain superseded');
      assert.ok(restoredSuperseded[0].supersededBy != null, 'Superseded slip must retain supersededBy successor ID');
      const restoredVerified = restoredActive.find((s) => s.text.includes('ARCHIVED_CANARY_RULE_9922'));
      assert.equal(restoredVerified.humanVerified, true, 'humanVerified must survive multi-revision native-jsonl restore');
      assert.equal(restoredVerified.repeatCount, 1, 'Repeat native-jsonl restore must not inflate repeatCount');
      assert.equal(restoredVerified.origin.sourceActor, 'human', 'Original revision sourceActor must survive native-jsonl restore');
      assert.equal(restoredVerified.kind, 'decision', 'Kind evolution across revisions must survive native-jsonl restore');
      assert.equal(restoredVerified.domain, 'security', 'Domain evolution across revisions must survive native-jsonl restore');
      assert.equal(restoredVerified.headRev, 2, 'Revision history must survive native-jsonl restore on humanVerified slips');
      assert.equal(supRes.newSlip.state, 'active');

      // Re-export from Store B -> import into Store C must preserve canonical exportKey and deduplicate against Store A
      const reExportDir = path.join(tmp, 're-exp-from-b');
      exportExternal({
        store: archiveRestoreStack.store,
        profileStore: archiveRestoreStack.profileStore,
        targetPath: reExportDir,
        format: 'native-jsonl',
        vault: 'engineering',
      });
      const chainStackC = createStack(path.join(tmp, 'chain-stack-c'));
      try {
        const cFirst = importExternal({
          store: chainStackC.store,
          profileStore: chainStackC.profileStore,
          sourcePath: nativeArchiveDir,
          format: 'native-jsonl',
        });
        const cDrySecond = importExternal({
          store: chainStackC.store,
          profileStore: chainStackC.profileStore,
          sourcePath: reExportDir,
          format: 'native-jsonl',
          dryRun: true,
        });
        const cLiveSecond = importExternal({
          store: chainStackC.store,
          profileStore: chainStackC.profileStore,
          sourcePath: reExportDir,
          format: 'native-jsonl',
          dryRun: false,
        });
        assert.ok(cFirst.imported >= 4);
        assert.equal(cDrySecond.imported, 0, 'dryRun preview must match live import_ledger deduplication');
        assert.equal(cLiveSecond.imported, 0, 'Store A -> Store B -> Store C re-export must preserve exportKey');
        assert.equal(cDrySecond.deduplicated, cLiveSecond.deduplicated);

        // Fast-forward newer revision from Store A into Store B without duplicating slip rows
        const activeInA = srcStack.store.listSlips({ vault: 'engineering', state: 'active' }).items[0];
        srcStack.store.editSlip(
          'engineering',
          activeInA.id,
          { ifRev: activeInA.headRev, text: 'FAST_FORWARDED_REV_TEXT_7788' },
          { actor: 'human', sessionId: 'h1', harness: 'web-ui' }
        );
        const updatedExportDir = path.join(tmp, 'exp-native-fast-forward');
        exportExternal({
          store: srcStack.store,
          profileStore: srcStack.profileStore,
          targetPath: updatedExportDir,
          format: 'native-jsonl',
          vault: 'engineering',
        });
        const ffRes = importExternal({
          store: archiveRestoreStack.store,
          profileStore: archiveRestoreStack.profileStore,
          sourcePath: updatedExportDir,
          format: 'native-jsonl',
        });
        assert.equal(ffRes.imported, 0, 'Fast-forward import must update existing slip in place without inserting duplicates');
        const ffRecall = archiveRestoreStack.store.recallSlips('FAST_FORWARDED_REV_TEXT_7788', {
          vault: 'engineering',
          noTouch: true,
        });
        assert.equal(ffRecall.hits.length, 1, 'Fast-forwarded revision text must be indexed in FTS');

        // Divergent edit in Store B must NOT be overwritten when importing another branch; repeat import must reuse pending proposal
        const targetInB = archiveRestoreStack.store
          .listSlips({ vault: 'engineering', state: 'active' })
          .items.find((s) => s.text.includes('FAST_FORWARDED_REV_TEXT_7788'));
        archiveRestoreStack.store.editSlip(
          'engineering',
          targetInB.id,
          { ifRev: targetInB.headRev, text: 'LOCAL_DIVERGENT_BRANCH_B_9911' },
          { actor: 'human', sessionId: 'hb', harness: 'web-ui' }
        );
        srcStack.store.editSlip(
          'engineering',
          activeInA.id,
          { ifRev: activeInA.headRev + 1, text: 'REMOTE_DIVERGENT_BRANCH_A_9922' },
          { actor: 'human', sessionId: 'ha', harness: 'web-ui' }
        );
        const divExportDir = path.join(tmp, 'exp-native-divergent');
        exportExternal({
          store: srcStack.store,
          profileStore: srcStack.profileStore,
          targetPath: divExportDir,
          format: 'native-jsonl',
          vault: 'engineering',
        });
        const divImp1 = importExternal({
          store: archiveRestoreStack.store,
          profileStore: archiveRestoreStack.profileStore,
          sourcePath: divExportDir,
          format: 'native-jsonl',
        });
        const divImp2 = importExternal({
          store: archiveRestoreStack.store,
          profileStore: archiveRestoreStack.profileStore,
          sourcePath: divExportDir,
          format: 'native-jsonl',
        });
        assert.equal(divImp1.preview.some((p) => p.action === 'proposed'), true, 'Divergent branch must queue conflict proposal');
        assert.equal(divImp2.preview.some((p) => p.action === 'proposed'), true);
        const afterDiv = archiveRestoreStack.store.getSlip('engineering', targetInB.id);
        assert.equal(afterDiv.slip.text, 'LOCAL_DIVERGENT_BRANCH_B_9911', 'Local divergent head must not be overwritten');
        const pendingProps = afterDiv.proposals.filter((p) => p.status === 'pending');
        assert.equal(
          pendingProps.length,
          1,
          'Repeating divergent import must reuse pending proposal without duplicates'
        );

        // Accepting the divergent proposal must resolve it so re-importing the same snapshot becomes an idempotent dedup-hit
        archiveRestoreStack.store.decideProposal(
          'engineering',
          pendingProps[0].proposalId,
          { outcome: 'accepted' },
          { actor: 'human', sessionId: 'hb', harness: 'web-ui' }
        );
        const divImpAfterAccept = importExternal({
          store: archiveRestoreStack.store,
          profileStore: archiveRestoreStack.profileStore,
          sourcePath: divExportDir,
          format: 'native-jsonl',
        });
        assert.equal(
          divImpAfterAccept.preview.some((p) => p.action === 'proposed'),
          false,
          'Re-importing an already accepted divergent branch must not queue another proposal'
        );
        assert.equal(
          archiveRestoreStack.store.getSlip('engineering', targetInB.id).proposals.filter((p) => p.status === 'pending').length,
          0
        );

        // Descendant fast-forward after accepting a conflict must also deduplicate cleanly on replay
        srcStack.store.editSlip(
          'engineering',
          activeInA.id,
          { ifRev: activeInA.headRev + 2, text: 'DESCENDANT_AFTER_ACCEPTED_CONFLICT_9933' },
          { actor: 'human', sessionId: 'ha', harness: 'web-ui' }
        );
        const descExportDir = path.join(tmp, 'exp-native-descendant');
        exportExternal({
          store: srcStack.store,
          profileStore: srcStack.profileStore,
          targetPath: descExportDir,
          format: 'native-jsonl',
          vault: 'engineering',
        });
        const descFf1 = importExternal({
          store: archiveRestoreStack.store,
          profileStore: archiveRestoreStack.profileStore,
          sourcePath: descExportDir,
          format: 'native-jsonl',
        });
        const descFf2 = importExternal({
          store: archiveRestoreStack.store,
          profileStore: archiveRestoreStack.profileStore,
          sourcePath: descExportDir,
          format: 'native-jsonl',
        });
        assert.equal(descFf1.preview.some((p) => p.action === 'proposed'), false, 'Descendant of accepted branch must fast-forward');
        assert.equal(descFf2.preview.some((p) => p.action === 'proposed'), false, 'Replaying fast-forwarded descendant must deduplicate');
        assert.equal(
          archiveRestoreStack.store.getSlip('engineering', targetInB.id).slip.text,
          'DESCENDANT_AFTER_ACCEPTED_CONFLICT_9933'
        );

        // Two tag-isolated agent imports sharing canonical exportKey must both survive full-vault backup & restore
        const isoStack1 = createStack(path.join(tmp, 'iso-stack-1'));
        const isoStack2 = createStack(path.join(tmp, 'iso-stack-2'));
        try {
          isoStack1.store.ensureVault('ops', { mode: 'on-demand', encryptionTier: 'gated' }, { actor: 'human' });
          isoStack1.leaseManager.grantLease({
            vault: 'ops',
            sessionId: 'ag-alpha',
            scope: 'read-write',
            allowedTags: ['alpha'],
            ttlMs: 60_000,
            actor: 'human',
          });
          isoStack1.leaseManager.grantLease({
            vault: 'ops',
            sessionId: 'ag-beta',
            scope: 'read-write',
            allowedTags: ['beta'],
            ttlMs: 60_000,
            actor: 'human',
          });
          const sharedKey = 'orig_shared_key_#scope:0123456789abcdef';
          isoStack1.store.restoreNativeSlip(
            { vault: 'ops', text: 'Alpha isolated copy', tags: ['alpha'], importKey: sharedKey },
            { actor: 'agent', sessionId: 'ag-alpha', harness: 'codex' }
          );
          isoStack1.store.restoreNativeSlip(
            { vault: 'ops', text: 'Beta isolated copy', tags: ['beta'], importKey: sharedKey },
            { actor: 'agent', sessionId: 'ag-beta', harness: 'codex' }
          );
          const dryBetaRepeat = isoStack1.store.previewNativeRestore(
            { vault: 'ops', text: 'Beta isolated copy', tags: ['beta'], importKey: sharedKey },
            { actor: 'agent', sessionId: 'ag-beta', harness: 'codex' }
          );
          assert.equal(dryBetaRepeat.action, 'dedup-hit', 'Scoped previewNativeRestore must find tag-scoped ledger row');

          const opsBackupDir = path.join(tmp, 'ops-full-backup');
          exportExternal({
            store: isoStack1.store,
            profileStore: isoStack1.profileStore,
            targetPath: opsBackupDir,
            format: 'native-jsonl',
            vault: 'ops',
            ctx: { actor: 'human' },
          });
          importExternal({
            store: isoStack2.store,
            profileStore: isoStack2.profileStore,
            sourcePath: opsBackupDir,
            format: 'native-jsonl',
            vault: 'ops',
            ctx: { actor: 'human' },
          });
          const restoredOpsItems = isoStack2.store.listSlips({ vault: 'ops', ctx: { actor: 'human' } }).items;
          assert.equal(restoredOpsItems.length, 2, 'Full-vault backup must preserve both tag-isolated rows');

          // Agent under lease alpha importing into the human-restored isoStack2 must match ('', S, K) without duplicating
          isoStack2.leaseManager.grantLease({
            vault: 'ops',
            sessionId: 'ag-alpha-restored',
            scope: 'read-write',
            allowedTags: ['alpha'],
            ttlMs: 60_000,
            actor: 'human',
          });
          const alphaOnlyBackup = path.join(tmp, 'ops-alpha-backup');
          exportExternal({
            store: isoStack1.store,
            profileStore: isoStack1.profileStore,
            targetPath: alphaOnlyBackup,
            format: 'native-jsonl',
            vault: 'ops',
            ctx: { actor: 'agent', sessionId: 'ag-alpha' },
          });
          const alphaOnRestored = importExternal({
            store: isoStack2.store,
            profileStore: isoStack2.profileStore,
            sourcePath: alphaOnlyBackup,
            format: 'native-jsonl',
            vault: 'ops',
            ctx: { actor: 'agent', sessionId: 'ag-alpha-restored' },
          });
          assert.equal(alphaOnRestored.imported, 0, 'Scoped agent importing into human-restored store must match portable scope');
          const alphaReimport = importExternal({
            store: isoStack1.store,
            profileStore: isoStack1.profileStore,
            sourcePath: alphaOnlyBackup,
            format: 'native-jsonl',
            vault: 'ops',
            ctx: { actor: 'agent', sessionId: 'ag-alpha' },
          });
          assert.equal(alphaReimport.imported, 0, 'Scoped agent re-importing its own exported slip must deduplicate');
        } finally {
          isoStack1.close();
          isoStack2.close();
        }
      } finally {
        chainStackC.close();
      }
    } finally {
      archiveRestoreStack.close();
    }
  } finally {
    srcStack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Session timeline, turn distill, Turn #2 Fork Capsule, MCP NDJSON + Content-Length, and setupMcpClient work end-to-end', async () => {
  const tmp = makeTempDir('slipdex-sessions-mcp-');
  const stack = createStack(path.join(tmp, 'data'));
  const sessionsDir = path.join(tmp, 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });

  const syntheticLeak = ['sk', 'ant', 'SyntheticSessionLeakToken00998877665544'].join('-');
  const sessionId = '11111111-2222-3333-4444-555555555555';
  const sessionFile = path.join(sessionsDir, `${sessionId}.jsonl`);
  const turns = [
    { role: 'user', timestamp: '2026-11-28T10:00:00Z', content: 'Investigate SQLite WAL locking behavior in src/driver.mjs', filesTouched: ['src/driver.mjs'] },
    { role: 'assistant', timestamp: '2026-11-28T10:01:00Z', content: `Avoid wal_checkpoint TRUNCATE on 3.50.4 and never log ${syntheticLeak}`, filesTouched: ['src/driver.mjs'] },
    { role: 'user', timestamp: '2026-11-28T10:02:00Z', content: 'Now add unit tests for migration.' },
    { role: 'assistant', timestamp: '2026-11-28T10:03:00Z', content: 'TURN_FOUR_MARKER_MUST_NOT_APPEAR_IN_TURN_TWO_FORK' },
  ];
  fs.writeFileSync(sessionFile, turns.map((t) => JSON.stringify(t)).join('\n') + '\n', 'utf8');

  try {
    const found = discoverSessions({ customDirs: [sessionsDir], store: stack.store, includeHostDirs: false });
    assert.equal(found.some((s) => s.sessionId === sessionId), true);
    assert.equal('filePath' in found[0], false, 'discoverSessions must omit raw host filePath');

    const realTmp = fs.realpathSync(tmp);
    const strayLogLocation = path.resolve(realTmp, 'unregistered-transcript.jsonl');
    assert.ok(strayLogLocation.startsWith(realTmp + path.sep));
    fs.writeFileSync(strayLogLocation, JSON.stringify({ role: 'user', content: 'Outside allowed roots' }) + '\n', 'utf8');
    assert.throws(
      () => readSessionTimeline(strayLogLocation, { customDirs: [sessionsDir], store: stack.store, includeHostDirs: false }),
      (err) => err.code === 'SESSION_NOT_FOUND'
    );

    stack.store.ensureVault('ops', { mode: 'on-demand', encryptionTier: 'gated' });
    stack.store.rememberSlip(
      { vault: 'ops', text: 'Gated ops secret LEASE_BORROW_CANARY_8811' },
      { actor: 'human', sessionId: 'h-ops', harness: 'web-ui' }
    );
    stack.leaseManager.grantLease({ vault: 'ops', sessionId, scope: 'read', ttlMs: 60_000, actor: 'human' });
    const unleasedFork = await compileForkCapsule({
      store: stack.store,
      sessionRef: sessionFile,
      upToTurn: 2,
      branchGoal: 'LEASE_BORROW_CANARY_8811',
      vault: 'ops',
      customDirs: [sessionsDir],
      includeHostDirs: false,
      ctx: { actor: 'agent', sessionId: 'other-mcp-caller', harness: 'mcp' },
    });
    assert.equal(unleasedFork.markdown.includes('Gated ops secret LEASE_BORROW_CANARY_8811'), false);

    const timeline = readSessionTimeline(sessionFile, { customDirs: [sessionsDir], store: stack.store });
    assert.equal(timeline.turnCount, 4);
    assert.equal(timeline.turns[1].textPreview.includes(syntheticLeak), false, 'Session preview must redact secrets');

    const distilled = distillTurnToSlip({
      store: stack.store,
      sessionRef: sessionFile,
      turnIndex: 2,
      vault: 'engineering',
      kind: 'gotcha',
      domain: 'sqlite',
      customTitle: 'Avoid WAL truncate checkpoint on SQLite 3.50.4',
      customText: 'Use VACUUM INTO instead of wal_checkpoint TRUNCATE on SQLite 3.50.4.',
      fix: 'Snapshot read-only via VACUUM INTO.',
      tags: ['sqlite', 'wal'],
      customDirs: [sessionsDir],
    });
    assert.equal(distilled.slip.origin.sourceTurn, '2');

    const timelineLinked = readSessionTimeline(sessionFile, { customDirs: [sessionsDir], store: stack.store });
    assert.equal(timelineLinked.turns[1].linkedSlips.length, 1);
    assert.equal(timelineLinked.turns[1].linkedSlips[0].id, distilled.slip.id);

    const forkOut = path.join(tmp, 'capsules', 'turn2-fork.md');
    const capsule = await compileForkCapsule({
      store: stack.store,
      sessionRef: sessionFile,
      upToTurn: 2,
      branchGoal: 'Switch driver to VACUUM INTO backups',
      vault: 'engineering',
      budget: 800,
      outPath: forkOut,
      customDirs: [sessionsDir],
    });
    assert.equal(capsule.upToTurn, 2);
    assert.ok(fs.existsSync(forkOut));
    assert.equal(capsule.markdown.includes('TURN_FOUR_MARKER_MUST_NOT_APPEAR_IN_TURN_TWO_FORK'), false);
    assert.equal(capsule.markdown.includes(syntheticLeak), false);
    assert.ok(capsule.markdown.includes('## Ready-to-Paste Starter Prompt'));

    const ndjsonReplies = await runMcpRequests(
      stack,
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'slipdex_recall', arguments: { query: 'VACUUM INTO' } } },
      ],
      { framed: false, customSessionDirs: [sessionsDir] }
    );
    assert.equal(ndjsonReplies.length, 3);
    assert.equal(ndjsonReplies[1].result.tools.length, 6);
    assert.ok(ndjsonReplies[2].result.content[0].text.includes('VACUUM INTO'));

    const framedReplies = await runMcpRequests(
      stack,
      [
        { jsonrpc: '2.0', id: 10, method: 'ping', params: {} },
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'slipdex_session_fork', arguments: { sessionRef: sessionFile, upToTurn: 2, branchGoal: 'Check MCP fork' } },
        },
      ],
      { framed: true, customSessionDirs: [sessionsDir] }
    );
    assert.equal(framedReplies.length, 2);
    assert.deepEqual(framedReplies[0].result, {});
    assert.ok(framedReplies[1].result.content[0].text.includes('Check MCP fork'));

    const cfgPath = path.join(tmp, 'cursor-mcp.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: { existing: { command: 'echo', args: [] } } }), 'utf8');
    const setupRes = setupMcpClient({ client: 'cursor', configPathOverride: cfgPath, dryRun: false });
    assert.ok(setupRes.backupPath && fs.existsSync(setupRes.backupPath));
    const mergedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.ok(mergedCfg.mcpServers.slipdex);
    assert.ok(mergedCfg.mcpServers.existing);
  } finally {
    stack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('127.0.0.1 Studio server enforces Host, Origin, single-use code exchange, TRACE 405, malformed JSON 400, zero-write GET, and static export', async () => {
  const tmp = makeTempDir('slipdex-server-');
  const seeded = seedDemoWorkspace(path.join(tmp, 'demo-data'));
  const stack = createStack(seeded.dataDir);
  let studio = null;

  try {
    studio = await startStudioServer({
      store: stack.store,
      profileStore: stack.profileStore,
      sealedStore: stack.sealedStore,
      leaseManager: stack.leaseManager,
      port: 0,
      demo: true,
      customSessionDirs: [seeded.sessionsDir],
    });
    assert.equal(studio.host, '127.0.0.1');
    assert.ok(studio.port > 0);
    assert.ok(studio.launchUrl.includes(`#code=${studio.bootstrapCode}`));

    const validHost = `127.0.0.1:${studio.port}`;
    const validOrigin = `http://127.0.0.1:${studio.port}`;

    const health = await rawHttpRequest({ port: studio.port, method: 'GET', path: '/api/v1/health', headers: { host: validHost } });
    assert.equal(health.status, 200);
    assert.equal(health.headers['x-frame-options'], 'DENY');
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.equal(health.headers['cache-control'], 'no-store');
    assert.ok(String(health.headers['content-security-policy'] || '').includes("script-src 'self'"));

    const traceRes = await rawHttpRequest({ port: studio.port, method: 'TRACE', path: '/api/v1/health', headers: { host: validHost } });
    assert.equal(traceRes.status, 405);
    assert.match(String(traceRes.headers['content-type'] || ''), /application\/problem\+json/);

    const badHost = await rawHttpRequest({
      port: studio.port,
      method: 'GET',
      path: '/api/v1/health',
      headers: { host: `evil.localhost:${studio.port}` },
    });
    assert.equal(badHost.status, 403);
    assert.match(String(badHost.headers['content-type'] || ''), /application\/problem\+json/);

    const badOrigin = await rawHttpRequest({
      port: studio.port,
      method: 'POST',
      path: '/api/v1/session/exchange',
      headers: {
        host: validHost,
        origin: 'http://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: studio.bootstrapCode }),
    });
    assert.equal(badOrigin.status, 403);

    const missingOrigin = await rawHttpRequest({
      port: studio.port,
      method: 'POST',
      path: '/api/v1/session/exchange',
      headers: { host: validHost, 'content-type': 'application/json' },
      body: JSON.stringify({ code: studio.bootstrapCode }),
    });
    assert.equal(missingOrigin.status, 403);

    const exchange1 = await rawHttpRequest({
      port: studio.port,
      method: 'POST',
      path: '/api/v1/session/exchange',
      headers: { host: validHost, origin: validOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: studio.bootstrapCode }),
    });
    assert.equal(exchange1.status, 200);
    const { token } = JSON.parse(exchange1.text);
    assert.ok(typeof token === 'string' && token.length >= 32);

    const exchangeReplay = await rawHttpRequest({
      port: studio.port,
      method: 'POST',
      path: '/api/v1/session/exchange',
      headers: { host: validHost, origin: validOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ code: studio.bootstrapCode }),
    });
    assert.equal(exchangeReplay.status, 401);

    const unauthBootstrap = await rawHttpRequest({
      port: studio.port,
      method: 'GET',
      path: '/api/v1/bootstrap',
      headers: { host: validHost },
    });
    assert.equal(unauthBootstrap.status, 401);

    const engWal = path.join(seeded.dataDir, 'vaults', 'engineering.db-wal');
    const walBefore = fs.existsSync(engWal) ? fs.statSync(engWal).size : 0;
    const authBootstrap = await rawHttpRequest({
      port: studio.port,
      method: 'GET',
      path: '/api/v1/bootstrap',
      headers: { host: validHost, authorization: `Bearer ${token}` },
    });
    assert.equal(authBootstrap.status, 200);
    const walAfter = fs.existsSync(engWal) ? fs.statSync(engWal).size : 0;
    assert.equal(walAfter, walBefore, 'GET /api/v1/bootstrap must execute 0 DB writes');

    const badJson = await rawHttpRequest({
      port: studio.port,
      method: 'POST',
      path: '/api/v1/slips',
      headers: {
        host: validHost,
        origin: validOrigin,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: '{"broken":',
    });
    assert.equal(badJson.status, 400);
    assert.match(String(badJson.headers['content-type'] || ''), /application\/problem\+json/);
    assert.equal(badJson.text.includes('at '), false, 'Malformed JSON response must never expose stack traces');

    const nonDemoDir = path.join(tmp, 'real-workstation-data');
    const nonDemoStack = createStack(nonDemoDir);
    nonDemoStack.store.rememberSlip({ text: 'Private workstation engineering note' }, { actor: 'human', sessionId: 'h1', harness: 'web-ui' });
    nonDemoStack.close();
    await assert.rejects(
      () => exportStaticStudio({ outDir: path.join(tmp, 'blocked-static'), sourceDataDir: nonDemoDir }),
      (err) => err.code === 'SYNTHETIC_DEMO_ONLY'
    );

    const staticOut = path.join(tmp, 'static-studio');
    const staticRes = await exportStaticStudio({ outDir: staticOut });
    const demoDataPath = staticRes.filesWritten.find((f) => f.endsWith('demo-data.js'));
    assert.ok(staticRes.filesWritten.some((f) => f.endsWith('index.html')));
    assert.ok(demoDataPath, 'exportStaticStudio must emit demo-data.js');

    const prevWindow = globalThis.window;
    globalThis.window = {};
    try {
      await import(`${pathToFileURL(demoDataPath).href}?v=${Date.now()}`);
      const staticData = globalThis.window.__SLIPDEX_STATIC_DATA__;
      assert.ok(staticData && typeof staticData === 'object');
      assert.equal(staticData.demo, true);
      assert.equal(staticData.doctor.dataRoot, '~/.local/share/slipdex');
      assert.equal(JSON.stringify(staticData).includes(seeded.dataDir), false, 'Static export must never leak workstation paths');
      assert.equal(staticData.sessions.length, 4, 'Static demo export must include only synthetic demo sessions');
      assert.equal(
        staticData.sessions.every((s) => String(s.sessionId).includes('atlas') || String(s.sessionId).includes('ui') || String(s.sessionId).startsWith('opencode-')),
        true,
        'Static demo export must never bundle real workstation sessions'
      );
      assert.ok(Array.isArray(staticData.vaults) && staticData.vaults.length >= 2);
      assert.ok(staticData.graph && Array.isArray(staticData.graph.nodes) && staticData.graph.nodes.length >= 10);
    } finally {
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
    }
  } finally {
    if (studio) await studio.close();
    stack.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
