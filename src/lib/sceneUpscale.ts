import { sceneGenerationRequest } from "./sceneGeneration";
import { sceneHistory, sceneUsedSeed } from "./sceneHistory";
import type { GenerationJob, ProjectConfig } from "./project";
import { isFastH3Omni, isRemakeTemplate, type GeneratorTemplate } from "./settings";
import type { GenerationSubmission } from "./workQueue";

export function selectedUpscaleTake(job: GenerationJob, config: ProjectConfig) {
  const history = sceneHistory(job, config.assets);
  return history.versions.find(take => take.id === history.selectedId);
}

function requireTake(job: GenerationJob, config: ProjectConfig) {
  const source = selectedUpscaleTake(job, config);
  if (!source?.latentRelativePath) throw new Error("Select a generated Take with saved latents to upscale.");
  if (["queued", "generating", "ready"].includes(job.status)) throw new Error("Wait for this scene to finish before upscaling.");
  return { ...source, latentRelativePath: source.latentRelativePath };
}

export function sceneUpscaleSubmission(job: GenerationJob, config: ProjectConfig, scale: number, template: GeneratorTemplate): GenerationSubmission {
  const source = requireTake(job, config);
  if (![1.5, 2, 4].includes(scale)) throw new Error("Choose an upscale factor of 1.5, 2 or 4.");
  return { job, template, upscaleSource: source, snapshot: source.generationSnapshot ?? "",
    request: { jobId: job.id, prompt: "", steps: source.scene.steps ?? 8, seed: source.scene.seed ?? -1,
      frames: Math.round((source.media.durationMs ?? 0) * 24 / 1000), canvasWidth: source.media.width ?? 0, canvasHeight: source.media.height ?? 0,
      referencePaths: [], latentUpscaleSource: { path: source.latentRelativePath, scale } } };
}

export const AUDIO_ACTIONS = [
  { label: "Audio Upscale (2 steps)", steps: 2, regenerate: false },
  { label: "Audio Upscale (8 steps)", steps: 8, regenerate: false },
  { label: "Regenerate Audio", steps: 8, regenerate: true },
] as const;

export function audioUpscaleBlocker(template: GeneratorTemplate) {
  return !template.id || (template.modelType && template.modelType !== "minimax-h3") || isFastH3Omni(template)
    || isRemakeTemplate(template) || template.mode === "pi-h3" || template.mode === "animate"
    ? "Select a standard MiniMax H3 generator to edit audio." : null;
}

export function sceneAudioSubmission(job: GenerationJob, config: ProjectConfig, folderPath: string,
  action: typeof AUDIO_ACTIONS[number], template: GeneratorTemplate): GenerationSubmission {
  const source = requireTake(job, config);
  const blocker = audioUpscaleBlocker(template);
  if (blocker) throw new Error(blocker);
  // Keep the Take's prompt and reference conditioning. Its archive already
  // contains the joined video, so never repeat an extension, bridge or edit.
  const input = sceneGenerationRequest({ ...job, ...source.scene }, config, folderPath, template.defaultSteps, template);
  const { prompt, referencePaths, referenceVideos, referenceAudios, refmods, startAnchorIndex, endAnchorIndex } = input;
  return { job, template, upscaleSource: source, snapshot: source.generationSnapshot ?? "",
    request: { jobId: job.id, prompt, referencePaths, referenceVideos, referenceAudios, refmods, startAnchorIndex, endAnchorIndex,
      frames: source.media.durationMs ? Math.round(source.media.durationMs * 24 / 1000) : input.frames,
      canvasWidth: source.media.width ?? input.canvasWidth, canvasHeight: source.media.height ?? input.canvasHeight,
      steps: template.defaultSteps, seed: action.regenerate ? -1 : source.audioEdit?.seed ?? sceneUsedSeed(source) ?? -1,
      audioRefineSteps: action.steps, audioUpscaleSource: { path: source.latentRelativePath, regenerate: action.regenerate } } };
}
