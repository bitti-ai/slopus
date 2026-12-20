import { invoke } from "@tauri-apps/api/core";
import { decodeSong, invokeAudioJob } from "./audioJob";

export interface MasteringTemplate {
  name: string;
  description: string;
}

export function masteringTemplates() {
  return invoke<MasteringTemplate[]>("mastering_templates");
}

export async function masterSong(source: string, folderPath: string, template: string, signal: AbortSignal) {
  // The player already owns a local blob URL for the original song.
  const response = await fetch(source, { signal });
  if (!response.ok) throw new Error("Could not read the audio for mastering.");
  const { samples, channels } = await decodeSong(await response.blob(), signal);
  const wav = await invokeAudioJob<ArrayBuffer>("master_song", samples, folderPath, "master-" + crypto.randomUUID(), signal, () => {}, {
    "x-mastering": encodeURIComponent(template),
    "x-channels": String(channels),
  });
  signal.throwIfAborted();
  return new Blob([wav], { type: "audio/wav" });
}
