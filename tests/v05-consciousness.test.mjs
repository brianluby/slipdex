import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { isSqliteBusyError, onlineBackup, openSqlite, withBusyRetryAsync, withBusyRetrySync, withImmediateTx } from '../src/driver.mjs';
import { syncPoolmuxBoardToSlipdex } from '../src/radar.mjs';
import { compactVaultSlips, createSlipdexStore } from '../src/store.mjs';

const bin = fileURLToPath(new URL('../bin/slipdex.mjs', import.meta.url));
const driver = new URL('../src/driver.mjs', import.meta.url).href;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slipdex-v05-'));
  const dataDir = path.join(root, 'data');
  const store = createSlipdexStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, dataDir, store };
}

function cli(dataDir, args, options = {}) {
  const res = spawnSync(process.execPath, [bin, ...args, '--data-dir', dataDir, '--json'], {
    encoding: 'utf8', timeout: 15_000, ...options,
  });
  assert.ifError(res.error);
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

function writer(file, mode) {
  return new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { isSqliteBusyError, openSqlite, withImmediateTx } = await import(workerData.driver);
      parentPort.postMessage('opening');
      const db = openSqlite(workerData.file, { busyTimeoutMs: 100 });
      try {
        parentPort.postMessage(db.prepare('PRAGMA journal_mode').get().journal_mode);
        const exec = db.exec;
        db.exec = (sql) => {
          try {
            return exec(sql);
          } catch (error) {
            if (sql === 'BEGIN IMMEDIATE;' && isSqliteBusyError(error)) parentPort.postMessage('busy');
            throw error;
          }
        };
        if (workerData.mode === 'write') {
          withImmediateTx(db, () => db.prepare('INSERT INTO records VALUES (?)').run('worker'));
        }
      } finally {
        db.close();
      }
    })().catch((error) => { throw error; });
  `, { eval: true, workerData: { driver, file, mode } });
}

test('WAL setup and BEGIN IMMEDIATE survive real locks held by other connections', { timeout: 12_000 }, async (t) => {
  const { root } = fixture(t);
  const file = path.join(root, 'contention.db');
  const rollbackDb = new DatabaseSync(file);
  rollbackDb.exec('CREATE TABLE records (message TEXT); BEGIN EXCLUSIVE;');
  const opener = writer(file, 'open');
  try {
    const finished = once(opener, 'exit');
    assert.deepEqual(await once(opener, 'message'), ['opening']);
    const mode = once(opener, 'message');
    // Outlast the opener's SQLite busy_timeout so an immediate WAL-only attempt cannot pass.
    await sleep(220);
    rollbackDb.exec('COMMIT;');
    assert.deepEqual(await mode, ['wal']);
    assert.deepEqual(await finished, [0]);
  } finally {
    rollbackDb.close();
    await opener.terminate();
  }

  const main = openSqlite(file);
  main.exec("BEGIN IMMEDIATE; INSERT INTO records VALUES ('main');");
  const contender = writer(file, 'write');
  try {
    const finished = once(contender, 'exit');
    assert.deepEqual(await once(contender, 'message'), ['opening']);
    assert.deepEqual(await once(contender, 'message'), ['wal']);
    assert.deepEqual(await once(contender, 'message'), ['busy']);
    main.exec('COMMIT;');
    assert.deepEqual(await finished, [0]);

    main.exec("BEGIN IMMEDIATE; INSERT INTO records VALUES ('in flight');");
    const snapshot = path.join(root, "online's backup.db");
    onlineBackup(file, snapshot);
    const copy = openSqlite(snapshot, { readOnly: true });
    try {
      assert.deepEqual(copy.prepare('SELECT message FROM records ORDER BY rowid').all().map((row) => row.message), ['main', 'worker']);
    } finally {
      copy.close();
    }
    main.exec('ROLLBACK;');
  } finally {
    main.close();
    await contender.terminate();
  }
});

test('retry helpers bound BUSY retries and do not replay other SQLite errors', async () => {
  const busy = Object.assign(new Error('busy snapshot'), { code: 'ERR_SQLITE_ERROR', errcode: 517 });
  const constraint = Object.assign(new Error('constraint error'), { code: 'ERR_SQLITE_ERROR', errcode: 1555 });
  assert.equal(isSqliteBusyError({ code: 'SQLITE_BUSY_RECOVERY' }), true);
  assert.equal(isSqliteBusyError(constraint), false);
  let attempts = 0;
  assert.throws(() => withBusyRetrySync(() => {
    attempts += 1;
    throw busy;
  }, { maxRetries: 2, baseDelayMs: 1 }), (error) => error === busy);
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(() => withBusyRetryAsync(async () => {
    attempts += 1;
    if (attempts === 1) throw busy;
    throw constraint;
  }, { baseDelayMs: 1 }), (error) => error === constraint);
  assert.equal(attempts, 2);
});

test('superseding a non-active slip leaves its history and replacement unchanged', (t) => {
  const { store } = fixture(t);
  const remember = (text) => store.rememberSlip({ text, domain: 'workflows' }).slip.id;
  const archived = remember('Archived bridge workflow documents its retired polling policy.');
  const old = remember('Original deployment workflow requires a manual smoke check.');
  store.archiveSlip('engineering', archived);
  const first = store.supersedeSlip('engineering', old, { text: 'Replacement deployment workflow runs a scripted smoke check.' });
  for (const id of [archived, old]) {
    const snapshot = store.getSlip('engineering', id);
    assert.throws(() => store.supersedeSlip('engineering', id, { text: 'An unauthorized replacement must not create another successor.' }),
      { code: 'SLIP_NOT_ACTIVE', status: 409 });
    assert.deepEqual(store.getSlip('engineering', id), snapshot);
  }
  assert.deepEqual(store.listSlips().items.map((slip) => slip.id), [first.newSlip.id]);
});

test('independent async deferral scopes flush separately, and pack sync failures are non-fatal and visible', async (t) => {
  const { store } = fixture(t);
  const { promise: resume, resolve } = Promise.withResolvers();
  const blocked = store.withDeferredPackSync(async () => {
    store.rememberSlip({ domain: 'routing', text: 'Routing uses a predetermined local transport.' });
    await resume;
  });
  try {
    await store.withDeferredPackSync(async () => {
      await Promise.resolve();
      store.rememberSlip({ domain: 'routing', text: 'Batch publication includes completed transport changes.' });
    });
    const pack = fs.readFileSync(path.join(store.paths.packsDir, 'routing.md'), 'utf8');
    assert.match(pack, /Batch publication includes completed transport changes/);
  } finally {
    resolve();
    await blocked;
  }

  const packBlocker = path.join(store.paths.packsDir, 'backup.md');
  fs.mkdirSync(packBlocker);
  const saved = store.rememberSlip({ domain: 'backup', text: 'A snapshot must survive a failed derived pack publication.' });
  assert.equal(saved.action, 'inserted');
  const failed = store.resyncAllOpenPacks();
  assert.equal(failed.ok, false);
  assert.match(failed.warnings[0], /^Pack sync failed:/);
  fs.rmdirSync(packBlocker);
  assert.deepEqual(store.resyncAllOpenPacks(), { ok: true, warnings: [] });
  assert.match(fs.readFileSync(packBlocker, 'utf8'), /snapshot must survive/);
});

test('compact migrates legacy edges without losing lineage and preserves protected slips', (t) => {
  const { store, dataDir } = fixture(t);
  const base = {
    text: 'SQLite WAL startup contention requires setting busy timeout before journal mode.',
    domain: 'sqlite', kind: 'gotcha', tags: ['wal'], files: ['src/driver.mjs'],
    fix: 'Set busy timeout before switching journal mode.',
  };
  const one = store.rememberSlip(base).slip.id;
  const two = store.rememberSlip({
    ...base, text: 'SQLite WAL startup contention requires setting busy timeout before journal mode on Windows.',
    tags: ['windows'], files: ['tests/concurrency.mjs'], fix: 'Retry acquisition when a concurrent writer holds the lock.',
  }).slip.id;
  const pinned = store.rememberSlip({ ...base, pinned: true, text: base.text + ' Pinned policy.' }).slip.id;
  const verified = store.rememberSlip({
    ...base, humanVerified: true, text: base.text + ' Reviewed policy.',
  }, { actor: 'human' }).slip.id;
  const legacy = store.rememberSlip({
    ...base, legacyLocked: true, text: base.text + ' Imported policy.',
  }, { actor: 'legacy' }).slip.id;
  const unrelated = store.rememberSlip({
    ...base, text: 'Online backups use temporary destination files and atomic publication.',
  }).slip.id;
  const profile = store.rememberSlip({
    ...base, domain: 'profile', skipProfileRouting: true, text: 'Profile notes are outside automatic compaction.',
  }).slip.id;
  const preserved = [pinned, verified, legacy, unrelated, profile].map((id) => store.getSlip('engineering', id).slip);
  store.linkSlips('engineering', { fromId: unrelated, toId: one, edgeKind: 'blocks', label: 'legacy edge' });
  const legacyEdge = store.getSlip('engineering', one).edges.find((edge) => edge.label === 'legacy edge');
  store.close();

  const file = path.join(dataDir, 'vaults', 'engineering.db');
  const oldDb = openSqlite(file);
  try {
    const currentDdl = oldDb.prepare("SELECT sql FROM sqlite_schema WHERE name = 'memory_edges'").get().sql;
    const legacyDdl = currentDdl.replace(",'compacted_from'", '');
    withImmediateTx(oldDb, () => {
      oldDb.exec('ALTER TABLE memory_edges RENAME TO prior_edges;');
      oldDb.exec(legacyDdl);
      oldDb.exec('INSERT INTO memory_edges SELECT * FROM prior_edges; DROP TABLE prior_edges; DROP TABLE poolmux_sync_cursors;');
    });
  } finally {
    oldDb.close();
  }
  const pack = path.join(store.paths.packsDir, 'sqlite.md');
  const originalPack = fs.readFileSync(pack, 'utf8');
  const args = ['compact', '--vault', 'engineering', '--domain', 'sqlite', '--min-cluster', '2', '--max-age-days', '0'];
  const preview = cli(dataDir, [...args, '--dry-run']);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.compactedClusters, 1);
  assert.equal(preview.archivedCount, 2);
  assert.equal(preview.skippedProtected, 3);
  assert.deepEqual(preview.createdIds, []);
  assert.equal(fs.readFileSync(pack, 'utf8'), originalPack);
  const dryDb = openSqlite(file, { readOnly: true });
  try {
    assert.doesNotMatch(dryDb.prepare("SELECT sql FROM sqlite_schema WHERE name = 'memory_edges'").get().sql, /compacted_from/);
  } finally {
    dryDb.close();
  }

  const applied = cli(dataDir, args);
  assert.equal(applied.compactedClusters, 1);
  assert.equal(applied.archivedCount, 2);
  assert.equal(applied.estimatedTokensSaved, preview.estimatedTokensSaved);
  assert.equal(applied.createdIds.length, 1);
  const [id] = applied.createdIds;
  const summary = store.getSlip('engineering', id);
  assert.match(summary.slip.text, /SQLite WAL startup contention/);
  assert.match(summary.slip.fix, /Retry acquisition/);
  assert.deepEqual(new Set(summary.slip.files), new Set(['src/driver.mjs', 'tests/concurrency.mjs']));
  assert.deepEqual(new Set(summary.slip.tags), new Set(['wal', 'windows']));
  assert.deepEqual(summary.edges.filter((edge) => edge.edgeKind === 'compacted_from').map((edge) => [edge.fromId, edge.toId]), [[id, one], [id, two]]);
  const archived = store.getSlip('engineering', one);
  assert.deepEqual(archived.revisions.map((revision) => revision.state), ['active', 'archived']);
  assert.equal(archived.revisions[1].origin.externalRef, `compaction:${id}`);
  assert.deepEqual(archived.edges.find((edge) => edge.label === 'legacy edge'), legacyEdge);
  assert.deepEqual([pinned, verified, legacy, unrelated, profile].map((item) => store.getSlip('engineering', item).slip), preserved);
  assert.match(fs.readFileSync(pack, 'utf8'), /Compacted:/);
  assert.notEqual(fs.readFileSync(pack, 'utf8'), originalPack);
  const db = openSqlite(file, { readOnly: true });
  try {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(db.prepare('SELECT rowid FROM current_fts WHERE rowid IN (?, ?, ?)').all(one, two, id).map((row) => row.rowid), [id]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'index' AND name LIKE 'idx_edges_%'").get().n, 3);
  } finally {
    db.close();
  }
  assert.equal(compactVaultSlips(store, { dryRun: true, domain: 'profile' }).skippedProtected, 1);
  assert.equal(cli(dataDir, args).compactedClusters, 0);
});

test('age-assisted compaction still requires overlap and keeps the summary content within budget', (t) => {
  const { store, dataDir } = fixture(t);
  const add = (text, tags) => store.rememberSlip({ text, tags, domain: 'sqlite' }).slip.id;
  const ids = [
    add('SQLite recovery timeout checkpoint: vacuum metrics.', ['vacuum']),
    add('SQLite recovery timeout checkpoint: workload audits retries signals.', ['workload']),
    add('HTML accessibility headings benefit from sequential document structure.', ['accessibility']),
  ];
  assert.equal(compactVaultSlips(store, { dryRun: true, maxAgeDays: 1 }).compactedClusters, 0);
  store.close();
  const db = openSqlite(path.join(dataDir, 'vaults', 'engineering.db'));
  try {
    db.prepare('UPDATE memories SET updated_at = ?').run(Date.now() - 3 * 86_400_000);
  } finally {
    db.close();
  }
  const aged = compactVaultSlips(store, { maxAgeDays: 1 });
  assert.equal(aged.archivedCount, 2);
  assert.equal(store.getSlip('engineering', ids[2]).slip.state, 'active');

  const repeated = 'Query planner measures SQLite index selectivity before switching runtime profiles. '.repeat(30);
  add(repeated + 'Use cold staging traces as a control.', ['staging']);
  add(repeated + 'Record warm release traces separately.', ['release']);
  const applied = compactVaultSlips(store, { keepHead: 1 });
  assert.equal(applied.archivedCount, 2);
  const summary = store.getSlip('engineering', applied.createdIds[0]).slip;
  const visible = [summary.title, summary.text, summary.rationale, summary.fix, ...summary.tags, ...summary.files].join('\n');
  assert.ok(visible.length <= 1800);
  assert.match(summary.text, /SQLite index selectivity/);
  assert.deepEqual(new Set(summary.tags), new Set(['release', 'staging']));
});

function boardFixture(root, entries, team = 'launch-team') {
  const directory = path.join(root, '.poolmux', 'teams', team);
  fs.mkdirSync(directory, { recursive: true });
  const board = path.join(directory, 'board.jsonl');
  const roster = path.join(directory, 'roster.json');
  const write = (current, tail = '') => {
    const jsonl = current.map((entry) => JSON.stringify({
      at: '2026-12-11T00:00:00.000Z', from: 'worker', to: 'all', urgent: false, meta: null, ...entry,
    })).join('\n') + '\n';
    fs.writeFileSync(board, jsonl + tail, 'utf8');
    fs.writeFileSync(roster, JSON.stringify({ slug: team, nextSeq: current.at(-1).seq + 1, boardBytes: Buffer.byteLength(jsonl) }));
  };
  write(entries);
  return { board, write };
}

test('sync-board imports committed shared signals once, skips credentials, and supplies project pulse', (t) => {
  const { store, root, dataDir } = fixture(t);
  const fixtureCredential = ['ghp', 'NotARealCredential'.repeat(2)].join('_');
  const contract = 'Require a versioned snapshot contract for every migration and deploy.';
  const entries = [
    { seq: 1, tag: 'join', text: 'A teammate joined the shared workspace.' },
    { seq: 2, tag: 'status', text: 'I am continuing the task and preparing another update.' },
    { seq: 3, tag: 'contract', text: contract },
    { seq: 4, tag: 'blocker', text: 'Staging database backups fail when output paths collide.' },
    { seq: 5, tag: 'done', text: 'The application now recreates its SQLite indexes after migration.' },
    { seq: 6, tag: 'approve', text: contract },
    { seq: 7, tag: 'finding', text: `Do not persist this test credential: ${fixtureCredential}` },
    { seq: 8, tag: 'status', text: '[decision] Keep a read-only preview mode for maintenance.' },
    { seq: 9, tag: 'handoff', text: 'Ping!' },
    { seq: 10, tag: 'handoff', to: 'manager', text: 'A private update must not appear in the shared project pack.' },
  ];
  const { board, write } = boardFixture(root, entries);
  write(entries, '{"seq":11,"tag":"done","text":"Uncommitted board suffix is not importable."}\n');
  const args = ['sync-board', '--team', 'launch-team', '--board', board, '--project', 'release-tools'];
  const dry = cli(dataDir, [...args, '--dry-run']);
  assert.deepEqual(dry, {
    ok: true, team: 'launch-team', project: 'release-tools', scanned: 10, ingested: 4, deduplicated: 1,
    skippedSecrets: 1, lastSeq: 10, packUpdated: false,
  });
  assert.equal(fs.existsSync(store.paths.catalogPath), false);
  const applied = cli(dataDir, args);
  assert.deepEqual(applied, { ...dry, packUpdated: true });
  const packPath = path.join(store.paths.packsDir, 'project--release-tools.md');
  const pack = fs.readFileSync(packPath, 'utf8');
  assert.match(pack, /versioned snapshot contract/);
  assert.match(pack, /recreates its SQLite indexes/);
  assert.doesNotMatch(pack, /NotARealCredential|private update|Uncommitted board suffix/);
  const second = cli(dataDir, args);
  assert.equal(second.scanned, 0);
  assert.equal(second.ingested, 0);
  assert.equal(second.lastSeq, 10);
  const { items } = store.listSlips({ vault: 'project:release-tools' });
  assert.deepEqual(items.map((slip) => [slip.kind, slip.domain, slip.origin.externalRef]), [
    ['decision', 'release-tools', 'poolmux:launch-team:seq:3'],
    ['gotcha', 'release-tools', 'poolmux:launch-team:seq:4'],
    ['fact', 'release-tools', 'poolmux:launch-team:seq:5'],
    ['decision', 'release-tools', 'poolmux:launch-team:seq:8'],
  ]);
  const pulse = cli(dataDir, ['hook', 'project-pulse', '--project', 'release-tools']);
  assert.equal(pulse.project, 'release-tools');
  assert.equal(pulse.activeBlockers, 1);
  assert.equal(pulse.activeDecisions, 2);
  assert.equal(pulse.pack.count, 4);
  assert.equal(path.normalize(pulse.pack.filePath), packPath);
  assert.deepEqual(cli(dataDir, ['hook', 'project-pulse', '--project', 'release-tools', '--off-the-record']), {});

  write([...entries,
    { seq: 11, tag: 'done', text: 'A newly committed event resumes after the saved cursor.', meta: { padding: 'ç'.repeat(35_000) } },
    { seq: 12, tag: 'finding', text: 'Cursor pagination respects the configured batch size.' },
  ]);
  const options = { team: 'launch-team', homeDir: root, project: 'release-tools', limit: 1 };
  assert.equal(syncPoolmuxBoardToSlipdex(store, options).lastSeq, 11);
  assert.equal(syncPoolmuxBoardToSlipdex(store, options).lastSeq, 12);
  assert.equal(store.listSlips({ vault: 'project:release-tools' }).items.length, 6);
  assert.throws(() => syncPoolmuxBoardToSlipdex(store, { ...options, team: '../launch-team' }), { code: 'INVALID_POOLMUX_BOARD' });
  assert.throws(() => syncPoolmuxBoardToSlipdex(store, { ...options, boardPath: '//invalid.invalid/board.jsonl' }), { code: 'INVALID_POOLMUX_BOARD' });
});

test('an invalid committed board entry rolls back the batch and can be retried', (t) => {
  const { store, root } = fixture(t);
  const first = { seq: 1, tag: 'contract', text: 'Do not advance the cursor if a committed event is invalid.' };
  const second = { seq: 2, tag: 'finding', text: 'Retrying a repaired board must import the complete batch.' };
  const { board, write } = boardFixture(root, [first]);
  fs.appendFileSync(board, 'malformed committed JSON\n');
  fs.writeFileSync(path.join(path.dirname(board), 'roster.json'), JSON.stringify({
    slug: 'launch-team', boardBytes: fs.statSync(board).size,
  }));
  const options = { team: 'launch-team', homeDir: root };
  assert.throws(() => syncPoolmuxBoardToSlipdex(store, options), { code: 'INVALID_POOLMUX_BOARD' });
  assert.deepEqual(store.listSlips({ vault: 'project:launch-team' }).items, []);
  write([first, second]);
  assert.equal(syncPoolmuxBoardToSlipdex(store, options).ingested, 2);
  assert.deepEqual(store.listSlips({ vault: 'project:launch-team' }).items.map((slip) => slip.text), [first.text, second.text]);
});

test('concurrent board importers advance the cursor and persist the event only once', async (t) => {
  const { store, root, dataDir } = fixture(t);
  const { board } = boardFixture(root, [{ seq: 1, tag: 'approve', text: 'A single writer commits the same team decision across parallel agents.' }]);
  async function importBoard() {
    const child = spawn(process.execPath, [bin, 'sync-board', '--team', 'launch-team', '--board', board, '--data-dir', dataDir, '--json']);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    const [exit] = await once(child, 'close');
    assert.equal(exit, 0, stderr);
    return JSON.parse(stdout);
  }
  const result = await Promise.all([importBoard(), importBoard(), importBoard()]);
  assert.deepEqual(result.map((entry) => entry.ingested).sort(), [0, 0, 1]);
  assert.deepEqual(result.map((entry) => entry.lastSeq), [1, 1, 1]);
  const { items } = store.listSlips({ vault: 'project:launch-team' });
  assert.equal(items.length, 1);
  assert.equal(items[0].repeatCount, 1);
  assert.equal(items[0].domain, 'engineering');
});
