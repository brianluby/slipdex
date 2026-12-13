import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('release builder keeps local paths out of the binary and ships only archives', () => {
  const tauriDep = read('src-rust', 'src-tauri', 'Cargo.toml').split(/\r?\n/).find((line) => /^tauri\s*=/.test(line)) || '';
  assert.match(tauriDep, /"custom-protocol"/, 'Tauri must build in production mode so the config path is not embedded');
  const script = read('src-rust', 'build-windows.ps1');
  for (const [label, pattern] of [
    ['path remapping', /--remap-path-prefix=/],
    ['PDB path stripping', /\/PDBALTPATH:%_PDB%/],
    ['binary privacy scan', /Assert-BinaryPrivacy \$exePath \$needles/],
    ['archive privacy scan', /Assert-ArchivePrivacy \(Join-Path \$outFull \$asset\) \$needles/],
    ['clean tree before packaging', /status --porcelain --untracked-files=no/],
    ['tracked files only', /ls-files -z\)/],
  ]) {
    assert.match(script, pattern, `build-windows.ps1 lost its ${label} step`);
  }
  assert.doesNotMatch(script, /\$exeAsset|Copy-Item[^\n]*-windows-x64\.exe/i, 'Slipdex.exe must ship only inside the portable ZIP');
});

test('desktop shell version matches the npm package so the release builder can run', () => {
  const version = JSON.parse(read('package.json')).version;
  const tauri = JSON.parse(read('src-rust', 'src-tauri', 'tauri.conf.json')).version;
  const cargo = read('src-rust', 'Cargo.toml').match(/^version = "([^"]+)"$/m)?.[1];
  const lock = read('src-rust', 'Cargo.lock').match(/name = "slipdex"\r?\nversion = "([^"]+)"/)?.[1];
  assert.deepEqual({ tauri, cargo, lock }, { tauri: version, cargo: version, lock: version },
    'bump src-rust/Cargo.toml, src-rust/Cargo.lock and tauri.conf.json together with package.json');
});
