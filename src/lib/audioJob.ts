import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";

export async function invokeAudioJob<T>(
  command: "import_song" | "generate_lipsync" | "master_song" | "generate_speech", samples: Float32Array | Uint8Array, folderPath: string, id: string,
  signal: AbortSignal, progress: (fraction: number) => void, headers: Record<string, string>,
) {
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
    return await invoke<T>(command, new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), {
      headers: {
        "x-generated-folder": encodeURIComponent(folderPath),
        "x-generated-job": id,
        ...headers,
      },
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    unlisten();
  }
}

// The native import and mastering commands accept interleaved audio at 48 kHz.
export async function decodeSong(file: Blob, signal: AbortSignal) {
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const context = new OfflineAudioContext(2, 1, 48_000);
  const decoded = await context.decodeAudioData(bytes).catch(() => {
    throw new Error("Cannot decode this audio. Try a WAV, MP3 or FLAC file.");
  });
  signal.throwIfAborted();
  if (!decoded.length || decoded.numberOfChannels < 1 || decoded.numberOfChannels > 2) {
    throw new Error("Choose a non-empty mono or stereo audio file.");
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
