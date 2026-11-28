import fs from 'node:fs';
import path from 'node:path';
import { createSlipdexStore } from './store.mjs';
import { createProfileStore } from './profile.mjs';
import { createSealedStore } from './sealed.mjs';
import { createLeaseManager } from './leases.mjs';

export const DEMO_UNLOCK_PASSPHRASE = 'slipdex-demo-unlock';

const DEMO_SESSIONS = [
  {
    fileName: 'antigravity-atlas-auth.jsonl',
    sessionId: 'agy-conv-94b1e08c-atlas',
    harness: 'antigravity',
    title: 'Harden loopback studio auth and SQLite WAL concurrency',
    turns: [
      {
        turnIndex: 1,
        role: 'user',
        timestamp: '2026-11-26T09:14:00Z',
        summary: 'Audit localhost UI cookie isolation and SQLite WAL reset behavior on Node 24.',
        text: 'Check whether HttpOnly cookies on 127.0.0.1 isolate across ports, and verify bundled SQLite 3.50.4 WAL behavior.',
        filesTouched: ['src/server.mjs', 'src/driver.mjs'],
      },
      {
        turnIndex: 2,
        role: 'assistant',
        timestamp: '2026-11-26T09:16:12Z',
        summary: 'Verified RFC 6265 port-sharing hazard; switched studio auth to one-time nonce exchange + in-memory Bearer.',
        text: 'RFC 6265 cookies are shared across all ports on 127.0.0.1. Replaced cookies with a single-use launch code exchanged over POST /api/v1/session/exchange for an in-memory Bearer token, paired with exact Host and Origin checks.',
        filesTouched: ['src/server.mjs'],
      },
      {
        turnIndex: 3,
        role: 'user',
        timestamp: '2026-11-26T09:20:45Z',
        summary: 'What about online backups before migrating legacy databases?',
        text: 'Make sure migration never runs wal_checkpoint(TRUNCATE) on SQLite 3.50.4 and never mutates the source DB file.',
        filesTouched: ['src/driver.mjs', 'src/migrate.mjs'],
      },
      {
        turnIndex: 4,
        role: 'assistant',
        timestamp: '2026-11-26T09:23:18Z',
        summary: 'Implemented VACUUM INTO online snapshot on read-only source handle with rank=1 FTS5 verification.',
        text: 'Switched onlineBackup() to VACUUM INTO from a read-only handle so WAL frames are captured atomically without touching source mtime or triggering the 3.50.3-3.50.4 WAL reset window.',
        filesTouched: ['src/driver.mjs', 'src/migrate.mjs'],
      },
    ],
  },
  {
    fileName: 'codex-drizzle-webhooks.jsonl',
    sessionId: 'codex-thr-77d2a19f-atlas',
    harness: 'codex',
    title: 'Fix Atlas API webhook signature verification and FK indexes',
    turns: [
      {
        turnIndex: 1,
        role: 'user',
        timestamp: '2026-11-27T13:05:00Z',
        summary: 'Review webhook verification and PostgreSQL foreign key indexing in project:atlas-api.',
        text: 'Audit POST /webhooks/stripe and Drizzle schema tables for missing indexes and timing leaks.',
        filesTouched: ['apps/atlas-api/src/webhooks.ts', 'apps/atlas-api/src/schema.ts'],
      },
      {
        turnIndex: 2,
        role: 'assistant',
        timestamp: '2026-11-27T13:08:31Z',
        summary: 'Added explicit index().on(t.accountId) and raw-buffer crypto.timingSafeEqual verification.',
        text: 'PostgreSQL never auto-indexes foreign keys. Added explicit indexes on every FK column and switched webhook HMAC checks to raw request bytes with crypto.timingSafeEqual plus a 300s timestamp window.',
        filesTouched: ['apps/atlas-api/src/webhooks.ts', 'apps/atlas-api/src/schema.ts'],
      },
      {
        turnIndex: 3,
        role: 'user',
        timestamp: '2026-11-27T13:14:10Z',
        summary: 'Propose tighter 180s webhook replay window on the locked security rule.',
        text: 'Update our locked webhook rule to enforce a 180-second replay window and reject duplicate event IDs atomically.',
        filesTouched: ['apps/atlas-api/src/webhooks.ts'],
      },
      {
        turnIndex: 4,
        role: 'assistant',
        timestamp: '2026-11-27T13:15:44Z',
        summary: 'Queued CAS memory proposal against human_verified webhook slip without altering head_rev.',
        text: 'Because the webhook slip is human_verified, queued a pending proposal with 180s tolerance and Idempotency-Key deduplication for human review.',
        filesTouched: ['apps/atlas-api/src/webhooks.ts'],
      },
    ],
  },
  {
    fileName: 'claude-code-oklch-typography.jsonl',
    sessionId: 'claude-sess-31c8f402-ui',
    harness: 'claude-code',
    title: 'Calibrate OKLCH warm-atelier palette and Turkish diacritic line-height',
    turns: [
      {
        turnIndex: 1,
        role: 'user',
        timestamp: '2026-11-27T17:40:00Z',
        summary: 'Fix clipped Turkish uppercase İ/Ğ glyphs and inline style CSP violations.',
        text: 'Headings with Çağdaş Öğrenme İndeksi clip on display lines, and strict style-src CSP blocks element.style widths.',
        filesTouched: ['public/styles.css', 'public/app.js'],
      },
      {
        turnIndex: 2,
        role: 'assistant',
        timestamp: '2026-11-27T17:44:22Z',
        summary: 'Set heading line-height >= 1.26 with latin-ext fonts and replaced inline bar styles with SVG geometry.',
        text: 'Loaded Newsreader and Plus Jakarta Sans with latin-ext, raised heading line-height to 1.26, banned CSS uppercase on Turkish strings, and rendered token meters via SVG <rect> x/width attributes.',
        filesTouched: ['public/styles.css', 'public/app.js'],
      },
      {
        turnIndex: 3,
        role: 'user',
        timestamp: '2026-11-27T17:49:05Z',
        summary: 'Verify multi-viewport layout geometry across 375px, 768px, and 1440px.',
        text: 'Confirm zero horizontal scrollWidth overflow and >= 36px touch targets on mobile.',
        filesTouched: ['public/styles.css'],
      },
    ],
  },
  {
    fileName: 'opencode-quant-eval.jsonl',
    sessionId: 'opencode-ses-58e91b10-quant',
    harness: 'opencode',
    title: 'Eliminate lookahead bias and enforce Deflated Sharpe Ratio gates',
    turns: [
      {
        turnIndex: 1,
        role: 'user',
        timestamp: '2026-11-28T08:10:00Z',
        summary: 'Audit volatility regime signal pipeline for bar-close lookahead leakage.',
        text: 'Check feature normalization and execution fill assumptions on 15m perpetuals backtest.',
        filesTouched: ['research/signals.py', 'research/backtest.py'],
      },
      {
        turnIndex: 2,
        role: 'assistant',
        timestamp: '2026-11-28T08:14:50Z',
        summary: 'Shifted signal execution by +1 bar open with expanding-window z-score and DSR reporting.',
        text: 'Replaced full-sample z-score with strictly causal expanding-window statistics, lagged execution to t+1 open plus 6 bps slippage, and added Deflated Sharpe Ratio across trial count N.',
        filesTouched: ['research/signals.py', 'research/backtest.py'],
      },
    ],
  },
];

/**
 * Populate a self-contained, zero-PII Slipdex demo workspace for `--demo` and `export-static`.
 * @param {string} targetDataDir
 */
export function seedDemoWorkspace(targetDataDir) {
  const dataDir = path.resolve(targetDataDir);
  const sessionsDir = path.join(dataDir, 'demo-sessions');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });

  for (const session of DEMO_SESSIONS) {
    const lines = session.turns.map((turn) => JSON.stringify({
      sessionId: session.sessionId,
      harness: session.harness,
      title: session.title,
      turnIndex: turn.turnIndex,
      role: turn.role,
      timestamp: turn.timestamp,
      summary: turn.summary,
      text: turn.text,
      content: turn.text,
      filesTouched: turn.filesTouched,
    }));
    fs.writeFileSync(path.join(sessionsDir, session.fileName), `${lines.join('\n')}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  const leaseManager = createLeaseManager({ dataDir });
  const profileStore = createProfileStore({ dataDir });
  const sealedStore = createSealedStore({ dataDir });
  const store = createSlipdexStore({
    dataDir,
    leaseManager,
    profileStore,
    sealedStore,
  });

  try {
    store.ensureVault('engineering', { mode: 'read-write', encryptionTier: 'open' });
    store.ensureVault('project:atlas-api', { mode: 'read-write', encryptionTier: 'open' });
    store.ensureVault('ops', { mode: 'on-demand', encryptionTier: 'gated' });

    const agyCtx = {
      actor: 'human',
      sessionId: 'agy-conv-94b1e08c-atlas',
      harness: 'antigravity',
      turn: '2',
    };
    const codexCtx = {
      actor: 'human',
      sessionId: 'codex-thr-77d2a19f-atlas',
      harness: 'codex',
      turn: '2',
    };
    const claudeCtx = {
      actor: 'human',
      sessionId: 'claude-sess-31c8f402-ui',
      harness: 'claude-code',
      turn: '2',
    };
    const opencodeCtx = {
      actor: 'human',
      sessionId: 'opencode-ses-58e91b10-quant',
      harness: 'opencode',
      turn: '2',
    };

    const seedRecords = [
      // engineering vault (15 slips)
      {
        ctx: agyCtx,
        input: {
          vault: 'engineering',
          kind: 'decision',
          domain: 'security',
          title: 'Exchange single-use launch nonce for in-memory Bearer on 127.0.0.1',
          text: 'RFC 6265 cookies are not port-isolated on 127.0.0.1. Local studio servers exchange a single-use launch code over POST /api/v1/session/exchange for an in-memory Authorization Bearer token and enforce exact Host and Origin headers.',
          rationale: 'Prevents cross-port local daemon cookie theft, DNS rebinding, and cross-origin form POST attacks.',
          alternatives: 'HttpOnly SameSite=Strict cookies on localhost',
          tags: ['security', 'localhost', 'auth', 'csrf'],
          files: ['src/server.mjs'],
          pinned: true,
          humanVerified: true,
        },
      },
      {
        ctx: { ...agyCtx, turn: '4' },
        input: {
          vault: 'engineering',
          kind: 'gotcha',
          domain: 'database',
          title: 'Avoid wal_checkpoint(TRUNCATE) on bundled SQLite 3.50.3 and 3.50.4',
          text: 'Node v24.11 bundles SQLite 3.50.4 inside the documented WAL-reset hazard window. Snapshot databases via read-only VACUUM INTO online backup and skip wal_checkpoint(TRUNCATE|RESTART) when sqlite_version matches 3.50.3 or 3.50.4.',
          fix: 'Use VACUUM INTO from a read-only handle and surface an advisory in slipdex doctor.',
          tags: ['sqlite', 'wal', 'node24', 'backup'],
          files: ['src/driver.mjs', 'src/migrate.mjs'],
          pinned: true,
          humanVerified: true,
        },
      },
      {
        ctx: codexCtx,
        input: {
          vault: 'engineering',
          kind: 'gotcha',
          domain: 'backend',
          title: 'PostgreSQL and Drizzle never auto-index foreign key columns',
          text: 'Declaring references(() => parent.id) in Drizzle or SQL creates a foreign key constraint without a B-tree index, causing sequential table scans on parent deletes and join queries.',
          fix: 'Declare explicit index().on(table.foreignKeyId) on every foreign key column before running schema-audit.',
          tags: ['postgres', 'drizzle', 'indexing', 'performance'],
          files: ['src/store.mjs'],
          humanVerified: true,
        },
      },
      {
        ctx: claudeCtx,
        input: {
          vault: 'engineering',
          kind: 'gotcha',
          domain: 'frontend',
          title: 'Strict style-src CSP blocks element.style mutations in Chromium',
          text: 'When Content-Security-Policy sets style-src self without unsafe-inline, calling element.style.width or setAttribute(style) triggers a CSP violation in Chromium and fails zero-console-error DOM gates.',
          fix: 'Drive dynamic bars and rings via inline SVG geometry attributes (rect x/width, stroke-dashoffset) and toggle visibility with the hidden attribute.',
          tags: ['csp', 'frontend', 'svg', 'security'],
          files: ['public/app.js', 'public/styles.css'],
          pinned: true,
          humanVerified: true,
        },
      },
      {
        ctx: claudeCtx,
        input: {
          vault: 'engineering',
          kind: 'preference',
          domain: 'frontend',
          title: 'Türkçe diacritic safety (ğüşıöçĞÜŞİÖÇ) and latin-ext optical spacing',
          text: 'Load Newsreader, Plus Jakarta Sans, and JetBrains Mono with latin-ext subsets, keep multi-line heading line-height >= 1.25 so Çağdaş Öğrenme İndeksi never clips ascenders, and never apply CSS uppercase to Turkish copy.',
          rationale: 'Preserves dotted İ and dotless ı legibility across light archival paper and dark phosphor themes.',
          tags: ['typography', 'turkish', 'i18n', 'oklch'],
          files: ['public/index.html', 'public/styles.css'],
          pinned: true,
          humanVerified: true,
        },
      },
      {
        ctx: codexCtx,
        input: {
          vault: 'engineering',
          kind: 'pattern',
          domain: 'database',
          title: 'Content-storing FTS5 decoupled from hit_count telemetry updates',
          text: 'Maintain one row per active head revision in current_fts (rowid = memory_id) with folded Turkish tokens so updating memories.hit_count never triggers FTS5 delete/insert churn.',
          rationale: 'Keeps recall p95 well under 15ms while guaranteeing zero WAL writes when --no-touch or --off-the-record is active.',
          tags: ['fts5', 'bm25', 'sqlite', 'turkish'],
          files: ['src/store.mjs', 'src/contracts.mjs'],
        },
      },
      {
        ctx: agyCtx,
        input: {
          vault: 'engineering',
          kind: 'decision',
          domain: 'security',
          title: 'Asymmetric sealed-journal using pure node:crypto X25519 + ChaCha20-Poly1305',
          text: 'Implement write-only sealed notes with ephemeral X25519 key agreement, HKDF-SHA256 key derivation, and ChaCha20-Poly1305 AEAD so agents append ciphertext against public_key_raw with zero external npm dependencies.',
          rationale: 'Eliminates native C++ addon install failures across Windows, macOS, and Linux while keeping private keys encrypted at rest.',
          tags: ['crypto', 'x25519', 'chacha20', 'privacy'],
          files: ['src/crypto.mjs', 'src/sealed.mjs'],
          humanVerified: true,
        },
      },
      {
        ctx: codexCtx,
        input: {
          vault: 'engineering',
          kind: 'gotcha',
          domain: 'devops',
          title: 'Windows PowerShell .ps1 wrappers flatten comma-separated CLI tag arrays',
          text: 'PowerShell shims split comma-separated arguments like --tags a,b,c into space-separated tokens or expand $5 inside double-quoted notes before Node receives process.argv.',
          fix: 'Split tags across /[\\s,;]+/ plus repeatable --tag flags, and pipe multiline or dollar-containing text over --stdin.',
          tags: ['powershell', 'windows', 'cli', 'ergonomics'],
          files: ['bin/slipdex.mjs', 'src/contracts.mjs'],
        },
      },
      {
        ctx: opencodeCtx,
        input: {
          vault: 'engineering',
          kind: 'gotcha',
          domain: 'quant',
          title: 'Bar-close signal normalization leaks future volatility unless shifted +1 bar',
          text: 'Computing full-sample z-scores or executing on the same bar close that triggered a breakout leaks future distribution moments and inflates backtest Sharpe ratios.',
          fix: 'Use strictly causal expanding-window statistics, execute at t+1 open with realistic fee/slippage bps, and report Deflated Sharpe Ratio.',
          tags: ['quant', 'backtest', 'lookahead', 'dsr'],
          files: ['research/backtest.py'],
          humanVerified: true,
        },
      },
      {
        ctx: claudeCtx,
        input: {
          vault: 'engineering',
          kind: 'preference',
          domain: 'frontend',
          title: 'Frequency-gated motion: 0ms tabs and palette, compositor-only Drawer/Canvas springs',
          text: 'High-frequency actions (Ctrl+K command palette, workbench tab switches, keyboard row nav) execute in 0ms; canvas zoom/pan uses SecondOrderDynamics and CSS animations touch only transform and opacity.',
          tags: ['motion', 'canvas', 'ux', 'performance'],
          files: ['public/app.js', 'public/styles.css'],
          pinned: true,
        },
      },
      {
        ctx: agyCtx,
        input: {
          vault: 'engineering',
          kind: 'pattern',
          domain: 'backend',
          title: 'RFC 9457 Problem Details envelope across all non-2xx HTTP responses',
          text: 'Emit application/problem+json containing type, title, status, detail, instance, and trace_id on every 4xx/5xx error, mapping malformed JSON SyntaxError to 400 with zero stack trace disclosure.',
          tags: ['rfc9457', 'http', 'api', 'errors'],
          files: ['src/contracts.mjs', 'src/server.mjs'],
        },
      },
      {
        ctx: codexCtx,
        input: {
          vault: 'engineering',
          kind: 'wisdom',
          domain: 'security',
          title: 'Confine workspace broken-link checks to prevent Windows SMB/UNC NTLM leaks',
          text: 'Calling fs.existsSync on untrusted \\\\server\\share paths inside Markdown notes triggers outbound Windows SMB authentication. Reject UNC prefixes first and canonicalize via realpathSync inside workspaceRoot.',
          tags: ['windows', 'smb', 'security', 'audit'],
          files: ['src/contracts.mjs', 'src/store.mjs'],
        },
      },
      {
        ctx: agyCtx,
        input: {
          vault: 'engineering',
          kind: 'fact',
          domain: 'devops',
          title: 'Claude Code truncates MEMORY.md after 200 lines or 25 KB',
          text: 'When exporting memory packs to ~/.claude/projects/*/memory/MEMORY.md, cap the index file strictly at <= 180 lines and <= 22 KB while linking detailed topic files alongside it.',
          tags: ['claude-code', 'interop', 'export', 'limits'],
          files: ['src/interop.mjs'],
        },
      },
      {
        ctx: opencodeCtx,
        input: {
          vault: 'engineering',
          kind: 'decision',
          domain: 'backend',
          title: 'Default context-pack RRF fusion across engineering and bound project vault',
          text: 'Merge per-vault BM25 rankings with recency and touched-file boosts using Reciprocal Rank Fusion 1 / (60 + rank) and deterministic (vault, id) tie-breakers instead of a single table LIMIT 200 scan.',
          rationale: 'Prevents high-volume vaults from starving project-specific gotchas and keeps unauthorized vaults completely unqueried.',
          tags: ['rrf', 'context-pack', 'retrieval', 'bm25'],
          files: ['src/store.mjs'],
        },
      },
      {
        ctx: claudeCtx,
        input: {
          vault: 'engineering',
          kind: 'preference',
          domain: 'backend',
          title: 'Allow generous 30s outbound webhook timeouts during downstream batch syncs',
          text: 'Keep outbound HTTP client timeouts around 30000ms on webhook relay workers so slow downstream endpoints finish without premature retries.',
          tags: ['webhooks', 'timeouts', 'http', 'resilience'],
          files: ['apps/atlas-api/src/relay.ts'],
        },
      },

      // project:atlas-api vault (6 slips)
      {
        ctx: codexCtx,
        input: {
          vault: 'project:atlas-api',
          kind: 'decision',
          domain: 'security',
          title: 'Verify Atlas API Stripe and GitHub webhooks over raw bytes with 300s window',
          text: 'Compute HMAC-SHA256 over the unparsed raw request Buffer, compare digests via crypto.timingSafeEqual, and reject timestamps older than 300 seconds before touching Drizzle transactions.',
          rationale: 'Blocks JSON re-serialization mismatches, timing side channels, and replay attempts.',
          tags: ['webhooks', 'hmac', 'stripe', 'security'],
          files: ['apps/atlas-api/src/webhooks.ts'],
          pinned: true,
          humanVerified: true,
        },
      },
      {
        ctx: codexCtx,
        input: {
          vault: 'project:atlas-api',
          kind: 'gotcha',
          domain: 'backend',
          title: 'Cap outbound relay timeouts at 4500ms with AbortSignal.timeout to prevent pool stalls',
          text: 'Allowing 30s outbound webhook relay timeouts exhausts worker concurrency under downstream brownouts. Enforce AbortSignal.timeout(4500) and enqueue exponential backoff retries instead.',
          fix: 'Pass signal: AbortSignal.timeout(4500) on every outbound fetch and catch TimeoutError cleanly.',
          tags: ['webhooks', 'timeouts', 'http', 'resilience'],
          files: ['apps/atlas-api/src/relay.ts'],
        },
      },
      {
        ctx: agyCtx,
        input: {
          vault: 'project:atlas-api',
          kind: 'pattern',
          domain: 'database',
          title: 'Atomic conditional balance deduction prevents TOCTOU quota double-spend',
          text: 'Execute quota and credit deductions inside BEGIN IMMEDIATE / $transaction using UPDATE accounts SET credits = credits - $1 WHERE id = $2 AND credits >= $1 and verify changes === 1.',
          tags: ['transactions', 'toctou', 'billing', 'database'],
          files: ['apps/atlas-api/src/billing.ts'],
          humanVerified: true,
        },
      },
      {
        ctx: codexCtx,
        input: {
          vault: 'project:atlas-api',
          kind: 'decision',
          domain: 'backend',
          title: 'Store monetary amounts strictly in integer minor units (kurus / cents)',
          text: 'Represent all invoice totals, usage fees, and ledger balances as integer minor units (BIGINT / INTEGER cents and kurus) with ISO-4217 currency code columns; ban IEEE-754 floats.',
          tags: ['money', 'ledger', 'billing', 'schema'],
          files: ['apps/atlas-api/src/schema.ts'],
        },
      },
      {
        ctx: agyCtx,
        input: {
          vault: 'project:atlas-api',
          kind: 'gotcha',
          domain: 'security',
          title: 'Enforce composite tenant ownership inside every DAL query, never middleware alone',
          text: 'Every Data Access Layer lookup and mutation in project:atlas-api scopes WHERE clauses by both resource id and caller orgId so direct internal callers cannot trigger BOLA/IDOR leaks.',
          fix: 'Require { id, orgId: session.orgId } in repository methods and Zod.strict() payload schemas.',
          tags: ['idor', 'bola', 'authz', 'dal'],
          files: ['apps/atlas-api/src/dal.ts'],
        },
      },
      {
        ctx: claudeCtx,
        input: {
          vault: 'project:atlas-api',
          kind: 'fact',
          domain: 'devops',
          title: 'Graceful SIGTERM drain closes keep-alive sockets within 8s deployment budget',
          text: 'Atlas API containers register SIGTERM and SIGINT listeners with an unref hard-exit timer and server.closeAllConnections() after draining in-flight transactions.',
          tags: ['sigterm', 'graceful-shutdown', 'containers', 'http'],
          files: ['apps/atlas-api/src/index.ts'],
        },
      },

      // ops gated vault (3 slips)
      {
        ctx: agyCtx,
        input: {
          vault: 'ops',
          kind: 'fact',
          domain: 'devops',
          title: 'Staging telemetry Bastion WireGuard peer rotation schedule',
          text: 'Rotate staging bastion WireGuard pre-shared keys on the first Tuesday of each month and verify internal Prometheus scrape targets over 10.44.0.0/24.',
          tags: ['wireguard', 'staging', 'bastion', 'rotation'],
          files: ['infra/wireguard/peers.conf'],
        },
      },
      {
        ctx: agyCtx,
        input: {
          vault: 'ops',
          kind: 'gotcha',
          domain: 'security',
          title: 'Verify hardware security key presence before approving gated ops vault leases',
          text: 'Granting read-write leases on the ops vault should be scoped to a specific agent session ID with a 15m or 30m TTL rather than wildcard session grants.',
          fix: 'Bind lease sessionId to the active thread ID and click PANIC LOCK ALL immediately after incident triage.',
          tags: ['leases', 'ops', 'yubikey', 'custody'],
          files: ['src/leases.mjs'],
          humanVerified: true,
        },
      },
      {
        ctx: opencodeCtx,
        input: {
          vault: 'ops',
          kind: 'decision',
          domain: 'devops',
          title: 'Isolate nightly SQLite VACUUM INTO archives on local NVMe retention ring',
          text: 'Keep 14 daily online backup snapshots on encrypted local NVMe storage and exclude backups/ from cloud sync daemons to avoid WAL lock contention.',
          tags: ['backups', 'nvme', 'sqlite', 'ops'],
          files: ['scripts/nightly-backup.mjs'],
        },
      },
    ];

    const createdEng = [];
    const createdAtlas = [];
    const createdOps = [];

    for (const entry of seedRecords) {
      const res = store.rememberSlip(entry.input, entry.ctx);
      if (entry.input.vault === 'engineering' && res.slip) createdEng.push(res.slip);
      if (entry.input.vault === 'project:atlas-api' && res.slip) createdAtlas.push(res.slip);
      if (entry.input.vault === 'ops' && res.slip) createdOps.push(res.slip);
    }

    // Build multi-revision histories (rev 1 -> rev 2 -> rev 3) on key slips
    if (createdEng[0]) {
      const s0 = store.editSlip('engineering', createdEng[0].id, {
        ifRev: 1,
        rationale: 'Blocks cross-port RFC 6265 cookie sharing, DNS rebinding, and cross-origin CSRF mutations.',
        tags: ['security', 'localhost', 'auth', 'csrf', 'bearer'],
        humanVerified: true,
      }, { ...agyCtx, turn: '3' });
      store.editSlip('engineering', createdEng[0].id, {
        ifRev: s0.slip.headRev ?? s0.slip.rev ?? 2,
        text: 'RFC 6265 cookies are shared across ports on 127.0.0.1. Studio servers issue a single-use #code nonce, exchange it once via POST /api/v1/session/exchange for an in-memory Bearer token, and validate exact Host and Origin 127.0.0.1:<port>.',
        humanVerified: true,
      }, { ...agyCtx, turn: '4' });
    }

    if (createdEng[3]) {
      store.editSlip('engineering', createdEng[3].id, {
        ifRev: 1,
        fix: 'Render dynamic stacked meters with inline SVG <rect x width> geometry attributes and control visibility strictly via element.hidden.',
        tags: ['csp', 'frontend', 'svg', 'security', 'chromium'],
        humanVerified: true,
      }, { ...claudeCtx, turn: '3' });
    }

    if (createdAtlas[0]) {
      store.editSlip('project:atlas-api', createdAtlas[0].id, {
        ifRev: 1,
        rationale: 'Eliminates body-parser whitespace drift, timing attacks, and replay windows over 300s.',
        humanVerified: true,
      }, { ...codexCtx, turn: '3' });
    }

    // Trigger repeatCount >= 2 (Code-Gate promotion candidates) on 2 high-frequency gotchas
    store.rememberSlip({
      vault: 'engineering',
      kind: 'gotcha',
      domain: 'backend',
      text: 'Declaring references(() => parent.id) in Drizzle or SQL creates a foreign key constraint without a B-tree index, causing sequential table scans on parent deletes and join queries.',
    }, codexCtx);
    store.rememberSlip({
      vault: 'engineering',
      kind: 'gotcha',
      domain: 'frontend',
      text: 'When Content-Security-Policy sets style-src self without unsafe-inline, calling element.style.width or setAttribute(style) triggers a CSP violation in Chromium and fails zero-console-error DOM gates.',
    }, claudeCtx);

    // Create 2 pending Agent Proposals on human_verified slips (leaves head_rev intact!)
    let proposalCount = 0;
    if (createdEng[0]) {
      const current0 = store.getSlip('engineering', createdEng[0].id, agyCtx).slip;
      const prop1 = store.editSlip('engineering', createdEng[0].id, {
        ifRev: current0.headRev ?? current0.rev ?? 3,
        title: 'Exchange single-use launch nonce for 8h Bearer + 30/min exchange rate limit',
        text: 'RFC 6265 cookies are shared across ports on 127.0.0.1. Exchange a single-use #code nonce via POST /api/v1/session/exchange (rate-limited to 30/min) for an 8h in-memory Bearer token with constant-time token comparison.',
        rationale: 'Adds explicit 30/min brute-force rate limit and 8h session TTL on top of loopback Host/Origin checks.',
        tags: ['security', 'localhost', 'auth', 'csrf', 'bearer', 'ratelimit'],
      }, {
        actor: 'agent',
        sessionId: 'codex-thr-77d2a19f-atlas',
        harness: 'codex',
        turn: '4',
      });
      if (prop1.action === 'proposed') proposalCount += 1;
    }

    if (createdAtlas[0]) {
      const currentA0 = store.getSlip('project:atlas-api', createdAtlas[0].id, codexCtx).slip;
      const prop2 = store.editSlip('project:atlas-api', createdAtlas[0].id, {
        ifRev: currentA0.headRev ?? currentA0.rev ?? 2,
        title: 'Tighten Atlas API webhook replay window to 180s + atomic event_id dedup',
        text: 'Verify HMAC-SHA256 over raw request bytes via crypto.timingSafeEqual, enforce a tighter 180-second timestamp tolerance, and insert webhook event_id inside BEGIN IMMEDIATE before running handlers.',
        rationale: 'Narrows replay exposure from 300s to 180s and guarantees idempotent event processing on retries.',
        tags: ['webhooks', 'hmac', 'stripe', 'security', 'idempotency'],
      }, {
        actor: 'agent',
        sessionId: 'codex-thr-77d2a19f-atlas',
        harness: 'codex',
        turn: '4',
      });
      if (prop2.action === 'proposed') proposalCount += 1;
    }

    // Create explicit lineage, domain relation, and contradiction edges
    let edgeCount = 0;
    const safeLink = (vault, fromId, toId, edgeKind, label) => {
      if (!fromId || !toId || fromId === toId) return;
      store.linkSlips(vault, { fromId, toId, edgeKind, label }, agyCtx);
      edgeCount += 1;
    };

    if (createdEng.length >= 15) {
      safeLink('engineering', createdEng[0].id, createdEng[10].id, 'relates_to', 'RFC 9457 auth error format');
      safeLink('engineering', createdEng[1].id, createdEng[5].id, 'relates_to', 'SQLite WAL + FTS5 safety');
      safeLink('engineering', createdEng[5].id, createdEng[13].id, 'derived_from', 'Per-vault FTS5 feeds RRF');
      safeLink('engineering', createdEng[3].id, createdEng[9].id, 'relates_to', 'Zero-CSP-error UI motion');
      safeLink('engineering', createdEng[3].id, createdEng[4].id, 'relates_to', 'Studio optical craft');
      safeLink('engineering', createdEng[6].id, createdEng[0].id, 'relates_to', 'Mode A local security boundary');
      safeLink('engineering', createdEng[11].id, createdEng[0].id, 'relates_to', 'Windows loopback & UNC hardening');
      // Explicit contradiction tension edge inside engineering for Contradiction Resolver + amber dashed arc!
      safeLink('engineering', createdEng[14].id, createdEng[10].id, 'contradicts', '30s timeout conflicts with fast fail-closed resilience');
    }

    if (createdAtlas.length >= 5) {
      safeLink('project:atlas-api', createdAtlas[1].id, createdAtlas[0].id, 'relates_to', 'Webhook ingest vs outbound relay');
      safeLink('project:atlas-api', createdAtlas[2].id, createdAtlas[3].id, 'relates_to', 'Integer ledger + atomic debit');
      safeLink('project:atlas-api', createdAtlas[4].id, createdAtlas[2].id, 'blocks', 'Org scope checked before balance debit');
    }

    // Personal Identity Card (consented shared fields + encrypted private fields + pending candidates)
    profileStore.setCardEnabled(true, { actor: 'human' });
    profileStore.setField('timezone', 'UTC', {
      shareWithAgents: true,
      confirmShare: true,
      passphrase: DEMO_UNLOCK_PASSPHRASE,
      actor: 'human',
    });
    profileStore.setField('languages', ['en', 'de'], {
      shareWithAgents: true,
      confirmShare: true,
      passphrase: DEMO_UNLOCK_PASSPHRASE,
      actor: 'human',
    });
    profileStore.setField('hardware', {
      os: 'Linux x86_64',
      cpu: '16-Core Workstation',
      ramGb: 32,
    }, {
      shareWithAgents: true,
      confirmShare: true,
      passphrase: DEMO_UNLOCK_PASSPHRASE,
      actor: 'human',
    });
    profileStore.setField('handles', { github: 'slipdex-demo' }, {
      shareWithAgents: true,
      confirmShare: true,
      passphrase: DEMO_UNLOCK_PASSPHRASE,
      actor: 'human',
    });
    profileStore.setField('email', 'maintainer@slipdex.local', {
      shareWithAgents: false,
      confirmShare: false,
      passphrase: DEMO_UNLOCK_PASSPHRASE,
      actor: 'human',
    });
    profileStore.setField('location', 'Zurich, CH', {
      shareWithAgents: false,
      confirmShare: false,
      passphrase: DEMO_UNLOCK_PASSPHRASE,
      actor: 'human',
    });
    profileStore.queueCandidate({
      field: 'name',
      proposedValue: 'Studio Maintainer',
      sourceSessionId: 'claude-sess-31c8f402-ui',
      sourceHarness: 'claude-code',
    });
    profileStore.queueCandidate({
      field: 'languages',
      proposedValue: ['en', 'de', 'fr'],
      sourceSessionId: 'codex-thr-77d2a19f-atlas',
      sourceHarness: 'codex',
    });

    // Sealed Journal (write-only X25519 + ChaCha20-Poly1305)
    sealedStore.initialize(DEMO_UNLOCK_PASSPHRASE);
    sealedStore.append(
      'Offline hardware recovery key rotation verified; physical recovery slip archived in studio fire-safe drawer B2.'
    );

    // Sample active lease on project:atlas-api so Leases countdown table feels alive
    leaseManager.grantLease({
      vault: 'project:atlas-api',
      sessionId: 'codex-thr-77d2a19f-atlas',
      scope: 'read-write',
      allowedTags: ['webhooks', 'security'],
      ttlMs: 45 * 60 * 1000,
      actor: 'human',
    });

    // Sample cross-harness handoff
    store.handoffSave({
      project: 'atlas-api',
      goal: 'Complete webhook replay tightening and verify multi-viewport Studio UI',
      summary: 'Store Format 2.0 vaults, X25519 sealed-journal, and RRF context-pack online.',
      done: ['Indexed foreign keys', 'Switched studio auth to one-time nonce + Bearer'],
      next: ['Review 2 pending agent proposals on locked slips', 'Export Obsidian .canvas lineage map'],
    }, agyCtx);

    const totalSlips = createdEng.length + createdAtlas.length + createdOps.length;
    return {
      dataDir,
      sessionsDir,
      counts: {
        slips: totalSlips,
        proposals: proposalCount,
        edges: edgeCount,
        sessions: DEMO_SESSIONS.length,
      },
    };
  } finally {
    store.close();
    profileStore.close();
    sealedStore.close();
  }
}
