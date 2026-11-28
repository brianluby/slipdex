import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  VERSION, VALID_KINDS, SlipdexError, detectProvenance, findSecretFingerprints,
  normalizeVaultName, redactValueDeep,
} from './contracts.mjs';
import { compileForkCapsule } from './sessions.mjs';

const protocols = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const privateVaults = new Set(['sealed-journal', 'personal-profile']);
const maxMessageBytes = 4 * 1024 * 1024;

const string = { type: 'string' };
const boolean = { type: 'boolean' };
const strings = { type: 'array', items: string };
const kind = { type: 'string', enum: VALID_KINDS };
const integer = { type: 'integer', minimum: 1 };
const memoryFields = { title: string, text: string, fix: string, rationale: string, tags: strings, files: strings };
const queryFields = { query: string, vault: string, project: string, domain: string };
const tools = [
  tool('slipdex_recall', 'Find relevant slips.', { ...queryFields, kind, tags: strings, limit: integer }, ['query']),
  tool('slipdex_context_pack', 'Build a token-budgeted memory context pack.', {
    ...queryFields, files: strings, budget: integer, includeSharedProfile: boolean,
  }, ['query']),
  tool('slipdex_remember', 'Remember a slip or queue it for review.', {
    ...memoryFields, vault: string, project: string, domain: string, kind, pinned: boolean,
  }, ['text'], false),
  tool('slipdex_propose_edit', 'Submit an edit against a specific slip revision.', {
    ...memoryFields, vault: string, id: integer, ifRev: integer,
  }, ['id', 'ifRev'], false, false),
  tool('slipdex_session_fork', 'Build a fork capsule from a local session.', {
    sessionRef: string, upToTurn: integer, branchGoal: string, vault: string, budget: integer,
  }, ['sessionRef']),
  tool('slipdex_vault_status', 'Inspect available vaults and their status.', { vault: string }),
];

function tool(name, description, properties, required = [], readOnlyHint = true, destructiveHint = false) {
  return {
    name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, destructiveHint, idempotentHint: readOnlyHint, openWorldHint: false },
  };
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validValue(value, spec) {
  if (spec.enum && !spec.enum.includes(value)) return false;
  if (spec.type === 'integer') return Number.isSafeInteger(value) && value >= spec.minimum;
  if (spec.type === 'array') return Array.isArray(value) && value.every((item) => typeof item === spec.items.type);
  return typeof value === spec.type;
}

function validatedArguments(method, raw) {
  const args = raw ?? {};
  const { required, properties } = method.inputSchema;
  if (!object(args) || required.some((key) => !Object.hasOwn(args, key)) ||
      Object.entries(args).some(([key, value]) => !Object.hasOwn(properties, key) || !validValue(value, properties[key]))) {
    throw new SlipdexError('INVALID_TOOL_ARGUMENTS', 'Invalid arguments for this tool.', { status: 422 });
  }
  const vault = args.vault === undefined ? undefined : normalizeVaultName(args.vault);
  if (privateVaults.has(vault)) throw new SlipdexError('VAULT_UNAVAILABLE', 'The requested vault is unavailable.', { status: 403 });
  return { ...args, vault };
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function serializeRedacted(value) {
  return JSON.stringify(redactValueDeep(value ?? null));
}

async function forkCapsule(store, { sessionRef, upToTurn, branchGoal, vault = 'engineering', budget = 1000 }, customDirs, ctx) {
  const trimmed = String(sessionRef ?? '').trim();
  if (!trimmed || /^[\\/]{2}/.test(trimmed)) {
    throw new SlipdexError('SESSION_NOT_FOUND', 'The requested session was not found.', { status: 404 });
  }
  return compileForkCapsule({
    store, sessionRef: trimmed, upToTurn, branchGoal, vault, budget, customDirs, spawnAntigravity: false, ctx,
  });
}

function status(store, leaseManager, vault, ctx) {
  const stats = store.getStats({ vault, ctx });
  const vaults = stats.vaults.filter((entry) => !privateVaults.has(entry.name) && entry.mode !== 'write-only');
  const totals = vaults.reduce((acc, entry) => ({
    active: acc.active + (entry.activeCount ?? 0),
    superseded: acc.superseded + (entry.supersededCount ?? 0),
    archived: acc.archived + (entry.archivedCount ?? 0),
  }), { active: 0, superseded: 0, archived: 0 });
  const activeLeases = (leaseManager?.listActiveLeases?.() ?? [])
    .filter((lease) => !privateVaults.has(lease.vault) && (lease.sessionId === '*' || lease.sessionId === ctx.sessionId))
    .map(({ leaseId, vault: v, scope, expiresAt }) => ({ leaseId, vault: v, scope, expiresAt }));
  return { vaults, totals, activeLeases, offTheRecord: Boolean(ctx.offTheRecord) };
}

function recall(store, query, options) {
  const result = store.recallSlips(query, options);
  return {
    ...result,
    vaultsQueried: result.vaultsQueried?.filter((vault) => !privateVaults.has(vault)) ?? [],
    hits: result.hits?.filter((hit) => !privateVaults.has(hit.vault ?? hit.vaultName ?? hit.slip?.vault)) ?? [],
  };
}

async function callTool(name, raw, { store, profileStore, leaseManager, customSessionDirs, provenance, forcedOffTheRecord }) {
  const method = tools.find((entry) => entry.name === name);
  if (!method) return { content: [{ type: 'text', text: 'Unknown tool.' }], isError: true };
  try {
    const args = validatedArguments(method, raw);
    const isOtr =
      Boolean(forcedOffTheRecord) ||
      Boolean(leaseManager?.isOffTheRecord?.(undefined, { sessionId: provenance.sessionId }));
    const ctx = { ...provenance, offTheRecord: isOtr };
    const { vault, query, id, includeSharedProfile, ...rest } = args;
    let value;
    switch (name) {
      case 'slipdex_recall':
        value = recall(store, query, { ...rest, vault, ctx, noTouch: true });
        break;
      case 'slipdex_context_pack': {
        const sharedProfile = includeSharedProfile === true
          ? profileStore?.getAgentProjection?.({ offTheRecord: ctx.offTheRecord, sessionId: ctx.sessionId }) ?? null
          : null;
        const pack = store.buildContextPack(query, { ...rest, vault, sharedProfile, ctx });
        value = { ...pack, sharedProfile, vaultsQueried: pack.vaultsQueried?.filter((entry) => !privateVaults.has(entry)) ?? [] };
        break;
      }
      case 'slipdex_remember':
      case 'slipdex_propose_edit': {
        if ([rest.title, rest.text, rest.fix, rest.rationale].some((entry) => findSecretFingerprints(entry).length)) {
          throw new SlipdexError('BRAIN_001_SECRET_BLOCKED', 'A secret was detected.', { status: 422 });
        }
        if (name === 'slipdex_remember') {
          const result = store.rememberSlip({ ...rest, vault }, ctx);
          value = result.action === 'profile-candidate' ? { action: result.action } : result;
        } else value = store.editSlip(vault ?? 'engineering', id, rest, ctx);
        break;
      }
      case 'slipdex_session_fork':
        value = await forkCapsule(store, args, customSessionDirs, ctx);
        break;
      case 'slipdex_vault_status':
        value = status(store, leaseManager, vault, ctx);
        break;
    }
    return { content: [{ type: 'text', text: serializeRedacted(value ?? null) }] };
  } catch (error) {
    if (error instanceof SlipdexError) {
      return { content: [{ type: 'text', text: serializeRedacted(error.toProblemDetails(`/mcp/${name}`)) }], isError: true };
    }
    return { content: [{ type: 'text', text: JSON.stringify({ code: 'TOOL_FAILED', message: 'The tool could not complete the request.' }) }], isError: true };
  }
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

async function handleRequest(message, runtime) {
  const validId = (id) => id === null || typeof id === 'string' || typeof id === 'number';
  if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (Object.hasOwn(message, 'id') && !validId(message.id))) {
    return rpcError(validId(message?.id) ? message.id : null, -32600, 'Invalid Request');
  }
  const { id, method, params } = message;
  if (!Object.hasOwn(message, 'id')) return null;
  if (params != null && !object(params)) return rpcError(id, -32602, 'Invalid params');
  let result;
  switch (method) {
    case 'initialize':
      result = {
        protocolVersion: protocols.has(params?.protocolVersion) ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} }, serverInfo: { name: 'slipdex', version: VERSION },
      };
      break;
    case 'notifications/initialized':
    case 'ping':
      result = {};
      break;
    case 'tools/list':
      result = { tools };
      break;
    case 'tools/call':
      if (typeof params?.name !== 'string') return rpcError(id, -32602, 'Invalid params');
      result = await callTool(params.name, params.arguments, runtime);
      break;
    default:
      return rpcError(id, -32601, 'Method not found');
  }
  return { jsonrpc: '2.0', id, result };
}

function frameFrom(buffer, eof) {
  const prefix = buffer.subarray(0, 15).toString('ascii').toLowerCase();
  const framed = prefix.startsWith('content-length:') || prefix.startsWith('content-type:');
  if (framed) {
    let divider = buffer.indexOf('\r\n\r\n');
    let size = 4;
    if (divider === -1) {
      divider = buffer.indexOf('\n\n');
      size = 2;
    }
    if (divider < 0) return eof || buffer.length > 8192 ? { framed, consumed: buffer.length } : null;
    const lengths = [...buffer.subarray(0, divider).toString('ascii').matchAll(/^content-length:[ \t]*(\d+)[ \t]*\r?$/gim)];
    const length = Number(lengths[0]?.[1]);
    const start = divider + size;
    if (divider > 8192 || lengths.length !== 1 || !Number.isSafeInteger(length) || length > maxMessageBytes) {
      return { framed, consumed: buffer.length };
    }
    if (buffer.length < start + length) return eof ? { framed, consumed: buffer.length } : null;
    return { framed, consumed: start + length, json: buffer.subarray(start, start + length).toString('utf8') };
  }
  const end = buffer.indexOf('\n');
  if (end === -1 && !eof && buffer.length <= maxMessageBytes) return null;
  const consumed = end === -1 ? buffer.length : end + 1;
  return { framed, consumed, json: consumed <= maxMessageBytes ? buffer.subarray(0, consumed).toString('utf8').trim() : undefined };
}

export async function runMcpStdioServer({
  store, profileStore, leaseManager, customSessionDirs = [], offTheRecord = false, input = process.stdin, output = process.stdout,
}) {
  const source = detectProvenance({ actor: 'agent' });
  const runtime = {
    store, profileStore, leaseManager, customSessionDirs,
    forcedOffTheRecord: Boolean(offTheRecord),
    provenance: { actor: 'agent', sessionId: source.sourceSessionId, harness: source.sourceHarness },
  };
  let pending = Buffer.alloc(0);
  async function drain(eof) {
    while (pending.length) {
      const frame = frameFrom(pending, eof);
      if (!frame) return;
      pending = pending.subarray(frame.consumed);
      if (frame.json === '') continue;
      const message = frame.json === undefined ? undefined : parse(frame.json);
      const reply = message === undefined ? rpcError(null, -32700, 'Parse error') : await handleRequest(message, runtime);
      if (reply === null) continue;
      const json = JSON.stringify(reply);
      const data = frame.framed ? `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}` : json + '\n';
      if (output.write(data) === false) await once(output, 'drain');
    }
  }
  for await (const chunk of input) {
    pending = Buffer.concat([pending, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    await drain(false);
  }
  await drain(true);
}

function clientConfig(client) {
  const home = os.homedir();
  const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  switch (client) {
    case 'opencode': {
      const dir = path.join(configHome, 'opencode');
      const json = path.join(dir, 'opencode.json');
      const jsonc = path.join(dir, 'opencode.jsonc');
      return fs.existsSync(jsonc) ? jsonc : json;
    }
    case 'claude':
      return path.join(home, '.claude.json');
    case 'cursor':
      return path.join(home, '.cursor', 'mcp.json');
    case 'windsurf':
      return path.join(home, '.codeium', 'windsurf', 'mcp_config.json');
    case 'codex':
      return path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
    default:
      throw new SlipdexError('INVALID_MCP_CLIENT', 'Unsupported MCP client.', { status: 422, exitCode: 2 });
  }
}

function parseConfig(text, comments) {
  const source = text.replace(/^\uFEFF/, '');
  const stripped = comments
    ? source.replace(/"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (token) => token.startsWith('/') ? ' ' : token)
      .replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, (token) => token === ',' ? '' : token)
    : source;
  const config = parse(stripped);
  if (!object(config)) throw new SlipdexError('INVALID_MCP_CONFIG', 'The MCP config must be a JSON object.', { status: 422, exitCode: 2 });
  return config;
}

function updateToml(text, server) {
  const lines = text.split(/\r?\n/);
  const section = '[mcp_servers.slipdex]';
  const header = /^\s*\[{1,2}\s*([^\]]+)\s*\]{1,2}\s*(?:#.*)?$/;
  const name = /^\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:slipdex|"slipdex"|'slipdex')\s*(?:\.|$)/;
  const kept = [];
  let remove = false;
  let multiline = null;
  for (const line of lines) {
    if (!multiline) {
      const match = header.exec(line);
      if (match) remove = name.test(match[1].trim());
      if (!remove && /^\s*(?:mcp_servers\s*=\s*\{|mcp_servers\s*\.\s*slipdex\s*=)/.test(line)) {
        throw new SlipdexError('INVALID_MCP_CONFIG', 'The Codex MCP config uses an incompatible inline server definition.', { status: 422, exitCode: 2 });
      }
    }
    const quoted = /^\s*[^#=]+\s*=\s*("""|''')/.exec(line)?.[1];
    if (multiline && line.includes(multiline)) multiline = null;
    else if (!multiline && quoted && line.split(quoted).length === 2) multiline = quoted;
    if (!remove) kept.push(line);
  }
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const previous = kept.join(nl).trimEnd();
  return [
    ...(previous ? [previous, ''] : []), section,
    `command = ${JSON.stringify(server.command)}`, `args = ${JSON.stringify(server.args)}`, '',
  ].join(nl);
}

function safeConfigPath(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /^[\\/]{2}/.test(raw.trim())) {
    throw new SlipdexError('INVALID_MCP_CONFIG_PATH', 'A local MCP config path is required.', { status: 422, exitCode: 2 });
  }
  const target = path.resolve(raw);
  let root = path.dirname(target);
  while (!fs.existsSync(root)) {
    const parent = path.dirname(root);
    if (parent === root) throw new SlipdexError('INVALID_MCP_CONFIG_PATH', 'The MCP config parent is unavailable.', { status: 422, exitCode: 2 });
    root = parent;
  }
  const realRoot = fs.realpathSync(root);
  const location = path.resolve(realRoot, path.relative(root, target));
  if (/^[\\/]{2}/.test(realRoot) || !location.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep)) {
    throw new SlipdexError('INVALID_MCP_CONFIG_PATH', 'The MCP config path must stay inside its local parent.', { status: 422, exitCode: 2 });
  }
  return location;
}

function configStat(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || fs.realpathSync(file) !== file) {
    throw new SlipdexError('INVALID_MCP_CONFIG_PATH', 'The MCP config and backup must be regular files.', { status: 422, exitCode: 2 });
  }
  return stat;
}

function atomicWrite(file, content, mode = 0o600) {
  const temporary = path.join(path.dirname(file), `.slipdex-${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx', mode);
  try {
    try {
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function setupMcpClient({ client, dryRun = false, configPathOverride } = {}) {
  const configPath = safeConfigPath(configPathOverride ?? clientConfig(client));
  if (!['opencode', 'claude', 'cursor', 'windsurf', 'codex'].includes(client)) clientConfig(client);
  const server = { command: 'slipdex', args: ['mcp', 'serve'] };
  const key = client === 'opencode' ? 'mcp' : client === 'codex' ? 'mcp_servers' : 'mcpServers';
  const entry = client === 'opencode' ? { type: 'local', command: [server.command, ...server.args], enabled: true } : server;
  const snippet = { [key]: { slipdex: entry } };
  const report = { client, configPath, backupPath: null, dryRun, snippet };
  if (dryRun === true) return report;
  const existing = configStat(configPath);
  const original = existing ? fs.readFileSync(configPath) : null;
  let updated;
  if (client === 'codex') {
    updated = updateToml(original?.toString('utf8') ?? '', server);
  } else {
    const config = original ? parseConfig(original.toString('utf8'), client === 'opencode') : {};
    if (config[key] !== undefined && !object(config[key])) {
      throw new SlipdexError('INVALID_MCP_CONFIG', 'The MCP server configuration must be an object.', { status: 422, exitCode: 2 });
    }
    updated = JSON.stringify({ ...config, [key]: { ...config[key], slipdex: entry } }, null, 2) + '\n';
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  if (original) {
    report.backupPath = configPath + '.bak';
    configStat(report.backupPath);
    atomicWrite(report.backupPath, original);
  }
  atomicWrite(configPath, updated, existing?.mode);
  return report;
}
