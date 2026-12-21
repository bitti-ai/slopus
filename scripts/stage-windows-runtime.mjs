import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep portable and worker ZIPs in sync with the Windows installer.
export function stageWindowsRuntime(destination, root = process.cwd(), worker = false) {
  const tauri = join(root, 'src-tauri');
  const { bundle } = JSON.parse(readFileSync(join(tauri, 'tauri.windows.conf.json'), 'utf8'));
  for (const [source, name] of Object.entries(bundle.resources)) {
    if (!source.startsWith('../lib/slopfab/')) continue;
    if (worker && ['slopus_audio.dll', 'SheetSage2-LICENSE.txt', 'HTDemucs-LICENSE.txt', 'Whisper-LICENSE.txt'].includes(basename(source))) continue;
    const file = resolve(tauri, source);
    if (name.endsWith('.dll') && readFileSync(file).toString('ascii', 0, 2) !== 'MZ') {
      throw new Error(`Invalid ${name}. Run git lfs pull before packaging.`);
    }
    const target = join(destination, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  stageWindowsRuntime(process.argv[2], process.cwd(), process.argv.includes('--worker'));
}
