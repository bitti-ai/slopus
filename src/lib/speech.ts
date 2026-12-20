import { invokeAudioJob } from "./audioJob";
import type { SpeechSettings } from "./music";
import { readMediaFileBytes } from "./persistence";
import type { ProjectReference } from "./project";
import { decodeReferenceAudio } from "./referenceAudio";
import { DRAMA3_MODEL_TYPE, generatorPathFields, isDownloadUrl, type GeneratorTemplate } from "./settings";

export function speechTemplateReady(template: GeneratorTemplate) {
  return template.modelType === DRAMA3_MODEL_TYPE && generatorPathFields(template).every(({ id }) =>
    template.paths[id].trim() && !isDownloadUrl(template.paths[id]));
}

export function voiceReference(reference: ProjectReference) {
  return Boolean((reference.sourcePath || reference.relativePath) &&
    (reference.kind === "audio" || reference.kind === "lipsync" || reference.kind === "video" && reference.video?.mode !== "frames"));
}

export function referenceTranscript(reference: ProjectReference) {
  const track = reference.lipsync;
  if (!track) return "";
  return (track.durationSeconds <= 30 ? track.text :
    track.cues.filter(cue => cue.endSeconds <= 30).map(cue => cue.text).join(" ")).slice(0, 10000);
}

export function speechProblem(speech: SpeechSettings, references: ProjectReference[]) {
  if (!speech.text.trim()) return "Enter the text to speak.";
  for (const voice of speech.voices) {
    if (!references.some(ref => ref.id === voice.referenceId && voiceReference(ref))) return "Choose an available voice reference.";
    if (!voice.transcript.trim()) return "Enter the words spoken in each voice reference.";
  }
}

async function voicePcm(folder: string, reference: ProjectReference, signal: AbortSignal) {
  const bytes = await readMediaFileBytes(folder, reference);
  signal.throwIfAborted();
  const audio = await decodeReferenceAudio(bytes, 44100).catch(() => {
    throw new Error(`Cannot decode audio from ${reference.name}. Choose a recording with an audio track.`);
  });
  signal.throwIfAborted();
  const clip = reference.audio ?? reference.video;
  const offset = Math.round((clip?.startSeconds ?? 0) * audio.sampleRate);
  const length = Math.min(audio.length - offset, Math.round(Math.min(30, clip?.durationSeconds ?? 30) * audio.sampleRate));
  if (length <= 0) throw new Error("The selected voice reference has no audio.");
  const mono = new Float32Array(length);
  for (let i = 0; i < audio.numberOfChannels; i++) {
    const channel = audio.getChannelData(i);
    for (let j = 0; j < length; j++) mono[j] += channel[offset + j] / audio.numberOfChannels;
  }
  return mono;
}

interface SpeechTrack { relativePath: string; durationMs: number; truncated: boolean }

export async function generateSpeech(speech: SpeechSettings, template: GeneratorTemplate, seed: number, references: ProjectReference[],
  folder: string, id: string, signal: AbortSignal, progress: (fraction: number) => void) {
  const problem = speechProblem(speech, references);
  if (problem) throw new Error(problem);
  const clips: Float32Array[] = [];
  for (const voice of speech.voices) {
    signal.throwIfAborted();
    clips.push(await voicePcm(folder, references.find(ref => ref.id === voice.referenceId)!, signal));
  }
  const { transformer: model, audioVae: codec, tokenizer } = template.paths;
  const json = new TextEncoder().encode(JSON.stringify({
    model, codec, tokenizer, seed, text: speech.text, maxFrames: speech.maxFrames,
    temperature: speech.temperature, topK: speech.topK, topP: speech.topP,
    voices: speech.voices.map(({ transcript }, i) => ({ transcript, count: clips[i].length })),
  }));
  const body = new Uint8Array(4 + json.length + clips.reduce((n, clip) => n + clip.byteLength, 0));
  new DataView(body.buffer).setUint32(0, json.length, true);
  body.set(json, 4);
  let offset = 4 + json.length;
  for (const clip of clips) {
    body.set(new Uint8Array(clip.buffer), offset);
    offset += clip.byteLength;
  }
  return invokeAudioJob<SpeechTrack>("generate_speech", body, folder, id, signal, progress, {});
}
