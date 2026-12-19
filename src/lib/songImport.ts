import { decodeSong, invokeAudioJob } from "./audioJob";
import { sheetSagePaths } from "./upscalers";

export const SONG_FILE_TYPES = ".wav,.mp3,.flac,.m4a,.aac,.ogg,.oga,.opus,.webm";

interface ImportedSong {
  relativePath: string;
  durationMs: number;
  abc: string;
}

export async function importSong(file: File, folderPath: string, id: string, signal: AbortSignal, progress: (fraction: number) => void) {
  const weights = sheetSagePaths();
  const { samples, channels } = await decodeSong(file, signal);
  return invokeAudioJob<ImportedSong>("import_song", samples, folderPath, id, signal, progress, {
    "x-channels": String(channels),
    "x-sheetsage-weights": encodeURIComponent(JSON.stringify(weights)),
  });
}
