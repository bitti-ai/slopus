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

function expectRuntime(names) {
  expect(readdirSync(destination).sort()).toEqual([...names.filter(name => name.endsWith(".dll")), "licenses"].sort());
  expect(readdirSync(join(destination, "licenses")).sort()).toEqual(names.filter(name => name.endsWith(".txt")).sort());
  for (const name of names) {
    const dir = name.endsWith(".txt") ? join(destination, "licenses") : destination;
    expect(readFileSync(join(dir, name), "utf8")).toBe("MZ" + name);
  }
}

it("stages desktop notices under licenses and keeps DLLs beside the executable", () => {
  stageWindowsRuntime(destination, root);
  expectRuntime(files);
});

it('cleans up only the previous desktop notice names after an in-place NSIS update', () => {
  const { bundle } = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.windows.conf.json'), 'utf8'));
  const hook = readFileSync(new URL('../src-tauri/' + bundle.windows.nsis.installerHooks, import.meta.url), 'utf8');
  const names = [...hook.matchAll(/!insertmacro SlopusRemoveOldNotice "([^"]+)"/g)].map(match => match[1]);
  expect(names.sort()).toEqual(files.filter(name => name.endsWith('.txt')));
});

it("installs all Linux license and notice files under licenses", () => {
  const { bundle } = JSON.parse(readFileSync(new URL("../src-tauri/tauri.linux.conf.json", import.meta.url)));
  const notices = Object.entries(bundle.resources).filter(([source]) => source.endsWith(".txt"));
  expect(notices.length).toBeGreaterThan(0);
  for (const [source, target] of notices) expect(target).toBe("licenses/" + source.split("/").pop());
});

it('rejects an unhydrated DirectStorage DLL', () => {
  writeFileSync(join(root, 'lib/slopfab/dstoragecore.dll'), 'version https://git-lfs.github.com/spec/v1');
  expect(() => stageWindowsRuntime(destination, root)).toThrow('Invalid dstoragecore.dll');
});

it('keeps the song importer local to the desktop app', () => {
  stageWindowsRuntime(destination, root, true);
  expectRuntime(workerFiles);
});
