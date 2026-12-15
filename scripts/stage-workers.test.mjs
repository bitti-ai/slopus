import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { copyWorkers, stageWorkers } from './stage-workers.mjs';

let root;
const win = Buffer.from('504b03041234', 'hex');
const linux = Buffer.from('1f8b081234', 'hex');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'slopus workers '));
  mkdirSync(join(root, 'artifacts'));
  writeFileSync(join(root, 'artifacts/Slopus-1.0.0-windows-x64-worker.zip'), win);
  writeFileSync(join(root, 'artifacts/Slopus-1.0.0-linux-x64-worker.tar.gz'), linux);
});
afterEach(() => rmSync(root, { recursive: true }));

it('ships the same two offline packages with the desktop installers and portable ZIP', () => {
  const dir = stageWorkers(root, '1.0.0', false);
  writeFileSync(join(dir, 'manifest.json.sig'), 'signature');
  const portable = join(root, 'portable');
  copyWorkers(dir, portable);
  for (const folder of [dir, join(portable, 'workers')]) {
    expect(readFileSync(join(folder, 'linux-x64.tar.gz'))).toEqual(linux);
    expect(readFileSync(join(folder, 'windows-x64.zip'))).toEqual(win);
    expect(readFileSync(join(folder, 'manifest.json.sig'), 'utf8')).toBe('signature');
    expect(JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))).toEqual({
      version: '1.0.0', 'slopus-worker-v1': { 'windows-x64': hash(win), 'linux-x64': hash(linux) },
    });
  }
  stageWorkers(root, '1.0.0', false);
  copyWorkers(dir, portable);
  expect(existsSync(join(portable, 'workers/manifest.json.sig'))).toBe(false);
});

it.each(['windows-x64-worker.zip', 'linux-x64-worker.tar.gz'])('fails packaging without %s', (suffix) => {
  const dir = stageWorkers(root, '1.0.0', false);
  rmSync(join(root, 'artifacts/Slopus-1.0.0-' + suffix));
  expect(() => stageWorkers(root, '1.0.0', false)).toThrow();
  expect(existsSync(join(dir, 'manifest.json'))).toBe(false);
});

it('stages both workers before either app build', () => {
  for (const script of ['package.cmd', 'release.cmd']) {
    const source = readFileSync(new URL('../' + script, import.meta.url), 'utf8');
    const stage = source.indexOf('node scripts\\stage-workers.mjs');
    expect(stage).toBeGreaterThan(0);
    for (const step of ['call :package_worker', 'call :package_linux_worker']) {
      expect(source.indexOf(step)).toBeGreaterThan(0);
      expect(source.indexOf(step)).toBeLessThan(stage);
    }
    expect(stage).toBeLessThan(source.indexOf('call npm run tauri'));
    expect(stage).toBeLessThan(source.indexOf('call :package_linux_app'));
    expect(source).toContain('stage-workers.mjs --portable');
    if (script === 'release.cmd') expect(source).toContain('stage-workers.mjs --sign');
  }
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url)));
  expect(config.bundle.resources['worker-bundles/']).toBe('workers/');
});
