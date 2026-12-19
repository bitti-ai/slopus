import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { sheetSagePaths } from "./upscalers";

export const SONG_FILE_TYPES = ".wav,.mp3,.flac,.m4a,.aac,.ogg,.oga,.opus,.webm";

interface ImportedSong {
  relativePath: string;
  durationMs: number;
  abc: string;
}

// Decode with the same Web Audio codecs used for export. The project keeps a
// portable PCM copy, so references, waveform and playback share the same audio.
async function decodeSong(file: File, signal: AbortSignal) {
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const context = new OfflineAudioContext(2, 1, 48_000);
  const decoded = await context.decodeAudioData(bytes).catch(() => {
    throw new Error("Cannot decode this song. Try a WAV, MP3 or FLAC file.");
  });
  signal.throwIfAborted();
  if (!decoded.length || decoded.numberOfChannels < 1 || decoded.numberOfChannels > 2) {
    throw new Error("Choose a non-empty mono or stereo song.");
  }
  const left = decoded.getChannelData(0);
  if (decoded.numberOfChannels === 1) return { samples: left, channels: 1 };
  const right = decoded.getChannelData(1);
  const samples = new Float32Array(decoded.length * 2);
  for (let i = 0; i < decoded.length; i++) {
    samples[i * 2] = left[i];
    samples[i * 2 + 1] = right[i];
  }
  return { samples, channels: 2 };
}

export async function importSong(file: File, folderPath: string, id: string, signal: AbortSignal, progress: (fraction: number) => void) {
  const weights = sheetSagePaths();
  const { samples, channels } = await decodeSong(file, signal);
  const cancel = () => { void emit("cancel-" + id); };
  const unlisten = await listen<number>("progress-" + id, ({ payload }) => {
    // A cancellation can race the initial IPC transfer of a long recording.
    if (signal.aborted) cancel();
    else progress(payload);
  });
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel);
    progress(0);
    return await invoke<ImportedSong>("import_song", new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), {
      headers: {
        "x-generated-folder": encodeURIComponent(folderPath),
        "x-generated-job": id,
        "x-channels": String(channels),
        "x-sheetsage-weights": encodeURIComponent(JSON.stringify(weights)),
      },
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    unlisten();
  }
}
