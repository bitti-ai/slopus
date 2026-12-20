import { invokeAudioJob } from "./audioJob";
import { dialogueLines } from "./dialogue";
import { dramaScript, speechSegments } from "./speechCues";
import { effectiveLoras, resolveTemplateLoras } from "./loras";
import type { MusicSong, SpeechSettings } from "./music";
import { readMediaFileBytes } from "./persistence";
import type { ProjectReference } from "./project";
import { decodeReferenceAudio } from "./referenceAudio";
import { DRAMA3_MODEL_TYPE, MINIMAX_H3_MODEL_TYPE, engineProviderSetting, generationStepsForTemplate, generatorPathFields, isDownloadUrl, loadInferenceBackend, type GeneratorTemplate } from "./settings";

function h3SpeechTemplate(template: GeneratorTemplate) {
  return template.modelType === MINIMAX_H3_MODEL_TYPE && ["prompt", "pi-h3", "h3-hybrid"].includes(template.mode ?? "prompt");
}

export function speechGenerators(catalog: GeneratorTemplate[]) {
  return [...catalog.filter(item => item.modelType === DRAMA3_MODEL_TYPE),
    ...catalog.filter(h3SpeechTemplate)];
}

export function speechGeneratorName(template: GeneratorTemplate) {
  return template.modelType === MINIMAX_H3_MODEL_TYPE && !/minimax h3/i.test(template.name) ? `MiniMax H3 · ${template.name}` : template.name;
}

export function supportsVoiceReferences(template: GeneratorTemplate) {
  if (template.modelType !== MINIMAX_H3_MODEL_TYPE) return true;
  if (template.mode === "pi-h3") return false;
  const path = template.paths.transformer.split(/[\\/]/).pop() ?? "";
  return /ref2va|omniref/i.test(path) || (!/fl2va/i.test(path) && template.id !== "minimax-h3-original");
}

function local(path: string) { return Boolean(path.trim() && !isDownloadUrl(path)); }

export function speechTemplateReady(template: GeneratorTemplate) {
  if (template.modelType === DRAMA3_MODEL_TYPE) return generatorPathFields(template).every(({ id }) => local(template.paths[id]));
  const { transformer, audioVae, textEncoder, tokenizer } = template.paths;
  if (!h3SpeechTemplate(template) || ![transformer, audioVae, textEncoder].every(local) || isDownloadUrl(tokenizer)) return false;
  const adapters = effectiveLoras(template.loras, [], template.modelType);
  try { resolveTemplateLoras(adapters); return true; } catch { return false; }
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

export function speechProblem(speech: SpeechSettings, references: ProjectReference[], template: GeneratorTemplate) {
  const h3 = template.modelType === MINIMAX_H3_MODEL_TYPE;
  const inputProblem = speechInputProblem(speech, references, template);
  if (speech.speakerNames && inputProblem) return inputProblem;
  if (!speechTemplateReady(template)) return h3 ? "Download the MiniMax H3 transformer, text encoder, audio VAE and selected adapters in Settings > Generators."
    : "Download the model, codec and tokenizer in Settings > Generators > Drama 3.";
  return inputProblem;
}

export function speechInputProblem(speech: SpeechSettings, references: ProjectReference[], template: GeneratorTemplate) {
  const h3 = template.modelType === MINIMAX_H3_MODEL_TYPE;
  if (h3 && speech.voices.length) {
    if (!supportsVoiceReferences(template)) return "Choose MiniMax H3 · References or remove the voice references.";
    if (!local(template.paths.videoVae)) return "Download the video VAE in Settings > Generators to use H3 voice references.";
    if (speech.voices.length > 3) return "MiniMax H3 accepts up to three voice references.";
  }
  if (!speech.text.replace(/<\|speaker:\d+\|>/g, "").trim()) return "Enter the text to speak.";
  const lines = dialogueLines(speech.text);
  if (lines.some(line => speechSegments(line.text).unfinished)) return "Place emotion and delivery tags before the words they affect.";
  const names = speech.speakerNames;
  if (names) {
    if (new Set(names.map(name => name.trim().toLowerCase())).size !== names.length) return "Give each speaker a different name.";
    if (lines.some(line => !line.text)) return "Fill in or remove empty dialogue lines.";
    if (lines.some(line => !names[line.speaker] || line.text.includes("<|"))) return "Check the speaker for each dialogue line.";
    const used = new Set(lines.map(line => line.speaker));
    if (speech.voices.some((voice, i) => !used.has(voice.speaker ?? i))) return "Add a line for each referenced speaker or clear their reference.";
  }
  let total = 0;
  for (const [index, voice] of speech.voices.entries()) {
    const name = names?.[voice.speaker ?? index];
    const ref = references.find(item => item.id === voice.referenceId);
    if (!ref || !voiceReference(ref)) return name ? `Choose an available voice reference for ${name}.` : "Choose an available voice reference.";
    if (!h3 && !voice.transcript.trim()) return name ? `Enter the transcript for ${name}’s recording.` : "Enter the words spoken in each voice reference.";
    if (!h3 && name && voice.transcript.includes("<|")) return `Remove speaker tags from ${name}’s transcript.`;
    if (h3) {
      const duration = ref.audio?.durationSeconds ?? ref.video?.durationSeconds ?? ref.lipsync?.durationSeconds;
      if (duration !== undefined && duration < 2) return "H3 needs at least two seconds per voice reference.";
      total += Math.min(duration ?? 0, 15);
    }
  }
  if (total > 15) return "Shorten the voice references to 15 seconds total in References.";
}

export function h3SpeechPrompt(speech: SpeechSettings, direction: string) {
  const language = speech.language?.trim() || "English";
  const voices = speech.voices.map((voice, i) => `Speaker (S${(voice.speaker ?? i) + 1}) has the voice characteristics of <Audio ${i + 1}>.`);
  const lines = dialogueLines(speech.text).filter(line => line.text);
  const dialogue = lines.flatMap(line => speechSegments(line.text).segments.map(({ words, direction }) => {
    const speaker = `(S${line.speaker + 1})`;
    return words ? `${speaker} says${direction ? " " + direction : ""} <d>[${language}] ${words}</d>`
      : `${speaker} ${direction}.`;
  }));
  const speakers = new Set(lines.map(line => line.speaker));
  return [
    ["integrated_multimodal_description: [Shot 1] A close-up of", speakers.size > 1 ? "speakers" : `a speaker (S${(lines[0]?.speaker ?? 0) + 1})`,
      "recording a podcast in a quiet studio.", ...voices, direction.trim() || "Clear, natural speech at an easy conversational pace.", ...dialogue].join(" "),
    "overall_soundscape: Pristine close-miked speech, dry and intimate. No background voices, music, or sound effects.",
    "non_diegetic_music: N/A",
  ].join("\n\n");
}

export function dramaSpeechPrompt(speech: SpeechSettings) {
  return {
    text: dramaScript(speech.text),
    // Drama 3 otherwise assigns each reference to its position in the PCM array.
    transcripts: speech.voices.map(({ transcript, speaker }) =>
      speaker === undefined ? transcript : `<|speaker:${speaker}|> ${transcript.trim()}`),
  };
}

export function h3SpeechSteps(speech: SpeechSettings, template: GeneratorTemplate) {
  // Preserve the speech defaults for older clips. The plain H3 grid includes terminal zero.
  const defaultSteps = ["minimax-h3-original", "minimax-h3-references"].includes(template.id) ? 9 : template.defaultSteps;
  const fixedSteps = generationStepsForTemplate(0, template);
  return { value: fixedSteps || (speech.steps ?? defaultSteps), defaultSteps, fixed: Boolean(fixedSteps) };
}

export function prepareSpeech(song: MusicSong, template: GeneratorTemplate) {
  const speech = song.speech!;
  if (template.modelType !== MINIMAX_H3_MODEL_TYPE) return { template, settings: speech, drama: dramaSpeechPrompt(speech), vulkan: loadInferenceBackend() === "vulkan" };
  // Use the resolved local weights even when a LAN worker is selected for video.
  const provider = engineProviderSetting(template.paths, undefined, template.attention, template.loras ?? [], template.mode ?? "prompt",
    [], false, template.sources ?? {}, template, [], "local-speech");
  if (!speech.voices.length) delete provider.options.videoVae;
  const steps = h3SpeechSteps(speech, template).value;
  return { template, settings: speech, h3: { provider, steps, duration: speech.duration ?? 4.5, prompt: h3SpeechPrompt(speech, song.style) } };
}

export async function voicePcm(folder: string, reference: ProjectReference, signal: AbortSignal, h3: boolean) {
  const bytes = await readMediaFileBytes(folder, reference);
  signal.throwIfAborted();
  const audio = await decodeReferenceAudio(bytes, h3 ? 32000 : 44100).catch(() => {
    throw new Error(`Cannot decode audio from ${reference.name}. Choose a recording with an audio track.`);
  });
  signal.throwIfAborted();
  const clip = reference.audio ?? reference.video;
  const offset = Math.round((clip?.startSeconds ?? 0) * audio.sampleRate);
  const limit = h3 ? 15 : 30;
  const length = Math.min(audio.length - offset, Math.round(Math.min(limit, clip?.durationSeconds ?? limit) * audio.sampleRate));
  if (h3 && length < 2 * audio.sampleRate) throw new Error("H3 needs at least two seconds per voice reference.");
  if (length <= 0) throw new Error("The selected voice reference has no audio.");
  const mono = new Float32Array(length);
  for (let i = 0; i < audio.numberOfChannels; i++) {
    const channel = audio.getChannelData(i);
    for (let j = 0; j < length; j++) mono[j] += channel[offset + j] / audio.numberOfChannels;
  }
  if (h3) for (let j = 0; j < length; j++) mono[j] = Math.max(-1, Math.min(1, mono[j]));
  return mono;
}

interface SpeechTrack { relativePath: string; durationMs: number; truncated: boolean }

export async function generateSpeech({ settings: speech, template, h3, drama, vulkan }: ReturnType<typeof prepareSpeech>, seed: number, references: ProjectReference[],
  folder: string, id: string, signal: AbortSignal, progress: (fraction: number) => void) {
  const clips: Float32Array[] = [];
  for (const voice of speech.voices) {
    signal.throwIfAborted();
    clips.push(await voicePcm(folder, references.find(ref => ref.id === voice.referenceId)!, signal, Boolean(h3)));
  }
  if (h3 && clips.reduce((n, clip) => n + clip.length, 0) > 15 * 32000) throw new Error("Shorten the voice references to 15 seconds total in References.");
  const { transformer: model, audioVae: codec, tokenizer } = template.paths;
  const json = new TextEncoder().encode(JSON.stringify(h3 ? { engine: "h3", ...h3, seed, voices: clips.map(clip => clip.length) } : {
    engine: "drama3", vulkan, model, codec, tokenizer, seed, text: drama.text, maxFrames: speech.maxFrames,
    temperature: speech.temperature, topK: speech.topK, topP: speech.topP,
    voices: drama.transcripts.map((transcript, i) => ({ transcript, count: clips[i].length })),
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
