import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { stageWindowsRuntime } from './stage-windows-runtime.mjs';

const workerFiles = ['DirectStorage-LICENSE.txt', 'DirectStorage-NOTICES.txt', 'dstorage.dll', 'dstoragecore.dll', 'slopfab.dll'];
const files = [...workerFiles, 'SheetSage2-LICENSE.txt', 'HTDemucs-LICENSE.txt', 'Whisper-LICENSE.txt', 'slopus_audio.dll'].sort();
let root, destination;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'slopus-runtime-'));
  destination = join(root, 'worker package');
  mkdirSync(destination);
  mkdirSync(join(root, 'src-tauri'));
  mkdirSync(join(root, 'lib/slopfab'), { recursive: true });
  writeFileSync(join(root, 'src-tauri/tauri.windows.conf.json'),
    readFileSync(new URL('../src-tauri/tauri.windows.conf.json', import.meta.url)));
  for (const name of files) writeFileSync(join(root, 'lib/slopfab', name), 'MZ' + name);
  writeFileSync(join(root, 'lib/slopfab/libslopfab.so'), 'Linux');
});

afterEach(() => rmSync(root, { recursive: true }));

it('stages the installer runtime and DirectStorage notices beside the executable', () => {
  stageWindowsRuntime(destination, root);
  expect(readdirSync(destination).sort()).toEqual(files);
  for (const name of files) expect(readFileSync(join(destination, name), 'utf8')).toBe('MZ' + name);
});

it('rejects an unhydrated DirectStorage DLL', () => {
  writeFileSync(join(root, 'lib/slopfab/dstoragecore.dll'), 'version https://git-lfs.github.com/spec/v1');
  expect(() => stageWindowsRuntime(destination, root)).toThrow('Invalid dstoragecore.dll');
});

it('keeps the song importer local to the desktop app', () => {
  stageWindowsRuntime(destination, root, true);
  expect(readdirSync(destination).sort()).toEqual(workerFiles);
});
