import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { DEFAULT_UI_PORT, SlipdexError, resolveDataPaths } from './contracts.mjs';
import { tryReuseStudioSingleton } from './server.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '..');
const DEFAULT_ASSETS_DIR = path.join(REPO_ROOT, 'assets');
const DEFAULT_BIN_PATH = path.join(REPO_ROOT, 'bin', 'slipdex.mjs');

const SUPPORTED_PLATFORMS = new Set(['win32', 'linux', 'darwin']);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : (c >>> 1) >>> 0;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuf) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function encodeRgbaToPng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 1; // PNG Sub filter for compact gradients and solid runs
    const srcStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? rgba[srcStart + x - 4] : 0;
      raw[rowStart + 1 + x] = (rgba[srcStart + x] - left) & 0xff;
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function smoothStep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - halfW + radius;
  const qy = Math.abs(py - cy) - halfH + radius;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - radius;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function blendOver(dst, idx, sr, sg, sb, sa) {
  const alpha = clamp01(sa);
  if (alpha <= 0) return;
  const da = dst[idx + 3] / 255;
  const outA = alpha + da * (1 - alpha);
  if (outA <= 0) return;
  const inv = 1 - alpha;
  dst[idx] = Math.round((sr * alpha + dst[idx] * da * inv) / outA);
  dst[idx + 1] = Math.round((sg * alpha + dst[idx + 1] * da * inv) / outA);
  dst[idx + 2] = Math.round((sb * alpha + dst[idx + 2] * da * inv) / outA);
  dst[idx + 3] = Math.round(outA * 255);
}

/**
 * Render the crisp vector Slipdex emblem (`icon.svg`):
 * Dark obsidian rounded squircle `#111318`, warm amber/brass index slip cards `#E5A93C`,
 * and glowing constellation nodes with hairline lineage links.
 * @returns {string}
 */
export function renderIconSvg() {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">',
    '  <defs>',
    '    <linearGradient id="bg-obsidian" x1="64" y1="32" x2="448" y2="480" gradientUnits="userSpaceOnUse">',
    '      <stop offset="0%" stop-color="#171A22"/>',
    '      <stop offset="55%" stop-color="#111318"/>',
    '      <stop offset="100%" stop-color="#0B0D11"/>',
    '    </linearGradient>',
    '    <linearGradient id="slip-brass" x1="152" y1="96" x2="404" y2="352" gradientUnits="userSpaceOnUse">',
    '      <stop offset="0%" stop-color="#F3BE56"/>',
    '      <stop offset="50%" stop-color="#E5A93C"/>',
    '      <stop offset="100%" stop-color="#BA7E1E"/>',
    '    </linearGradient>',
    '    <radialGradient id="amber-glow" cx="276" cy="244" r="196" gradientUnits="userSpaceOnUse">',
    '      <stop offset="0%" stop-color="#E5A93C" stop-opacity="0.24"/>',
    '      <stop offset="100%" stop-color="#E5A93C" stop-opacity="0"/>',
    '    </radialGradient>',
    '  </defs>',
    '  <rect x="20" y="20" width="472" height="472" rx="108" fill="url(#bg-obsidian)" stroke="#292F3D" stroke-width="6"/>',
    '  <circle cx="276" cy="244" r="196" fill="url(#amber-glow)"/>',
    '  <rect x="164" y="96" width="248" height="252" rx="30" fill="url(#slip-brass)" stroke="#FFD98E" stroke-opacity="0.45" stroke-width="3"/>',
    '  <line x1="202" y1="142" x2="338" y2="142" stroke="#111318" stroke-opacity="0.42" stroke-width="10" stroke-linecap="round"/>',
    '  <rect x="100" y="156" width="268" height="260" rx="32" fill="#161A23" stroke="#E5A93C" stroke-width="12"/>',
    '  <line x1="142" y1="206" x2="274" y2="206" stroke="#E5A93C" stroke-width="12" stroke-linecap="round"/>',
    '  <line x1="142" y1="238" x2="226" y2="238" stroke="#E5A93C" stroke-opacity="0.52" stroke-width="8" stroke-linecap="round"/>',
    '  <g stroke-linecap="round">',
    '    <line x1="160" y1="348" x2="248" y2="288" stroke="#E5A93C" stroke-opacity="0.88" stroke-width="4.5"/>',
    '    <line x1="248" y1="288" x2="316" y2="356" stroke="#45C496" stroke-opacity="0.88" stroke-width="4.5"/>',
    '    <line x1="160" y1="348" x2="316" y2="356" stroke="#E5A93C" stroke-opacity="0.42" stroke-width="3"/>',
    '    <line x1="248" y1="288" x2="354" y2="176" stroke="#FFD685" stroke-opacity="0.92" stroke-width="4.5"/>',
    '  </g>',
    '  <circle cx="160" cy="348" r="24" fill="#E5A93C" fill-opacity="0.24"/>',
    '  <circle cx="160" cy="348" r="13" fill="#E5A93C" stroke="#FFF2CC" stroke-width="3"/>',
    '  <circle cx="248" cy="288" r="28" fill="#E5A93C" fill-opacity="0.28"/>',
    '  <circle cx="248" cy="288" r="15" fill="#FFD479" stroke="#111318" stroke-width="3"/>',
    '  <circle cx="316" cy="356" r="22" fill="#45C496" fill-opacity="0.25"/>',
    '  <circle cx="316" cy="356" r="12" fill="#45C496" stroke="#D2FFF0" stroke-width="3"/>',
    '  <circle cx="354" cy="176" r="22" fill="#111318" fill-opacity="0.32"/>',
    '  <circle cx="354" cy="176" r="13" fill="#111318" stroke="#FFF2CC" stroke-width="4"/>',
    '</svg>',
    '',
  ].join('\n');
}

/**
 * Render an anti-aliased SDF raster PNG of the Slipdex emblem at any square pixel resolution.
 * @param {number} [size=512]
 * @returns {Buffer}
 */
export function renderIconPng(size = 512) {
  const dim = Math.max(16, Math.min(1024, Math.trunc(Number(size) || 512)));
  const rgba = Buffer.alloc(dim * dim * 4, 0);
  const scale = 512 / dim;
  const aa = Math.max(0.85, 0.72 * scale);

  const links = [
    [160, 348, 248, 288, 229, 169, 60, 0.9, Math.max(2.6, 2.25 * Math.sqrt(scale))],
    [248, 288, 316, 356, 69, 196, 150, 0.9, Math.max(2.6, 2.25 * Math.sqrt(scale))],
    [160, 348, 316, 356, 229, 169, 60, 0.42, Math.max(1.8, 1.5 * Math.sqrt(scale))],
    [248, 288, 354, 176, 255, 214, 133, 0.94, Math.max(2.6, 2.25 * Math.sqrt(scale))],
  ];

  const nodes = [
    { x: 160, y: 348, glowR: 26, r: 13.5, fr: 229, fg: 169, fb: 60, rr: 255, rg: 242, rb: 204 },
    { x: 248, y: 288, glowR: 30, r: 15.5, fr: 255, fg: 212, fb: 121, rr: 17, rg: 19, rb: 24 },
    { x: 316, y: 356, glowR: 24, r: 12.5, fr: 69, fg: 196, fb: 150, rr: 210, rg: 255, rb: 240 },
    { x: 354, y: 176, glowR: 22, r: 13.0, fr: 17, fg: 19, fb: 24, rr: 255, rg: 242, rb: 204 },
  ];

  const frontStrokeHalf = Math.max(6.0, 5.2 * Math.cbrt(scale));

  for (let py = 0; py < dim; py += 1) {
    const y = (py + 0.5) * scale;
    for (let px = 0; px < dim; px += 1) {
      const x = (px + 0.5) * scale;
      const idx = (py * dim + px) * 4;

      // 1. Rounded obsidian squircle (#111318 midtone)
      const dBg = sdRoundedBox(x, y, 256, 256, 236, 236, 108);
      const covBg = clamp01(0.5 - dBg / aa);
      if (covBg <= 0) continue;

      const gradT = clamp01(((x - 40) + (y - 40)) / 860);
      let bgR = 23 + (11 - 23) * gradT;
      let bgG = 26 + (13 - 26) * gradT;
      let bgB = 34 + (17 - 34) * gradT;

      const glowDist = Math.hypot(x - 276, y - 244);
      if (glowDist < 205) {
        const gFactor = (1 - glowDist / 205) ** 2 * 0.22;
        bgR += (229 - bgR) * gFactor;
        bgG += (169 - bgG) * gFactor;
        bgB += (60 - bgB) * gFactor;
      }

      blendOver(rgba, idx, bgR, bgG, bgB, covBg);

      // Squircle rim (#292F3D)
      const rimDist = Math.abs(dBg + 3.0);
      if (rimDist < 3.0 + aa) {
        const covRim = clamp01(0.5 - (rimDist - 2.6) / aa) * covBg;
        blendOver(rgba, idx, 41, 47, 61, covRim * 0.9);
      }

      // 2. Back warm amber/brass slip card (#E5A93C)
      const dBack = sdRoundedBox(x, y, 288, 222, 124, 126, 30);
      if (dBack < aa) {
        const covBack = clamp01(0.5 - dBack / aa) * covBg;
        const bt = clamp01(((x - 164) + (y - 96)) / 500);
        const br = 243 + (186 - 243) * bt;
        const bg = 190 + (126 - 190) * bt;
        const bb = 86 + (30 - 86) * bt;
        blendOver(rgba, idx, br, bg, bb, covBack);

        // Ruled header line on back brass card
        const dBackLine = sdSegment(x, y, 202, 142, 338, 142) - 5.0;
        if (dBackLine < aa) {
          blendOver(rgba, idx, 17, 19, 24, clamp01(0.5 - dBackLine / aa) * 0.42 * covBack);
        }
      }

      // 3. Front obsidian slip card (#161A23) framed in warm brass (#E5A93C)
      const dFront = sdRoundedBox(x, y, 234, 286, 134, 130, 32);
      if (dFront < frontStrokeHalf + aa) {
        if (dFront < aa) {
          const covFront = clamp01(0.5 - dFront / aa) * covBg;
          blendOver(rgba, idx, 22, 26, 35, covFront);

          // Ruled index bars on front card
          const dRule1 = sdSegment(x, y, 142, 206, 274, 206) - 6.0;
          if (dRule1 < aa) {
            blendOver(rgba, idx, 229, 169, 60, clamp01(0.5 - dRule1 / aa) * covFront);
          }
          const dRule2 = sdSegment(x, y, 142, 238, 226, 238) - 4.0;
          if (dRule2 < aa) {
            blendOver(rgba, idx, 229, 169, 60, clamp01(0.5 - dRule2 / aa) * 0.55 * covFront);
          }
        }
        const strokeDist = Math.abs(dFront) - frontStrokeHalf;
        if (strokeDist < aa) {
          const covStroke = clamp01(0.5 - strokeDist / aa) * covBg;
          blendOver(rgba, idx, 229, 169, 60, covStroke);
        }
      }

      // 4. Hairline constellation links
      for (let i = 0; i < links.length; i += 1) {
        const [ax, ay, bx, by, lr, lg, lb, la, halfThick] = links[i];
        const dSeg = sdSegment(x, y, ax, ay, bx, by) - halfThick;
        if (dSeg < aa) {
          blendOver(rgba, idx, lr, lg, lb, clamp01(0.5 - dSeg / aa) * la * covBg);
        }
      }

      // 5. Glowing constellation nodes
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const dist = Math.hypot(x - n.x, y - n.y);
        if (dist < n.glowR) {
          const glow = (1 - smoothStep(n.r * 0.7, n.glowR, dist)) * 0.28 * covBg;
          blendOver(rgba, idx, n.fr, n.fg, n.fb, glow);
        }
        const dCore = dist - n.r;
        if (dCore < aa) {
          blendOver(rgba, idx, n.fr, n.fg, n.fb, clamp01(0.5 - dCore / aa) * covBg);
        }
        const ringHalf = Math.max(1.6, 1.5 * Math.cbrt(scale));
        const dRing = Math.abs(dist - n.r) - ringHalf;
        if (dRing < aa) {
          blendOver(rgba, idx, n.rr, n.rg, n.rb, clamp01(0.5 - dRing / aa) * covBg);
        }
      }
    }
  }

  return encodeRgbaToPng(dim, dim, rgba);
}

/**
 * Build a multi-resolution Windows `.ico` container (`ICONDIR` + `ICONDIRENTRY` + embedded PNG frames).
 * @param {number[]} [sizes=[16, 32, 48, 256]]
 * @returns {Buffer}
 */
export function renderIconIco(sizes = [16, 32, 48, 256]) {
  const validSizes = sizes.map((s) => Math.max(16, Math.min(256, Math.trunc(Number(s) || 32))));
  const frames = validSizes.map((dim) => ({
    size: dim,
    png: renderIconPng(dim),
  }));

  const headerSize = 6;
  const dirSize = 16 * frames.length;
  const header = Buffer.alloc(headerSize + dirSize);

  header.writeUInt16LE(0, 0); // Reserved = 0
  header.writeUInt16LE(1, 2); // Type = 1 (Icon -> magic 00 00 01 00)
  header.writeUInt16LE(frames.length, 4);

  let offset = headerSize + dirSize;
  frames.forEach((frame, idx) => {
    const entryOffset = headerSize + idx * 16;
    header[entryOffset] = frame.size >= 256 ? 0 : frame.size;
    header[entryOffset + 1] = frame.size >= 256 ? 0 : frame.size;
    header[entryOffset + 2] = 0; // Palette count
    header[entryOffset + 3] = 0; // Reserved
    header.writeUInt16LE(1, entryOffset + 4); // Color planes
    header.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    header.writeUInt32LE(frame.png.length, entryOffset + 8);
    header.writeUInt32LE(offset, entryOffset + 12);
    offset += frame.png.length;
  });

  return Buffer.concat([header, ...frames.map((f) => f.png)]);
}

function atomicWriteBuffer(filePath, contentBuf, mode = 0o600) {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const realDir = fs.realpathSync(dir);
  const safeTarget = path.resolve(realDir, path.basename(resolved));
  const tmpPath = path.resolve(realDir, `.slipdex-asset-${crypto.randomUUID()}.tmp`);
  if (!safeTarget.startsWith(realDir + path.sep) || !tmpPath.startsWith(realDir + path.sep)) {
    throw new SlipdexError('INVALID_PATH', 'Target path escaped directory confinement.', { status: 422, exitCode: 2 });
  }
  const fd = fs.openSync(tmpPath, 'wx', mode);
  try {
    try {
      fs.writeFileSync(fd, contentBuf);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, safeTarget);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

/**
 * Generate or refresh `icon.svg`, `icon-512.png`, and `icon.ico` inside `assetsDir`.
 * @param {string} [assetsDir]
 * @returns {{ assetsDir: string, svgPath: string, pngPath: string, icoPath: string }}
 */
export function writeBrandAssets(assetsDir = DEFAULT_ASSETS_DIR) {
  const resolvedDir = path.resolve(assetsDir);
  if (/^[\\/]{2}/.test(resolvedDir)) {
    throw new SlipdexError('INVALID_ASSET_DIR', 'Asset directory must be a local path.', { status: 422, exitCode: 2 });
  }
  fs.mkdirSync(resolvedDir, { recursive: true });
  const svgPath = path.join(resolvedDir, 'icon.svg');
  const pngPath = path.join(resolvedDir, 'icon-512.png');
  const icoPath = path.join(resolvedDir, 'icon.ico');

  atomicWriteBuffer(svgPath, Buffer.from(renderIconSvg(), 'utf8'), 0o644);
  atomicWriteBuffer(pngPath, renderIconPng(512), 0o644);
  atomicWriteBuffer(icoPath, renderIconIco([16, 32, 48, 256]), 0o644);

  return { assetsDir: resolvedDir, svgPath, pngPath, icoPath };
}

function getBrandAssetBuffer(kind) {
  const fileMap = {
    svg: path.join(DEFAULT_ASSETS_DIR, 'icon.svg'),
    png: path.join(DEFAULT_ASSETS_DIR, 'icon-512.png'),
    ico: path.join(DEFAULT_ASSETS_DIR, 'icon.ico'),
  };
  const candidate = fileMap[kind];
  if (candidate && fs.existsSync(candidate)) {
    return fs.readFileSync(candidate);
  }
  if (kind === 'svg') return Buffer.from(renderIconSvg(), 'utf8');
  if (kind === 'png') return renderIconPng(512);
  return renderIconIco([16, 32, 48, 256]);
}

/**
 * Parse idle timeout string (`0`, `250ms`, `30m`, `1h`) into integer milliseconds.
 * @param {string | number | undefined | null} raw
 * @param {number} [defaultMs=1800000]
 * @returns {number}
 */
export function parseIdleTimeoutMs(raw, defaultMs = 1_800_000) {
  if (raw === undefined || raw === null || raw === '') return defaultMs;
  const s = String(raw).trim().toLowerCase();
  if (s === '0' || s === 'off' || s === 'false' || s === 'none') return 0;
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|min|h|hr|d)$/);
  if (!m) {
    throw new SlipdexError(
      'INVALID_IDLE_TIMEOUT',
      `Invalid --idle-timeout "${raw}" (expected 0, 250ms, 30s, 30m, 1h)`,
      { status: 422, exitCode: 2 }
    );
  }
  const n = Number(m[1]);
  const unit = m[2];
  if (unit === 'ms') return Math.max(1, Math.round(n));
  if (unit === 's') return Math.max(1, Math.round(n * 1000));
  if (unit === 'm' || unit === 'min') return Math.max(1, Math.round(n * 60_000));
  if (unit === 'h' || unit === 'hr') return Math.max(1, Math.round(n * 3_600_000));
  return Math.max(1, Math.round(n * 86_400_000));
}

export function formatIdleTimeoutArg(ms) {
  if (!ms || ms <= 0) return '0';
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

function resolvePlatform(platformOverride) {
  const plat = String(platformOverride || process.platform).trim().toLowerCase();
  if (!SUPPORTED_PLATFORMS.has(plat)) {
    throw new SlipdexError(
      'INVALID_PLATFORM',
      `Unsupported platform "${platformOverride}" (expected win32, linux, or darwin)`,
      { status: 422, exitCode: 2 }
    );
  }
  return plat;
}

function ensureSafeLocalDir(rawDir, label) {
  if (typeof rawDir !== 'string' || !rawDir.trim() || /^[\\/]{2}/.test(rawDir.trim())) {
    throw new SlipdexError('INVALID_SHORTCUT_DIR', `Invalid ${label}: must be a local filesystem directory.`, {
      status: 422,
      exitCode: 2,
    });
  }
  if (/[\0\r\n]/.test(rawDir)) {
    throw new SlipdexError('INVALID_SHORTCUT_DIR', `Control characters are forbidden in ${label}.`, {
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
    throw new SlipdexError('INVALID_SHORTCUT_DIR', `UNC network paths are forbidden for ${label}.`, {
      status: 422,
      exitCode: 2,
    });
  }
  fs.mkdirSync(resolved, { recursive: true });
  const realDir = fs.realpathSync(resolved);
  if (!realDir.startsWith(realAncestor.endsWith(path.sep) ? realAncestor : realAncestor + path.sep) && realDir !== realAncestor) {
    throw new SlipdexError('INVALID_SHORTCUT_DIR', `${label} escaped its parent directory.`, {
      status: 422,
      exitCode: 2,
    });
  }
  return realDir;
}

function queryWindowsKnownFolder(folderName) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetFolderPath($env:SLIPDEX_KNOWN_FOLDER)'],
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 4000,
        env: { ...process.env, SLIPDEX_KNOWN_FOLDER: folderName },
      }
    ).trim();
    return out && !/^[\\/]{2}/.test(out) ? out : null;
  } catch {
    return null;
  }
}

function resolveDefaultShortcutDirs({ platform, shortcutDir, homeOverride, env = process.env }) {
  if (shortcutDir) {
    return [ensureSafeLocalDir(shortcutDir, '--shortcut-dir')];
  }
  const home = homeOverride ? ensureSafeLocalDir(homeOverride, 'home directory') : os.homedir();

  if (platform === 'win32') {
    if (homeOverride) {
      const d = ensureSafeLocalDir(path.join(home, 'Desktop'), 'Desktop');
      const p = ensureSafeLocalDir(path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 'Start Menu');
      return [d, p];
    }
    const desktopRaw = queryWindowsKnownFolder('Desktop') || path.join(home, 'Desktop');
    const programsRaw = queryWindowsKnownFolder('Programs')
      || path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const dirs = [];
    if (fs.existsSync(desktopRaw)) dirs.push(ensureSafeLocalDir(desktopRaw, 'Desktop'));
    if (fs.existsSync(programsRaw)) dirs.push(ensureSafeLocalDir(programsRaw, 'Programs'));
    if (dirs.length === 0) dirs.push(ensureSafeLocalDir(desktopRaw, 'Desktop'));
    return [...new Set(dirs)];
  }

  if (platform === 'linux') {
    const xdgData = homeOverride
      ? path.join(home, '.local', 'share')
      : (env.XDG_DATA_HOME || path.join(home, '.local', 'share'));
    const appsDir = ensureSafeLocalDir(path.join(xdgData, 'applications'), 'applications');
    const dirs = [appsDir];
    const desktopCandidate = path.join(home, 'Desktop');
    if (fs.existsSync(desktopCandidate)) {
      dirs.push(ensureSafeLocalDir(desktopCandidate, 'Desktop'));
    }
    return [...new Set(dirs)];
  }

  // darwin
  const macApps = ensureSafeLocalDir(path.join(home, 'Applications'), 'Applications');
  return [macApps];
}

function validateBatchToken(val) {
  const s = String(val);
  if (/[%!"^&|<>\r\n\0]/.test(s)) {
    throw new SlipdexError('INVALID_LAUNCHER_ARG', 'Batch metacharacters are forbidden in launcher arguments.', {
      status: 422,
      exitCode: 2,
    });
  }
  return s;
}

function escapePosixSingleQuote(val) {
  const s = String(val);
  if (/\0/.test(s)) {
    throw new SlipdexError('INVALID_LAUNCHER_ARG', 'Null bytes are forbidden in launcher arguments.', {
      status: 422,
      exitCode: 2,
    });
  }
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function createMinimalShllinkStub(targetPath, iconPath) {
  // Minimal 76-byte MS-SHLLINK header (`4C 00 00 00` + CLSID `00021401-0000-0000-C000-000000000046`)
  // Used only when cross-testing `--platform win32` on non-Windows hosts without powershell.exe
  const header = Buffer.alloc(76, 0);
  header.writeUInt32LE(0x0000004c, 0);
  const clsid = Buffer.from('0114020000000000c000000000000046', 'hex');
  clsid.copy(header, 4);
  const meta = Buffer.from(`\nTarget=${targetPath}\nIcon=${iconPath}\n`, 'utf8');
  return Buffer.concat([header, meta]);
}

function writeWindowsShortcut({ lnkPath, cmdPath, icoPath, workingDir }) {
  if (process.platform === 'win32') {
    const psScript = [
      '$ws = New-Object -ComObject WScript.Shell',
      '$sc = $ws.CreateShortcut($env:SLIPDEX_LNK_PATH)',
      '$sc.TargetPath = $env:SLIPDEX_CMD_PATH',
      '$sc.Arguments = \'\'',
      '$sc.WorkingDirectory = $env:SLIPDEX_WORK_DIR',
      '$sc.IconLocation = ($env:SLIPDEX_ICO_PATH + \',0\')',
      '$sc.WindowStyle = 7',
      '$sc.Description = \'Slipdex Studio Local Memory Workbench\'',
      '$sc.Save()',
    ].join('; ');

    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      shell: false,
      windowsHide: true,
      timeout: 10_000,
      env: {
        ...process.env,
        SLIPDEX_LNK_PATH: lnkPath,
        SLIPDEX_CMD_PATH: cmdPath,
        SLIPDEX_WORK_DIR: workingDir,
        SLIPDEX_ICO_PATH: icoPath,
      },
    });
    return;
  }
  atomicWriteBuffer(lnkPath, createMinimalShllinkStub(cmdPath, icoPath), 0o644);
}

/**
 * Install the one-click Slipdex Studio desktop launcher for `win32`, `linux`, or `darwin`.
 * Agents continue reading/writing memories at `0 MB` idle RAM when Studio is closed;
 * clicking the launcher opens or reuses the singleton visual Studio immediately.
 */
export function installDesktopLauncher({
  dataDir,
  dbPath,
  shortcutDir,
  platform: platformOverride,
  idleTimeout = '30m',
  port,
  homeOverride,
  dryRun = false,
  nodeExecPath = process.execPath,
  slipdexBinPath = DEFAULT_BIN_PATH,
  env = process.env,
} = {}) {
  const platform = resolvePlatform(platformOverride);
  if (platform === 'win32') {
    for (const token of [nodeExecPath, slipdexBinPath, dataDir, dbPath, idleTimeout, port]) {
      if (token !== undefined) validateBatchToken(token);
    }
  }
  const idleTimeoutMs = parseIdleTimeoutMs(idleTimeout, 1_800_000);
  const idleArg = formatIdleTimeoutArg(idleTimeoutMs);
  const resolvedPort = port !== undefined ? Number(port) : undefined;
  if (resolvedPort !== undefined && (!Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535)) {
    throw new SlipdexError('INVALID_PORT', `Invalid --port "${port}" (expected 1..65535)`, { status: 422, exitCode: 2 });
  }

  const paths = resolveDataPaths({ dataDir, dbPath, env });
  const launcherDir = path.join(paths.dataRoot, 'launcher');
  const manifestPath = path.join(launcherDir, 'manifest.json');
  const targetDirs = dryRun && shortcutDir
    ? [path.resolve(shortcutDir)]
    : resolveDefaultShortcutDirs({ platform, shortcutDir, homeOverride, env });

  const cliArgs = ['ui', '--singleton', '--idle-timeout', idleArg];
  if (resolvedPort !== undefined) {
    cliArgs.push('--port', String(resolvedPort));
  }
  if (dataDir) {
    cliArgs.push('--data-dir', paths.dataRoot);
  } else if (dbPath) {
    cliArgs.push('--db', path.resolve(dbPath));
  }

  const shortcutPaths = [];
  const launcherFiles = [];

  if (platform === 'win32') {
    const icoPath = path.join(launcherDir, 'slipdex.ico');
    const cmdPath = path.join(launcherDir, 'slipdex-studio.cmd');
    const batchArgs = ['desktop', 'open', ...cliArgs.slice(2)];
    [nodeExecPath, slipdexBinPath, cmdPath, ...batchArgs].forEach(validateBatchToken);
    const commandParts = [`"${nodeExecPath}"`, `"${slipdexBinPath}"`, ...batchArgs.map((token, index) =>
      ['--data-dir', '--db'].includes(batchArgs[index - 1]) ? `"${token}"` : token)];
    launcherFiles.push(icoPath, cmdPath);
    for (const dir of targetDirs) {
      shortcutPaths.push(path.join(dir, 'Slipdex Studio.lnk'));
    }

    if (!dryRun) {
      fs.mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
      atomicWriteBuffer(icoPath, getBrandAssetBuffer('ico'), 0o600);

      const cmdContent = [
        '@echo off',
        'setlocal',
        commandParts.join(' '),
        'exit /b %ERRORLEVEL%',
        '',
      ].join('\r\n');
      atomicWriteBuffer(cmdPath, Buffer.from(cmdContent, 'utf8'), 0o600);

      for (const lnkPath of shortcutPaths) {
        writeWindowsShortcut({ lnkPath, cmdPath, icoPath, workingDir: launcherDir });
      }
      fs.rmSync(path.join(launcherDir, 'slipdex-studio.vbs'), { force: true });
    }
  } else if (platform === 'linux') {
    const pngPath = path.join(launcherDir, 'icon-512.png');
    const shPath = path.join(launcherDir, 'slipdex-studio.sh');
    launcherFiles.push(pngPath, shPath);
    for (const dir of targetDirs) {
      shortcutPaths.push(path.join(dir, 'slipdex-studio.desktop'));
    }

    if (!dryRun) {
      fs.mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
      atomicWriteBuffer(pngPath, getBrandAssetBuffer('png'), 0o644);
      const execLine = [nodeExecPath, slipdexBinPath, ...cliArgs].map(escapePosixSingleQuote).join(' ');
      const shContent = `#!/usr/bin/env sh\nexec ${execLine} >/dev/null 2>&1 &\n`;
      atomicWriteBuffer(shPath, Buffer.from(shContent, 'utf8'), 0o755);
      fs.chmodSync(shPath, 0o755);

      const desktopEntry = [
        '[Desktop Entry]',
        'Version=1.0',
        'Type=Application',
        'Name=Slipdex Studio',
        'Comment=Local multi-vault agent memory workbench',
        `Exec="${shPath.replace(/(["\\$`])/g, '\\$1')}"`,
        `Icon=${pngPath}`,
        'Terminal=false',
        'Categories=Development;Utility;',
        'StartupNotify=false',
        '',
      ].join('\n');

      for (const desktopPath of shortcutPaths) {
        atomicWriteBuffer(desktopPath, Buffer.from(desktopEntry, 'utf8'), 0o755);
        fs.chmodSync(desktopPath, 0o755);
      }
    }
  } else {
    // darwin `.app` bundle
    for (const dir of targetDirs) {
      const appDir = path.join(dir, 'Slipdex Studio.app');
      const contentsDir = path.join(appDir, 'Contents');
      const macOsDir = path.join(contentsDir, 'MacOS');
      const resourcesDir = path.join(contentsDir, 'Resources');
      const plistPath = path.join(contentsDir, 'Info.plist');
      const execPath = path.join(macOsDir, 'slipdex-studio');
      const iconPath = path.join(resourcesDir, 'icon-512.png');
      shortcutPaths.push(appDir);

      if (!dryRun) {
        fs.mkdirSync(macOsDir, { recursive: true });
        fs.mkdirSync(resourcesDir, { recursive: true });
        atomicWriteBuffer(iconPath, getBrandAssetBuffer('png'), 0o644);

        const execLine = [nodeExecPath, slipdexBinPath, ...cliArgs].map(escapePosixSingleQuote).join(' ');
        const macScript = `#!/bin/sh\nexec ${execLine} >/dev/null 2>&1 &\n`;
        atomicWriteBuffer(execPath, Buffer.from(macScript, 'utf8'), 0o755);
        fs.chmodSync(execPath, 0o755);

        const plist = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
          '<plist version="1.0">',
          '<dict>',
          '  <key>CFBundleName</key>',
          '  <string>Slipdex Studio</string>',
          '  <key>CFBundleDisplayName</key>',
          '  <string>Slipdex Studio</string>',
          '  <key>CFBundleIdentifier</key>',
          '  <string>local.slipdex.studio</string>',
          '  <key>CFBundleVersion</key>',
          '  <string>0.2.0</string>',
          '  <key>CFBundlePackageType</key>',
          '  <string>APPL</string>',
          '  <key>CFBundleExecutable</key>',
          '  <string>slipdex-studio</string>',
          '  <key>CFBundleIconFile</key>',
          '  <string>icon-512.png</string>',
          '  <key>LSUIElement</key>',
          '  <true/>',
          '</dict>',
          '</plist>',
          '',
        ].join('\n');
        atomicWriteBuffer(plistPath, Buffer.from(plist, 'utf8'), 0o644);
      }
    }
  }

  const manifest = {
    platform,
    installedAt: new Date().toISOString(),
    dataDir: paths.dataRoot,
    launcherDir,
    idleTimeoutMs,
    idleTimeoutArg: idleArg,
    port: resolvedPort ?? DEFAULT_UI_PORT,
    launcherFiles,
    shortcutPaths,
  };

  if (!dryRun) {
    fs.mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
    atomicWriteBuffer(manifestPath, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'), 0o600);
  }

  return {
    ok: true,
    dryRun: Boolean(dryRun),
    ...manifest,
  };
}

function readLauncherManifest(launcherDir) {
  const manifestPath = path.join(launcherDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

function readStudioRuntimeSync(dataRoot) {
  const runtimePath = path.join(dataRoot, 'studio-runtime.json');
  if (!fs.existsSync(runtimePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Number.isInteger(parsed.pid)) return null;
    try {
      process.kill(parsed.pid, 0);
      return {
        pid: parsed.pid,
        host: parsed.host || '127.0.0.1',
        port: parsed.port,
        startedAt: parsed.startedAt || null,
        idleTimeoutMs: parsed.idleTimeoutMs ?? 0,
      };
    } catch (err) {
      if (err && err.code === 'EPERM') {
        return {
          pid: parsed.pid,
          host: parsed.host || '127.0.0.1',
          port: parsed.port,
          startedAt: parsed.startedAt || null,
          idleTimeoutMs: parsed.idleTimeoutMs ?? 0,
        };
      }
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * Inspect desktop launcher installation and singleton Studio status.
 */
export function getDesktopStatus({
  dataDir,
  dbPath,
  shortcutDir,
  platform: platformOverride,
  homeOverride,
  env = process.env,
} = {}) {
  const platform = resolvePlatform(platformOverride);
  const paths = resolveDataPaths({ dataDir, dbPath, env });
  const launcherDir = path.join(paths.dataRoot, 'launcher');
  const manifest = readLauncherManifest(launcherDir);

  let expectedShortcuts = manifest?.shortcutPaths || [];
  if (shortcutDir) {
    const resolvedDir = path.resolve(shortcutDir);
    const name = platform === 'win32'
      ? 'Slipdex Studio.lnk'
      : platform === 'linux'
        ? 'slipdex-studio.desktop'
        : 'Slipdex Studio.app';
    expectedShortcuts = [path.join(resolvedDir, name)];
  } else if (expectedShortcuts.length === 0 && homeOverride) {
    const dirs = resolveDefaultShortcutDirs({ platform, homeOverride, env });
    const name = platform === 'win32'
      ? 'Slipdex Studio.lnk'
      : platform === 'linux'
        ? 'slipdex-studio.desktop'
        : 'Slipdex Studio.app';
    expectedShortcuts = dirs.map((d) => path.join(d, name));
  }

  const shortcuts = expectedShortcuts.map((p) => ({
    path: p,
    exists: fs.existsSync(p),
  }));
  const runtime = readStudioRuntimeSync(paths.dataRoot);

  return {
    installed: shortcuts.length > 0 && shortcuts.some((s) => s.exists),
    platform,
    dataDir: paths.dataRoot,
    launcherDir,
    idleTimeoutMs: manifest?.idleTimeoutMs ?? 1_800_000,
    shortcuts,
    studioRunning: Boolean(runtime),
    runtime,
  };
}

/**
 * Remove installed desktop shortcuts/bundles and `<dataDir>/launcher`.
 */
export function uninstallDesktopLauncher({
  dataDir,
  dbPath,
  shortcutDir,
  platform: platformOverride,
  homeOverride,
  env = process.env,
} = {}) {
  const platform = resolvePlatform(platformOverride);
  const paths = resolveDataPaths({ dataDir, dbPath, env });
  const launcherDir = path.join(paths.dataRoot, 'launcher');
  const manifest = readLauncherManifest(launcherDir);

  const candidates = new Set(manifest?.shortcutPaths || []);
  if (shortcutDir) {
    const resolvedDir = path.resolve(shortcutDir);
    const name = platform === 'win32'
      ? 'Slipdex Studio.lnk'
      : platform === 'linux'
        ? 'slipdex-studio.desktop'
        : 'Slipdex Studio.app';
    candidates.add(path.join(resolvedDir, name));
  }

  const removedPaths = [];
  for (const target of candidates) {
    if (target && !/^[\\/]{2}/.test(target) && fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removedPaths.push(target);
    }
  }

  if (fs.existsSync(launcherDir)) {
    fs.rmSync(launcherDir, { recursive: true, force: true });
    removedPaths.push(launcherDir);
  }

  return {
    ok: true,
    uninstalled: true,
    platform,
    removedPaths,
  };
}

/**
 * Open Slipdex Studio by reusing an active singleton (`<150ms`) or spawning a detached background singleton.
 */
export async function openDesktopStudio({
  dataDir,
  dbPath,
  port,
  idleTimeout = '30m',
  noOpen = false,
  nodeExecPath = process.execPath,
  slipdexBinPath = DEFAULT_BIN_PATH,
  env = process.env,
} = {}) {
  const reused = await tryReuseStudioSingleton({
    dataDir,
    dbPath,
    env,
    noOpen: Boolean(noOpen),
    requestedPort: port,
    timeoutMs: 800,
  });
  if (reused.reused) {
    return {
      ok: true,
      reusedSingleton: true,
      openedBrowser: Boolean(reused.openedBrowser),
      host: reused.host,
      port: reused.port,
      url: reused.url,
      launchUrl: reused.url,
      pid: reused.pid,
      rssBytes: reused.rssBytes,
    };
  }

  const idleTimeoutMs = parseIdleTimeoutMs(idleTimeout, 1_800_000);
  const idleArg = formatIdleTimeoutArg(idleTimeoutMs);
  const paths = resolveDataPaths({ dataDir, dbPath, env });
  const args = [slipdexBinPath, 'ui', '--singleton', '--no-open', '--idle-timeout', idleArg];
  if (port !== undefined) {
    args.push('--port', String(port));
  }
  if (dataDir) {
    args.push('--data-dir', paths.dataRoot);
  } else if (dbPath) {
    args.push('--db', path.resolve(dbPath));
  }

  const child = spawn(nodeExecPath, args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: true,
    env,
  });
  child.unref();

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 30));
    const check = await tryReuseStudioSingleton({
      dataDir,
      dbPath,
      env,
      noOpen: Boolean(noOpen),
      requestedPort: port,
      timeoutMs: 600,
    });
    if (check.reused) {
      return {
        ok: true,
        reusedSingleton: false,
        openedBrowser: Boolean(check.openedBrowser),
        host: check.host,
        port: check.port,
        url: check.url,
        launchUrl: check.url,
        pid: check.pid,
        rssBytes: check.rssBytes,
      };
    }
  }

  throw new SlipdexError('STUDIO_LAUNCH_TIMEOUT', 'Timed out waiting for background Slipdex Studio singleton to start.', {
    status: 504,
    exitCode: 1,
  });
}
