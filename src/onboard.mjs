import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { SlipdexError, resolveDataPaths } from './contracts.mjs';
import { installDesktopLauncher } from './desktop.mjs';
import { resolveMcpClientConfigPath, setupMcpClient } from './mcp.mjs';
import { createLeaseManager } from './leases.mjs';
import { createProfileStore } from './profile.mjs';
import { createSealedStore } from './sealed.mjs';
import { createSlipdexStore } from './store.mjs';

export const ONBOARD_CLIENTS = Object.freeze([
  'antigravity',
  'codex',
  'claude-code',
  'claude-desktop',
  'cursor',
  'opencode',
]);

export const PROTOCOL_START_MARKER = '<!-- slipdex:protocol:start -->';
export const PROTOCOL_END_MARKER = '<!-- slipdex:protocol:end -->';

function buildProtocolBody() {
  return [
    '## Slipdex Memory Protocol',
    '',
    'Use Slipdex to recall verified context at task start and record durable engineering lessons without bloating prompt history.',
    '',
    '### 1. Turn-0 Recall',
    '- Before architectural changes, cross-module edits, or non-trivial debugging, call MCP `slipdex_context_pack` (`query`, `budget: 800`) or run:',
    '  `slipdex context-pack "<task summary>" --budget 800 --json`',
    '- For targeted lookups on a specific module or error code, call `slipdex_recall` or run `slipdex recall "<keywords>" --no-touch --json`.',
    '',
    '### 2. Automatic Write Triggers',
    '- **Bug Root Causes (`gotcha`):** After reproducing and fixing a non-trivial bug, immediately record the root cause and fix via `slipdex_remember` (`kind: "gotcha"`, `fix`, `files`) or `slipdex gotcha "<root cause>" --fix "<remediation>" --files "<path>"`.',
    '- **Architectural Trade-offs (`decision`):** When locking a schema, protocol, dependency, or concurrency design, record the choice and rationale via `slipdex_remember` (`kind: "decision"`, `rationale`, `files`) or `slipdex decision "<choice>" --rationale "<why>"`.',
    '- **Explicit Workflow Rules (`preference`):** When the user states a persistent coding or workflow preference, record it via `slipdex_remember` (`kind: "preference"`, `pinned: true`) or `slipdex prefer "<rule>" --pinned`.',
    '- Never store API keys, tokens, passwords, or private credentials in memory vaults.',
    '',
    '### 3. Evolution, Lineage & Session Harvesting',
    '- When an older decision changes, preserve history with `slipdex supersede <id> "<updated rule>"` instead of creating conflicting duplicates.',
    '- Update mutable notes safely with CAS revision checks: `slipdex edit <id> --if-rev <n> --text "<updated>"` (or `slipdex_propose_edit` on human-verified slips).',
    '- Connect related or contradicting slips with `slipdex link <fromId> <toId> --kind relates_to|supersedes|contradicts`.',
    '- Distill historical chat transcripts idempotently with `slipdex harvest` (or `slipdex harvest --agent-pack <out.md>` followed by `slipdex harvest --apply-pack <in.json>`).',
  ].join('\n');
}

export function renderSlipdexSkillMarkdown() {
  return [
    '---',
    'name: slipdex',
    'description: >-',
    '  Local multi-vault agent memory, hybrid FTS5 recall, revision lineage, and',
    '  session harvesting via Slipdex MCP and CLI. Activate at task start for context',
    '  recall and whenever recording bug gotchas, architectural decisions, or user preferences.',
    '---',
    '',
    '# Slipdex Skill',
    '',
    buildProtocolBody(),
    '',
  ].join('\n');
}

export function renderCursorRuleMdc() {
  return [
    '---',
    'description: Slipdex Turn-0 recall, automatic gotcha/decision capture, and lineage protocol',
    'globs: "**/*"',
    'alwaysApply: true',
    '---',
    '',
    buildProtocolBody(),
    '',
  ].join('\n');
}

export function renderAgentsProtocolBlock() {
  return [
    PROTOCOL_START_MARKER,
    buildProtocolBody(),
    PROTOCOL_END_MARKER,
  ].join('\n');
}

function ensureSafeDirectory(rawDir, label) {
  if (typeof rawDir !== 'string' || !rawDir.trim() || /^[\\/]{2}/.test(rawDir.trim())) {
    throw new SlipdexError('INVALID_PATH', `Invalid ${label}: a local directory path is required.`, {
      status: 422,
      exitCode: 2,
    });
  }
  const resolved = path.resolve(rawDir);
  let ancestor = resolved;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const realAncestor = fs.realpathSync(ancestor);
  if (/^[\\/]{2}/.test(realAncestor)) {
    throw new SlipdexError('INVALID_PATH', `Network UNC paths are forbidden for ${label}.`, {
      status: 422,
      exitCode: 2,
    });
  }
  return { resolved, realAncestor };
}

function atomicWriteTextIfChanged(filePath, content, mode = 0o600) {
  const rawResolved = path.resolve(filePath);
  if (/^[\\/]{2}/.test(rawResolved)) {
    throw new SlipdexError('INVALID_PATH', 'Refusing to write to UNC path.', { status: 422, exitCode: 2 });
  }
  const dir = path.dirname(rawResolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const realDir = fs.realpathSync(dir);
  const target = path.resolve(realDir, path.basename(rawResolved));
  const tmp = path.resolve(realDir, `.slipdex-onboard-${crypto.randomUUID()}.tmp`);
  if (!target.startsWith(realDir + path.sep) || !tmp.startsWith(realDir + path.sep)) {
    throw new SlipdexError('INVALID_PATH', 'Onboarding path escaped directory confinement.', { status: 422, exitCode: 2 });
  }
  let existingStat = null;
  if (fs.existsSync(target)) {
    existingStat = fs.lstatSync(target);
    if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
      throw new SlipdexError('INVALID_PATH', `Refusing to overwrite non-regular or symlinked file: ${target}`, {
        status: 422,
        exitCode: 2,
      });
    }
    const realExisting = fs.realpathSync(target);
    if (!realExisting.startsWith(realDir + path.sep)) {
      throw new SlipdexError('INVALID_PATH', 'Existing target resolved outside directory confinement.', { status: 422, exitCode: 2 });
    }
    const current = fs.readFileSync(realExisting, 'utf8');
    if (current === content) {
      return { written: false, path: target };
    }
  }
  const fd = fs.openSync(tmp, 'wx', existingStat?.mode ?? mode);
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { written: true, path: target };
}

function resolveCompanionSkillSpec(client, { home, isolated, env, platform }) {
  const configHome = isolated ? path.join(home, '.config') : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  switch (client) {
    case 'antigravity':
      return { path: path.join(home, '.gemini', 'config', 'skills', 'slipdex', 'SKILL.md'), content: renderSlipdexSkillMarkdown() };
    case 'codex': {
      const codexRoot = isolated ? path.join(home, '.codex') : (env.CODEX_HOME || path.join(home, '.codex'));
      return { path: path.join(codexRoot, 'skills', 'slipdex', 'SKILL.md'), content: renderSlipdexSkillMarkdown() };
    }
    case 'claude-code':
      return { path: path.join(home, '.claude', 'skills', 'slipdex', 'SKILL.md'), content: renderSlipdexSkillMarkdown() };
    case 'cursor':
      return { path: path.join(home, '.cursor', 'rules', 'slipdex.mdc'), content: renderCursorRuleMdc() };
    case 'opencode':
      return { path: path.join(configHome, 'opencode', 'skills', 'slipdex', 'SKILL.md'), content: renderSlipdexSkillMarkdown() };
    case 'claude-desktop':
      return null;
    default:
      return null;
  }
}

/**
 * Auto-detect installed agent harnesses under `home`.
 */
export function detectInstalledClients({ homeDir, env = process.env, platform = process.platform } = {}) {
  const isolated = Boolean(homeDir);
  const home = isolated ? path.resolve(homeDir) : os.homedir();
  const configHome = isolated ? path.join(home, '.config') : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  const dataHome = isolated ? path.join(home, '.local', 'share') : (env.XDG_DATA_HOME || path.join(home, '.local', 'share'));
  const codexRoot = isolated ? path.join(home, '.codex') : (env.CODEX_HOME || path.join(home, '.codex'));
  const claudeDesktopDir = path.dirname(resolveMcpClientConfigPath('claude-desktop', { homeDir: isolated ? home : undefined, env, platform }));

  const detected = [];
  if (fs.existsSync(path.join(home, '.gemini'))) detected.push('antigravity');
  if (fs.existsSync(codexRoot)) detected.push('codex');
  if (fs.existsSync(path.join(home, '.claude')) || fs.existsSync(path.join(home, '.claude.json'))) {
    detected.push('claude-code');
  }
  if (fs.existsSync(claudeDesktopDir)) detected.push('claude-desktop');
  if (fs.existsSync(path.join(home, '.cursor'))) detected.push('cursor');
  if (fs.existsSync(path.join(configHome, 'opencode')) || fs.existsSync(path.join(dataHome, 'opencode'))) {
    detected.push('opencode');
  }
  return detected;
}

function parseRequestedClients(rawClients, detectionOpts) {
  const detected = detectInstalledClients(detectionOpts);
  if (!rawClients) {
    return {
      detectedClients: detected,
      selectedClients: detected.length > 0 ? detected : ['antigravity', 'codex', 'claude-code', 'cursor', 'opencode'],
    };
  }
  const raw = Array.isArray(rawClients) ? rawClients.join(',') : String(rawClients);
  const parts = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (parts.includes('all')) {
    return { detectedClients: detected, selectedClients: [...ONBOARD_CLIENTS] };
  }

  const normalized = [];
  for (const p of parts) {
    const mapped = p === 'claude' ? 'claude-code' : p;
    if (!ONBOARD_CLIENTS.includes(mapped)) {
      throw new SlipdexError(
        'INVALID_MCP_CLIENT',
        `Unsupported client "${p}" in --clients (expected all or ${ONBOARD_CLIENTS.join(',')})`,
        { status: 422, exitCode: 2 }
      );
    }
    if (!normalized.includes(mapped)) normalized.push(mapped);
  }
  return { detectedClients: detected, selectedClients: normalized };
}

/**
 * Idempotently inject or update the Slipdex protocol block inside `<workspaceDir>/AGENTS.md` (`SEC-005`).
 */
export function injectWorkspaceAgentsProtocol(workspaceDir, { dryRun = false } = {}) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim() || /^[\\/]{2}/.test(workspaceDir.trim())) {
    throw new SlipdexError('INVALID_WORKSPACE', 'Workspace path must be a local directory.', { status: 422, exitCode: 2 });
  }
  const resolvedCandidate = path.resolve(workspaceDir);
  if (!fs.existsSync(resolvedCandidate) || !fs.statSync(resolvedCandidate).isDirectory()) {
    throw new SlipdexError('INVALID_WORKSPACE', `Workspace directory does not exist: ${resolvedCandidate}`, {
      status: 422,
      exitCode: 2,
    });
  }
  const realWorkspace = fs.realpathSync(resolvedCandidate);
  if (/^[\\/]{2}/.test(realWorkspace)) {
    throw new SlipdexError('INVALID_WORKSPACE', 'Network UNC workspaces are forbidden.', { status: 422, exitCode: 2 });
  }

  const agentsPath = path.join(realWorkspace, 'AGENTS.md');
  if (fs.existsSync(agentsPath)) {
    const st = fs.lstatSync(agentsPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new SlipdexError('INVALID_WORKSPACE', 'Refusing to modify symlinked or non-regular AGENTS.md.', {
        status: 422,
        exitCode: 2,
      });
    }
    const realAgents = fs.realpathSync(agentsPath);
    if (!realAgents.startsWith(realWorkspace.endsWith(path.sep) ? realWorkspace : realWorkspace + path.sep)) {
      throw new SlipdexError('INVALID_WORKSPACE', 'AGENTS.md escaped workspace confinement.', {
        status: 422,
        exitCode: 2,
      });
    }
  }

  const block = renderAgentsProtocolBlock();
  const existing = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, 'utf8') : '';
  const nl = existing.includes('\r\n') ? '\r\n' : '\n';
  const normalizedBlock = nl === '\r\n' ? block.replace(/\n/g, '\r\n') : block;

  let nextContent;
  const startIdx = existing.indexOf(PROTOCOL_START_MARKER);
  const endIdx = existing.indexOf(PROTOCOL_END_MARKER);
  if (startIdx >= 0 && endIdx > startIdx) {
    const afterEnd = endIdx + PROTOCOL_END_MARKER.length;
    nextContent = existing.slice(0, startIdx) + normalizedBlock + existing.slice(afterEnd);
  } else if (existing.trim().length > 0) {
    nextContent = `${existing.trimEnd()}${nl}${nl}${normalizedBlock}${nl}`;
  } else {
    nextContent = `# Workspace Agent Instructions${nl}${nl}${normalizedBlock}${nl}`;
  }

  const changed = nextContent !== existing;
  if (!dryRun && changed) {
    atomicWriteTextIfChanged(agentsPath, nextContent, 0o644);
  }

  return {
    workspaceDir: realWorkspace,
    agentsPath,
    changed,
    dryRun: Boolean(dryRun),
  };
}

/**
 * One-command multi-agent onboarding (`slipdex init`).
 */
export function runOnboardInit({
  clients,
  workspace,
  desktop = false,
  idleTimeout = '30m',
  port,
  shortcutDir,
  platform = process.platform,
  homeOverride: explicitHomeOverride,
  dataDir: explicitDataDir,
  dbPath,
  dryRun = false,
  env = process.env,
} = {}) {
  const rawHomeOverride = explicitHomeOverride || env.SLIPDEX_HOME_OVERRIDE || '';
  const isolated = Boolean(rawHomeOverride);
  let targetHome = os.homedir();
  if (isolated) {
    const safeHome = ensureSafeDirectory(rawHomeOverride, '--home / SLIPDEX_HOME_OVERRIDE');
    if (!dryRun) {
      fs.mkdirSync(safeHome.resolved, { recursive: true, mode: 0o700 });
      targetHome = fs.realpathSync(safeHome.resolved);
    } else {
      targetHome = safeHome.resolved;
    }
  }

  const hasCustomStoreTarget = Boolean(explicitDataDir || dbPath || env.SLIPDEX_HOME || isolated);
  const effectiveDataDir = explicitDataDir
    || env.SLIPDEX_HOME
    || (isolated ? path.join(targetHome, '.slipdex') : undefined);
  const dataPaths = resolveDataPaths({ dataDir: effectiveDataDir, dbPath, env });

  const { detectedClients, selectedClients } = parseRequestedClients(clients, {
    homeDir: isolated ? targetHome : undefined,
    env,
    platform,
  });

  const clientReports = [];
  for (const client of selectedClients) {
    const mcpReport = setupMcpClient({
      client,
      dryRun,
      homeDir: isolated ? targetHome : undefined,
      dataDir: hasCustomStoreTarget && !dbPath ? dataPaths.dataRoot : undefined,
      dbPath: dbPath ? path.resolve(dbPath) : undefined,
      env,
      platform,
    });

    const skillSpec = resolveCompanionSkillSpec(client, {
      home: targetHome,
      isolated,
      env,
      platform,
    });
    let skillPath = null;
    let skillChanged = false;
    if (skillSpec) {
      skillPath = skillSpec.path;
      if (dryRun) {
        const current = fs.existsSync(skillPath) ? fs.readFileSync(skillPath, 'utf8') : null;
        skillChanged = current !== skillSpec.content;
      } else {
        const writeRes = atomicWriteTextIfChanged(skillPath, skillSpec.content, 0o644);
        skillChanged = writeRes.written;
      }
    }

    clientReports.push({
      client,
      mcpConfigPath: mcpReport.configPath,
      mcpChanged: Boolean(mcpReport.changed),
      backupPath: mcpReport.backupPath,
      skillPath,
      skillChanged,
    });
  }

  let workspaceReport = null;
  if (workspace) {
    workspaceReport = injectWorkspaceAgentsProtocol(workspace, { dryRun });
  }

  let vaultInitialized = false;
  let doctorOk = true;
  if (!dryRun) {
    const storeOpts = { dataDir: dataPaths.dataRoot, dbPath, env };
    const leaseManager = createLeaseManager(storeOpts);
    const profileStore = createProfileStore({ ...storeOpts, leaseManager });
    const sealedStore = createSealedStore({ ...storeOpts, leaseManager });
    const store = createSlipdexStore({
      ...storeOpts,
      leaseManager,
      profileStore,
      sealedStore,
    });
    try {
      store.ensureVault('engineering', { mode: 'read-write', encryptionTier: 'open' });
      vaultInitialized = true;
      const doc = store.doctor();
      doctorOk = doc.ok !== false;
    } finally {
      store.close();
      profileStore.close();
      sealedStore.close();
    }
  }

  let desktopReport = null;
  if (desktop) {
    desktopReport = installDesktopLauncher({
      dataDir: dataPaths.dataRoot,
      dbPath,
      shortcutDir,
      platform,
      idleTimeout,
      port,
      homeOverride: isolated ? targetHome : undefined,
      dryRun,
      env,
    });
  }

  return {
    ok: doctorOk,
    dryRun: Boolean(dryRun),
    homeDir: targetHome,
    dataDir: dataPaths.dataRoot,
    vaultInitialized,
    doctorOk,
    detectedClients,
    configuredClients: selectedClients,
    clients: clientReports,
    workspace: workspaceReport,
    desktop: desktopReport,
  };
}
