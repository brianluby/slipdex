# Slipdex v0.2.0 Exact Module Interface Lock (`src/*.mjs`)

Every parallel swarm worker MUST export these exact named functions and object shapes so `bin/slipdex.mjs`, `src/server.mjs`, `src/mcp.mjs`, and `tests/slipdex.test.mjs` integrate on the first pass with zero signature drift.

---

## 0. `src/contracts.mjs` (Already Written - Read-Only Shared Foundation)
- Constants: `VERSION`, `STORE_FORMAT`, `DEFAULT_UI_PORT`, `VALID_KINDS`, `VALID_STATES`, `VALID_VAULT_MODES`, `VALID_ENCRYPTION_TIERS`, `VALID_EDGE_KINDS`, `VALID_PROFILE_FIELDS`, `VALID_ADAPTERS`, `FORBIDDEN_PASSWORD_FLAGS`, `HOBBY_FILTER_TOKENS`, `SECRET_PATTERNS`
- Class: `SlipdexError(code, message, { status, exitCode, detail, errors, hint })` -> `.toProblemDetails(instance, traceId)`
- Helpers:
  - `foldTurkish(str) -> string`
  - `normalizeTags(raw) -> string[]`
  - `normalizeFiles(raw) -> string[]`
  - `slugifyProject(raw) -> string`
  - `normalizeVaultName(raw) -> string`
  - `resolveDataPaths({ dataDir, dbPath, env }) -> { dataRoot, vaultsDir, profileDir, sealedDir, handoffsDir, backupsDir, runtimeDir, catalogPath }`
  - `detectProvenance({ env, actor, sessionId, harness, turn, externalRef }) -> { sourceActor, sourceSessionId, sourceHarness, sourceTurn, externalRef }`
  - `findSecretFingerprints(text) -> Array<{ rule, sha256Prefix, length }>`
  - `redactSecrets(text) -> string`
  - `computeSlipHash({ kind, domain, text }) -> string`
  - `estimateTokens(text) -> number`
  - `resolveConfinedWorkspaceFile(candidatePath, workspaceRoot) -> string | null`

---

## 1. Pod `@slip-core`: `src/driver.mjs`, `src/classifier.mjs`, `src/store.mjs`, `src/migrate.mjs`

### `src/driver.mjs`
- `openSqlite(filePath, { readOnly = false, busyTimeoutMs = 5000 } = {}) -> db`
  - Uses `bun:sqlite` when `globalThis.Bun` exists, otherwise `node:sqlite` (`DatabaseSync`).
  - When `readOnly === true`: fails closed (`SlipdexError('DB_NOT_FOUND', ...)`) if `filePath` does not exist; never calls `mkdirSync` or WAL/DDL writes; opens `{ readOnly: true }`.
  - When `readOnly === false`: ensures parent directory (`0o700`), sets `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`.
  - Unified API on `db`: `.exec(sql)`, `.prepare(sql)` -> `{ get(...p), all(...p), run(...p) }`, `.close()`, `.sqliteVersion` (`string`), `.isWalResetBuggy` (`boolean`, true on `3.50.3` or `3.50.4`).
- `withImmediateTx(db, fn) -> result` (`BEGIN IMMEDIATE` ... `COMMIT` / `ROLLBACK`)
- `onlineBackup(sourceDbPath, destDbPath) -> { destDbPath, bytes, sqliteVersion }`
  - Uses `VACUUM INTO` (with safely escaped single quotes on an opened read-only handle) so committed + WAL frames are snapshotted atomically without modifying `sourceDbPath` and without running `wal_checkpoint(TRUNCATE|RESTART)`.

### `src/classifier.mjs`
- `enforceSecretGuard(text, { allowSecret = false } = {}) -> { ok: true, warnings: [] }` (throws `SlipdexError('BRAIN_001_SECRET_BLOCKED', ...)` with redacted SHA-256 fingerprint if secret matched and `!allowSecret`; NEVER echoes raw secret).
- `synthesizeTitle(text, explicitTitle = '') -> string` (`1..96` trimmed chars, clean sentence/clause boundary).
- `classifyIngest({ text, title, domain, tags, targetVault, skipProfileRouting = false }) -> { action: 'allow' | 'redirect-vault' | 'route-profile-candidate' | 'reject-mixed', targetVault: string, reason?: string, candidate?: { field: string, proposedValue: any } }`
  - Routes explicit first-person PII (`"My email is ..."`, `"My timezone is ..."`, `"Benim e-postam ..."`) to `route-profile-candidate` (or `reject-mixed` `SlipdexError('PROFILE_REVIEW_REQUIRED')` if combined with technical rule).
  - Redirects hobby/RP/SillyTavern (`sillytavern`, `tavern`, `charcard`, `roleplay`, `st card`) away from `engineering` to `targetVault: 'hobby'` (`action: 'redirect-vault'`).

### `src/store.mjs`
- `createSlipdexStore(opts = {})` where `opts = { dataDir?, dbPath?, env?, leaseManager?, profileStore?, sealedStore? }` -> returns store controller `store`:
  - `store.paths` (`resolveDataPaths`)
  - `store.listVaults({ includeSealed = false, sessionContext = {} } = {}) -> Array<{ vaultId, name, storeKind, mode, encryptionTier, createdAt, slipCount?: number, locked: boolean }>` (NOTE: `sealed-journal` omits `slipCount` completely unless human UI unlocked!)
  - `store.ensureVault(name, { mode = 'read-write', encryptionTier = 'open', storeKind = 'text' } = {}) -> VaultMeta`
  - `store.setVaultPolicy(name, { mode?, encryptionTier? }) -> VaultMeta`
  - `store.authorizeVaults({ requestedVault?, project?, explicitVault = false, operation = 'read', actor = 'agent', sessionId?, offTheRecord = false }) -> VaultMeta[]`
  - `store.rememberSlip(input, ctx = {}) -> { action: 'inserted'|'dedup-hit'|'proposed'|'profile-candidate', vault: string, slip?: SlipView, proposal?: ProposalView, candidate?: any, promoteToCodeGate?: boolean, repeatCount?: number }`
    - `input`: `{ title?, text, kind?, domain?, project?, vault?, fix?, rationale?, alternatives?, tags?, files?, confidence?, pinned?, humanVerified?, allowSecret? }`
    - `ctx`: `{ actor?: 'agent'|'human'|'legacy'|'import', sessionId?, harness?, turn?, offTheRecord?, vaultKey?: Buffer }`
  - `store.getSlip(vaultName, id, ctx = {}) -> { slip: SlipView, revisions: RevisionView[], proposals: ProposalView[], edges: EdgeView[] }`
  - `store.listSlips({ vault = 'engineering', state = 'active', kind?, domain?, tag?, limit = 50, cursor = 0, ctx = {} }) -> { items: SlipView[], nextCursor: number | null }`
  - `store.editSlip(vaultName, id, patch, ctx = {}) -> { action: 'updated'|'proposed', slip: SlipView, proposal?: ProposalView }`
    - Requires `patch.ifRev` (`number`); uses `BEGIN IMMEDIATE` CAS; if `actor === 'agent'` and `(human_verified === 1 || legacy_locked === 1)`, leaves `head_rev` unchanged and creates row in `memory_proposals`!
  - `store.archiveSlip(vaultName, id, { ifRev? } = {}, ctx = {}) -> { action: 'archived'|'proposed', slip?: SlipView, proposal?: ProposalView }` (`forget`)
  - `store.supersedeSlip(vaultName, oldId, newInput, ctx = {}) -> { action: 'superseded'|'proposed', oldSlip: SlipView, newSlip?: SlipView, proposal?: ProposalView }`
  - `store.undoSlip(vaultName, id, { toRev, ifRev }, ctx = {}) -> { action: 'restored'|'proposed', slip: SlipView, proposal?: ProposalView }`
  - `store.listProposals({ vault?, status = 'pending', ctx = {} } = {}) -> ProposalView[]`
  - `store.decideProposal(vaultName, proposalId, { outcome: 'accepted'|'rejected'|'withdrawn' }, ctx = {}) -> { outcome, proposalId, appliedRev: number | null, slip: SlipView }` (enforces CAS against `base_rev === current head_rev`; throws `SlipdexError('STALE_PROPOSAL_CONFLICT', ..., { status: 409 })` on race loss!)
  - `store.linkSlips(vaultName, { fromId, toId, edgeKind, label?, validFrom?, validUntil? }, ctx = {}) -> EdgeView`
  - `store.recallSlips(query, { vault?, project?, kind?, domain?, tags?, limit = 8, includeSuperseded = false, noTouch = false, ctx = {} } = {}) -> { query, vaultsQueried: string[], hits: SlipHit[] }`
  - `store.buildContextPack(query, { project?, vault?, domain?, files?, budget = 1200, includeSuperseded = false, dedupeRulesFiles = [], sharedProfile = null, ctx = {} } = {}) -> { query, budgetTokens, estimatedTokens, sha256, vaultsQueried, sharedProfile, sections: { preferences, gotchas, decisionsAndPatterns }, markdown }`
  - `store.getGraph({ vaults?, domain?, kind?, query?, budgetPreviewTokens?, ctx = {} } = {}) -> { nodes: GraphNode[], edges: GraphEdge[], clusters: ClusterMeta[], highlightedIds: string[] }`
  - `store.getStats({ vault?, ctx = {} } = {}) -> { vaults: Array<{ name, mode, encryptionTier, activeCount, supersededCount, archivedCount, proposalCount, edgeCount, ftsSynced: boolean, ftsRankIntegrity: boolean, integrity: string, journalMode: string }>, totals: { active: number, superseded: number, archived: number } }` (strictly omits `sealed-journal` and unauthorized gated/encrypted vaults)
  - `store.runAudit({ target?, vault?, workspaceRoot?, strict = false, ctx = {} } = {}) -> AuditReport` (`BRAIN-001..008`, redacted fingerprints, workspace-confined link check)
  - `store.runAuditStale({ vault?, domain?, ctx = {} } = {}) -> StaleReport` (`contradictionCandidates`, `codeGateCandidates`, `dormantEntries`)
  - `store.handoffSave(input, ctx)` / `store.handoffShow(project, ctx)` / `store.handoffClear(project, ctx)`
  - `store.doctor() -> DoctorReport` (checks Node/Bun version, SQLite version & `3.50.3-3.50.4` WAL advisory, WSL `/mnt/c` DrvFs hazard, catalog & FTS `rank=1` integrity)
  - `store.close()`

### `src/migrate.mjs`
- `migrateLegacyBrainDb({ sourceDbPath, sourceHandoffsDir?, dataDir?, dryRun = false }) -> MigrationReport`
  - Snapshots `sourceDbPath` via `onlineBackup` into `backups/`, leaves `sourceDbPath` untouched, repairs space-flattened tags, normalizes `C:\...` project paths, routes trading (`trading` on-demand/gated), operational account notes (`ops` on-demand/gated), and hobby/ST (`hobby` on-demand/gated) out of `engineering`, preserves original IDs/counters/lineage, and asserts 100% row reconciliation + `PRAGMA integrity_check` + `foreign_key_check` + `current_fts` `rank=1`.

---

## 2. Pod `@slip-crypto`: `src/crypto.mjs`, `src/sealed.mjs`, `src/profile.mjs`, `src/leases.mjs`

### `src/crypto.mjs`
- `derivePassphraseKey(passphrase, saltBuf?, params?) -> { key: Buffer, salt: Buffer, params: object }`
- `zeroBuffer(buf) -> void`
- `encryptAead(plaintextBuf, keyBuf, aadBuf?) -> Buffer` (`chacha20-poly1305`)
- `decryptAead(blobBuf, keyBuf, aadBuf?) -> Buffer`
- `generateSealedKeypair(passphrase) -> { keyId, algorithm, publicKeyRaw: Buffer, encryptedPrivkey: Buffer, kdfParamsJson: string }`
- `unlockSealedPrivateKey(encryptedPrivkeyBuf, passphrase, kdfParamsJson, keyId) -> KeyObject`
- `sealPayload(plaintextUtf8, publicKeyRawBuf, keyId) -> Buffer` (ephemeral X25519 + HKDF-SHA256 + ChaCha20-Poly1305)
- `unsealPayload(ciphertextBuf, privateKeyObj, keyId) -> string`

### `src/sealed.mjs`
- `createSealedStore({ dataDir, dbPath, env } = {}) -> sealedStore`:
  - `isInitialized() -> boolean`
  - `initialize(passphrase) -> { keyId, createdAt }`
  - `append(plaintextUtf8) -> { receipt: string, keyId: string }` (works while locked via `public_key_raw`! If not yet initialized with a human passphrase, auto-generates a local sealed keypair whose recovery wrapper is stored in `sealed/bootstrap.key` `0o600` or requires `initialize`, documented clearly — better: allow `initialize(passphrase)` AND if `append` is called before `initialize`, initialize an ephemeral sealed public/private pair sealed under a machine bootstrap key until human sets passphrase via `rekey(passphrase)` so zero-setup `slipdex sealed append --stdin` works out of the box AND human passphrase lock works!)
  - `unlockAndRead(passphrase, { receipt? } = {}) -> Array<{ receipt, keyId, text, capturedAt }>`
  - `close()`

### `src/profile.mjs`
- `createProfileStore({ dataDir, dbPath, env } = {}) -> profileStore`:
  - `getAgentProjection() -> Record<string, any> | null` (reads ONLY `card_enabled = 1 AND share_with_agents = 1` `shared_json`; `<1ms`; zero private keys/fields!)
  - `formatMarkdownProjection() -> string` (`"## Shared profile\n{...}"` or `""`)
  - `getHumanView({ passphrase? } = {}) -> { cardEnabled: boolean, encryptedLocked: boolean, fields: Record<string, { shareWithAgents: boolean, value: any, locked: boolean, version: number, updatedAt: number }>, candidates: Array<any>, agentPreviewMarkdown: string, agentPreviewJson: Record<string, any> | null }`
  - `setCardEnabled(enabled, { actor = 'human' } = {}) -> { cardEnabled: boolean }`
  - `setField(field, value, { shareWithAgents = false, confirmShare = false, passphrase?, actor = 'human' } = {})` (enforces typed validation + resets `shareWithAgents = 0` on value change unless `confirmShare === true`)
  - `setFieldShare(field, shareWithAgents, { passphrase?, actor = 'human' } = {})`
  - `queueCandidate({ field, proposedValue, sourceSessionId?, sourceHarness? }) -> { candidateId, field, status: 'pending' }`
  - `decideCandidate(candidateId, { outcome: 'approved'|'rejected', shareWithAgents = false, passphrase? })`
  - `close()`

### `src/leases.mjs`
- `createLeaseManager({ dataDir, dbPath, env } = {}) -> leaseManager`:
  - `isOffTheRecord(env?, flags?) -> boolean`
  - `startOffTheRecordSession({ sessionId?, ttlMs = 14400000 } = {}) -> { sessionToken, sessionId, expiresAt }`
  - `grantLease({ vault, sessionId = '*', scope = 'read', allowedTags = [], ttlMs = 1800000, derivedKeyBuf = null, actor = 'human' }) -> LeaseRecord`
  - `checkAccess({ vault, mode, encryptionTier, sessionId, explicitVault = false, operation = 'read', tags = [] }) -> { allowed: boolean, reason?: string, lease?: LeaseRecord }`
  - `listActiveLeases() -> LeaseRecord[]`
  - `revokeLease(leaseId) -> boolean`
  - `panicLockAll() -> { clearedLeases: number, clearedKeys: number }`
  - `promptPassphraseInteractive(promptLabel) -> Promise<string>`
  - `requestOutOfBandAccess({ vault, reason, sessionId, requiresPassphrase = false, ttlMs = 1800000, nonInteractiveApproveForTest = null }) -> Promise<{ approved: boolean, lease?: LeaseRecord, reason?: string }>`

---

## 3. Pod `@slip-interop`: `src/interop.mjs`, `src/sessions.mjs`, `src/mcp.mjs`

### `src/interop.mjs`
- `importExternal({ store, profileStore, sourcePath, format, vault = 'engineering', dryRun = false, allowSecret = false, ctx = {} }) -> { format, dryRun, imported: number, deduplicated: number, profileCandidates: number, edgesImported: number, warnings: string[], preview: Array<any> }`
  - Supported `format` values: `'native-jsonl'`, `'obsidian'`, `'opencode'`, `'antigravity'`, `'claude-memory'`, `'codex'`, `'cursor'`, `'mcp-memory'`
- `exportExternal({ store, profileStore, targetPath, format, vault = 'engineering', project?, includeSharedProfile = false, dryRun = false, ctx = {} }) -> { format, dryRun, targetPath, exportedCount: number, filesWritten: string[], canvasPath?: string }`
  - `obsidian` exports `<id>.md` + `INDEX.md` + **JSON Canvas 1.0 `memory-graph.canvas`** (domain groups, color `"1".."6"`, directed lineage edges) AND `obsidian` import parses both `.md` and `.canvas`!
  - `antigravity` writes `.agents/rules/slipdex-<scope>.md` `<= 22 KB` (never overwrites `GEMINI.md`).
  - `claude-memory` writes `MEMORY.md` `<= 180` lines / `<= 22 KB` + topic `.md`.
  - `codex` & `opencode` update fenced `<!-- slipdex:start -->...<!-- slipdex:end -->` block `<= 30 KiB` in `AGENTS.md` (and `.opencode/memory/slipdex.md` for `opencode`).

### `src/sessions.mjs`
- `discoverSessions({ customDirs = [], harnessFilter?, limit = 40, store? } = {}) -> SessionSummary[]`
  - Scans read-only across Antigravity (`~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`), Codex (`~/.codex/sessions`), Claude Code (`~/.claude/projects`), OpenCode (`~/.local/share/opencode` & `~/.config/opencode`), plus `customDirs`.
- `listSessionCandidates({ customDirs = [], harnessFilter?, includeHostDirs = true } = {}) -> Array<{ file: string, harness: string, mtimeMs: number }>`
- `loadSessionForHarvest(filePath, hint) -> LoadedSession`
- `readSessionTimeline(sessionRef, { customDirs = [], store? } = {}) -> { sessionId, harness, title, startedAt, updatedAt, turnCount, turns: Array<{ turnIndex: number, role: string, timestamp: string | null, summary: string, textPreview: string, filesTouched: string[], linkedSlips: Array<{ id: number, vault: string, title: string }> }> }`
- `distillTurnToSlip({ store, sessionRef, turnIndex, vault = 'engineering', kind = 'decision', domain = 'general', customTitle?, customText?, fix?, rationale?, tags = [], customDirs = [] }) -> { slip, origin }`
- `compileForkCapsule({ store, sessionRef, upToTurn, branchGoal = '', vault = 'engineering', budget = 1000, outPath?, customDirs = [], spawnAntigravity = false, env = process.env }) -> Promise<{ sessionId, harness, upToTurn, outPath: string | null, markdown: string, starterPrompt: string, spawnedConversationId: string | null }>`

### `src/mcp.mjs`
- `runMcpStdioServer({ store, profileStore, leaseManager, customSessionDirs = [] }) -> Promise<void>` (JSON-RPC 2.0 over `stdin`/`stdout`, 6 tools: `slipdex_recall`, `slipdex_context_pack`, `slipdex_remember`, `slipdex_propose_edit`, `slipdex_session_fork`, `slipdex_vault_status`; zero non-JSON writes to `stdout`!).
- `resolveMcpClientConfigPath(client, { homeDir?, env?, platform? } = {}) -> string`
- `setupMcpClient({ client, dryRun = false, configPathOverride?, homeDir?, env?, platform?, serverCommand? }) -> { client, normalizedClient, configPath, backupPath: string | null, changed: boolean, dryRun, snippet: object }`

---

## 4. Pod `@gpt-ui-artisan`: `src/demo-seed.mjs`, `src/server.mjs`, `public/*`, `bin/*`

### `src/demo-seed.mjs`
- `seedDemoWorkspace(targetDataDir) -> { dataDir, sessionsDir, counts: { slips: number, proposals: number, edges: number, sessions: number } }`

### `src/server.mjs`
- `STUDIO_RUNTIME_FILENAME` (`'studio-runtime.json'`)
- `tryReuseStudioSingleton({ dataDir?, dbPath?, env = process.env, timeoutMs = 800 } = {}) -> Promise<{ reused: boolean, reusedSingleton?: boolean, host?: '127.0.0.1', port?: number, url?: string, launchUrl?: string, pid?: number, rssBytes?: number, reason?: string }>`
- `startStudioServer({ store, profileStore, sealedStore, leaseManager, port = 4377, demo = false, customSessionDirs = [], writeSessionTokenPath = null, idleTimeoutMs = 0, writeRuntimeFile = true, onIdleShutdown = null }) -> Promise<{ server, host: '127.0.0.1', port: number, launchUrl: string, bootstrapCode: string, runtimePath: string | null, idleTimeoutMs: number, close: () => Promise<void>, closed: Promise<void> }>`
  - Writes `<dataDir>/studio-runtime.json` (`0o600`, atomic temp+rename) and cleans it up on `close()`.
  - Exposes `POST /api/auth/mint-code` (`x-slipdex-mint-secret` verified with `crypto.timingSafeEqual`) and `POST /api/ping` (Bearer-authenticated active-tab heartbeat).
- `exportStaticStudio({ outDir, sourceDataDir? }) -> Promise<{ outDir: string, filesWritten: string[] }>`

---

## 5. v0.2.0 Core Systems Modules: `src/desktop.mjs`, `src/onboard.mjs`, `src/harvest.mjs`

### `src/desktop.mjs`
- `renderIconSvg() -> string`
- `renderIconPng(size = 512) -> Buffer` (pure-Node anti-aliased SDF rasterizer + CRC32/`zlib.deflateSync` PNG encoder)
- `renderIconIco(sizes = [16, 32, 48, 256]) -> Buffer` (Windows `ICONDIR`/`ICONDIRENTRY` container with magic `00 00 01 00` and embedded PNG frames)
- `writeBrandAssets(assetsDir?) -> { assetsDir, svgPath, pngPath, icoPath }`
- `parseIdleTimeoutMs(raw, defaultMs = 1800000) -> number`
- `formatIdleTimeoutArg(ms) -> string`
- `installDesktopLauncher({ dataDir?, dbPath?, shortcutDir?, platform?, idleTimeout = '30m', port?, homeOverride?, dryRun = false, env = process.env }) -> DesktopInstallReport`
- `uninstallDesktopLauncher({ dataDir?, dbPath?, shortcutDir?, platform?, homeOverride?, env = process.env }) -> DesktopUninstallReport`
- `getDesktopStatus({ dataDir?, dbPath?, shortcutDir?, platform?, homeOverride?, env = process.env }) -> DesktopStatusReport`
- `openDesktopStudio({ dataDir?, dbPath?, port?, idleTimeout = '30m', noOpen = false, env = process.env }) -> Promise<DesktopOpenReport>`

### `src/onboard.mjs`
- `ONBOARD_CLIENTS`: `['antigravity', 'codex', 'claude-code', 'claude-desktop', 'cursor', 'opencode']`
- `PROTOCOL_START_MARKER` / `PROTOCOL_END_MARKER`
- `renderSlipdexSkillMarkdown() -> string`
- `renderCursorRuleMdc() -> string`
- `renderAgentsProtocolBlock() -> string`
- `detectInstalledClients({ homeDir?, env?, platform? } = {}) -> string[]`
- `injectWorkspaceAgentsProtocol(workspaceDir, { dryRun = false } = {}) -> { workspaceDir, agentsPath, changed, dryRun }`
- `runOnboardInit({ clients?, workspace?, desktop = false, idleTimeout = '30m', port?, shortcutDir?, platform?, homeOverride?, dataDir?, dbPath?, dryRun = false, env = process.env } = {}) -> OnboardReport`

### `src/harvest.mjs`
- `inferHarvestVault({ explicitVault?, explicitProject?, filesTouched = [] } = {}) -> string`
- `harvestSessions({ store, since?, limit = 30, harness = 'all', project?, vault?, customDirs = [], includeHostDirs?, dryRun = false, ctx? }) -> HarvestReport`
- `buildHarvestAgentPack({ store, outPath, since?, limit = 30, harness = 'all', project?, vault?, customDirs = [], includeHostDirs?, tokenBudget = 6000, ctx? }) -> AgentPackReport`
- `applyHarvestAgentPack({ store, inPath?, rawJson?, defaultVault?, defaultProject?, dryRun = false, ctx? }) -> ApplyPackReport`

### `bin/slipdex.mjs` & `bin/brain-shim.mjs`
- Full CLI implementing all subcommands (`init`, `harvest`, `desktop`, `ui --singleton --idle-timeout`, plus all v0.1.0 subcommands) + strict unknown-flag rejection (`exit 2`) + `--password`/`--passphrase` hard ban (`exit 2`) + `--stdin` / `--input-json` + legacy `brain` compatibility shim.
