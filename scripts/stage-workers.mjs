import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { releaseVersion } from './updater-manifest.mjs';

const archives = { 'windows-x64': 'zip', 'linux-x64': 'tar.gz' };
const manifest = 'manifest.json';
const legacyFiles = ['windows-x64.zip', manifest, manifest + '.sig'];

function sign(path) {
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' };
  if (existsSync(env.TAURI_SIGNING_PRIVATE_KEY)) {
    env.TAURI_SIGNING_PRIVATE_KEY_PATH = env.TAURI_SIGNING_PRIVATE_KEY;
    delete env.TAURI_SIGNING_PRIVATE_KEY;
  }
  const cli = resolve(import.meta.dirname, '../node_modules/@tauri-apps/cli/tauri.js');
  const result = spawnSync(process.execPath, [cli, 'signer', 'sign', path], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  if (result.status !== 0 || !readFileSync(path + '.sig', 'utf8').trim()) throw new Error('Failed to sign the worker manifest.');
}

// Windows workers through 0.4.4 require the notices at the ZIP root. Only
// their signed update payload needs this layout. New installs use licenses/.
export function stageLegacyUpdate(root, version, dir) {
  const worker = join(root, 'artifacts', `Slopus-${version}-windows-x64-worker`);
  const destination = join(dir, 'legacy');
  mkdirSync(destination, { recursive: true });
  const archive = join(destination, 'windows-x64.zip');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $files = Get-ChildItem -LiteralPath $env:WORKER_DIR -File -Recurse; Compress-Archive -LiteralPath $files.FullName -DestinationPath $env:WORKER_ZIP -Force"],
    { env: { ...process.env, WORKER_DIR: worker, WORKER_ZIP: archive }, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error('Failed to package the Windows worker update for older installations.');
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
  const path = join(destination, manifest);
  writeFileSync(path, JSON.stringify({ version, 'slopus-worker-v1': { 'windows-x64': hash } }));
  return path;
}

// Both desktop platforms ship the very same pair of standalone worker packages.
export function stageWorkers(root, version, signed) {
  const dir = join(root, 'src-tauri/worker-bundles');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, manifest);
  rmSync(path + '.sig', { force: true });
  rmSync(path, { force: true });
  const hashes = {};
  for (const [platform, ext] of Object.entries(archives)) {
    const data = readFileSync(join(root, 'artifacts', `Slopus-${version}-${platform}-worker.${ext}`));
    const magic = ext === 'zip' ? '504b0304' : '1f8b08';
    if (!data.toString('hex', 0, 4).startsWith(magic) || data.length > 128 * 1024 * 1024) {
      throw new Error(`Invalid ${platform} worker archive.`);
    }
    writeFileSync(join(dir, platform + '.' + ext), data);
    hashes[platform] = createHash('sha256').update(data).digest('hex');
  }
  writeFileSync(path, JSON.stringify({ version, 'slopus-worker-v1': hashes }));
  for (const file of legacyFiles) rmSync(join(dir, 'legacy', file), { force: true });
  if (signed) {
    sign(path);
    sign(stageLegacyUpdate(root, version, dir));
  }
  return dir;
}

export function copyWorkers(source, destination) {
  const dir = join(destination, 'workers');
  mkdirSync(dir, { recursive: true });
  for (const [platform, ext] of Object.entries(archives)) {
    const name = platform + '.' + ext;
    copyFileSync(join(source, name), join(dir, name));
  }
  for (const name of ['README.txt', manifest, manifest + '.sig']) {
    if (existsSync(join(source, name))) copyFileSync(join(source, name), join(dir, name));
    else if (name === manifest) throw new Error('Missing worker manifest.');
    else rmSync(join(dir, name), { force: true });
  }
  if (existsSync(join(source, 'legacy', manifest + '.sig'))) {
    mkdirSync(join(dir, 'legacy'), { recursive: true });
    for (const name of legacyFiles) copyFileSync(join(source, 'legacy', name), join(dir, 'legacy', name));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, '..');
  if (process.argv[2] === '--portable') {
    copyWorkers(join(root, 'src-tauri/worker-bundles'), process.argv[3]);
  } else {
    stageWorkers(root, releaseVersion(root), process.argv.includes('--sign') || !!process.env.TAURI_SIGNING_PRIVATE_KEY);
  }
}
