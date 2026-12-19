import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";

export async function invokeAudioJob<T>(
  command: "import_song" | "generate_lipsync", samples: Float32Array, folderPath: string, id: string,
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
