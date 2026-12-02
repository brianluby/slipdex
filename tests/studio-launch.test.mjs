import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { createLeaseManager } from '../src/leases.mjs';
import { createProfileStore } from '../src/profile.mjs';
import { createSealedStore } from '../src/sealed.mjs';
import { openBrowserSafe, startStudioServer } from '../src/server.mjs';
import { createSlipdexStore } from '../src/store.mjs';

function loopbackRequest(port, reqPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...headers,
        ...(payload ? { 'Content-Length': String(payload.byteLength) } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(Buffer.from(c)));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Windows browser launch validates loopback, attaches error handler, and passes intact URL via env', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const calls = [];
  let unrefs = 0;
  let errorHandlers = 0;
  t.mock.method(childProcess, 'spawn', (...args) => {
    calls.push(args);
    return {
      on(ev, fn) { if (ev === 'error' && typeof fn === 'function') errorHandlers += 1; },
      unref() { unrefs += 1; },
    };
  });
  syncBuiltinESMExports();
  try {
    for (const url of ['invalid', 'https://example.org/', 'http://example.org/', 'file:///tmp/a', 'http://127.0.0.1.evil.org/', 'http://127.0.0.1:bad/']) {
      assert.equal(openBrowserSafe(url), false, url);
    }
    assert.equal(calls.length, 0);
    const url = 'http://127.0.0.1:4377/#code=launch-code&literal=$();quote=\'value\'';
    assert.equal(openBrowserSafe(url), true);
    assert.equal(calls.length, 1);
    const [command, args, options] = calls[0];
    assert.match(command, /(?:^|\\)powershell\.exe$/i);
    assert.deepEqual(args, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', 'Start-Process -FilePath $env:SLIPDEX_LAUNCH_URL']);
    assert.equal(options.shell, false);
    assert.equal(options.detached, true);
    assert.equal(options.windowsHide, true);
    assert.equal(options.stdio, 'ignore');
    assert.deepEqual(options.env, { ...process.env, SLIPDEX_LAUNCH_URL: url });
    assert.equal(errorHandlers, 1, 'must attach async error handler so missing binary never crashes Studio');
    assert.equal(unrefs, 1);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

class DomStub {
  constructor() {
    this.dataset = {};
    this.children = [];
    this.value = '';
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  get firstElementChild() { return this.children[0] ||= new DomStub(); }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector() { return new DomStub(); }
  querySelectorAll() { return []; }
  getContext() { return null; }
}

test('Served Studio client preserves #code hash through init(), exchanges against live loopback server, and receives non-Secure HttpOnly cookie', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'slipdex-launch-test-'));
  const leaseManager = createLeaseManager({ dataDir: tmpRoot });
  const profileStore = createProfileStore({ dataDir: tmpRoot, leaseManager });
  const sealedStore = createSealedStore({ dataDir: tmpRoot });
  const store = createSlipdexStore({ dataDir: tmpRoot, leaseManager, profileStore, sealedStore });
  store.ensureVault('engineering', { mode: 'read-write', encryptionTier: 'open' });

  const srv = await startStudioServer({
    store, profileStore, sealedStore, leaseManager, port: 0,
  });

  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const [appRes, i18nRes] = await Promise.all([
      loopbackRequest(srv.port, '/app.js'),
      loopbackRequest(srv.port, '/i18n.js'),
    ]);
    assert.equal(appRes.status, 200);
    assert.equal(i18nRes.status, 200);

    const location = new URL(srv.launchUrl);
    assert.match(location.hash, /^#code=/);
    const elements = new Map();
    const historyHashes = [];
    const seenExchange = [];
    let capturedCookie = '';

    const context = {
      URLSearchParams, TextEncoder, TextDecoder, Node: DomStub,
      location,
      history: {
        replaceState(_state, _title, url) {
          historyHashes.push(location.hash);
          location.href = new URL(url, location).href;
        },
      },
      localStorage: { getItem() { return null; } },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      document: {
        documentElement: new DomStub(), hidden: true,
        getElementById(id) {
          if (!elements.has(id)) elements.set(id, new DomStub());
          return elements.get(id);
        },
        createElement: () => new DomStub(), createElementNS: () => new DomStub(),
        createTextNode: (text) => text, querySelector: () => new DomStub(),
        querySelectorAll: () => [], addEventListener() {},
      },
      window: { innerWidth: 1280, addEventListener() {} },
      fetch: async (targetPath, options = {}) => {
        if (targetPath === '/api/v1/session/exchange') {
          const res = await loopbackRequest(srv.port, targetPath, {
            method: options.method || 'POST',
            headers: { ...(options.headers || {}), Origin: base },
            body: options.body,
          });
          const rawCookie = res.headers['set-cookie'];
          capturedCookie = Array.isArray(rawCookie) ? rawCookie[0] : (rawCookie || '');
          seenExchange.push({ status: res.status, body: options.body });
          return new Promise(() => {});
        }
        return new Promise(() => {});
      },
    };
    vm.createContext(context);
    vm.runInContext(i18nRes.text, context, { filename: 'studio-i18n.js', timeout: 1000 });
    vm.runInContext(appRes.text, context, { filename: 'studio-app.js', timeout: 1000 });

    for (let i = 0; i < 40 && seenExchange.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(seenExchange.length, 1);
    assert.equal(seenExchange[0].status, 200);
    assert.deepEqual(historyHashes, [`#code=${srv.bootstrapCode}`]);
    assert.equal(location.hash, '', 'bootstrap must strip consumed #code from location.hash');
    assert.match(capturedCookie, /^slipdex_sid=/);
    assert.match(capturedCookie, /HttpOnly/i);
    assert.match(capturedCookie, /SameSite=Strict/i);
    assert.doesNotMatch(capturedCookie, /;\s*Secure\b/i, 'plain HTTP loopback must not attach Secure flag');

    const cookiePair = capturedCookie.split(';')[0];
    const bootRes = await loopbackRequest(srv.port, '/api/v1/bootstrap', { headers: { Cookie: cookiePair } });
    assert.equal(bootRes.status, 200);
  } finally {
    await srv.close();
    store.close();
    profileStore.close();
    sealedStore.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
