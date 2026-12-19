import { invokeAudioJob } from "./audioJob";
import { readMediaFileBytes } from "./persistence";
import type { ProjectReference } from "./project";
import { decodeReferenceAudio, referenceAudioPcm } from "./referenceAudio";
import { lipsyncPaths } from "./upscalers";

interface VocalTrack {
  relativePath: string;
  lipsync: NonNullable<ProjectReference["lipsync"]>;
}

export async function generateLipsync(reference: ProjectReference, folder: string, id: string, signal: AbortSignal, progress: (fraction: number) => void) {
  const { demucs, whisper } = lipsyncPaths();
  const bytes = await readMediaFileBytes(folder, reference);
  signal.throwIfAborted();
  const decoded = await decodeReferenceAudio(bytes, 44_100).catch(() => {
    throw new Error("Cannot decode the audio in this reference. Choose a sound file or a video with a supported audio track.");
  });
  signal.throwIfAborted();
  // The sound trim is only for scene conditioning. A video reference can
  // represent a single shot within a longer file, so keep its clip range.
  const clip = reference.video;
  const samples = referenceAudioPcm(decoded, clip?.startSeconds ?? 0, clip?.durationSeconds ?? decoded.duration, "lipsync");
  return invokeAudioJob<VocalTrack>("generate_lipsync", samples, folder, id, signal, progress, {
    "x-demucs": encodeURIComponent(demucs),
    "x-whisper": encodeURIComponent(whisper),
  });
}

// Include sound is a conditioning preference. Check the actual track list
// even when the user has muted this video for scene generation.
export async function videoHasAudio(folderPath: string, reference: ProjectReference) {
  const { createFile, MP4BoxBuffer } = await import("mp4box");
  const file = createFile(false);
  let audio = false;
  file.onReady = info => { audio = info.audioTracks.length > 0; };
  const bytes = await readMediaFileBytes(folderPath, reference);
  file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes, 0), true);
  return audio;
}
