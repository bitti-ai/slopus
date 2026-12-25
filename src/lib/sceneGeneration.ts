import { activeGenerationEffects } from "./generationEffects";
import { effectiveLoras, loraSnapshot, selectionConflict } from "./loras";
import { generationDimensions } from "./export";
import { longShotContinuationInputs, longShotInputs } from "./longShot";
import {
  audioReferenceBlocker, characterReplaceBlocker, poseBlocker, isVideoTransition, videoTransitionBlocker,
  usableAudioReferences, usableVideoReferences, referenceRefmodInputs, compileGenerationJobPrompt,
  danglingReferenceTokens, GENERATION_FRAME_RATE, sceneDurationSeconds, sceneFrameInputs,
  sceneGenerationReferences, sceneGenerationSeed, sceneGenerationSteps, sceneShots, projectItemPath,
  usableReferenceImages, compileScenePromptSegments, type GenerationJob, type ProjectConfig, type ProjectReference, type SceneType,
} from "./project";
import type { SlopfabGenerationRequest } from "./runtime";
import { sceneVideoSettings, videoGuidedScene } from "./videoLibrary";
import { generationSigmaShifts, isFastH3Omni, isRemakeTemplate, templateSupportsVideo, type GeneratorTemplate } from "./settings";

export function supportsAudioRefinement(job: GenerationJob, template?: GeneratorTemplate, lockedAudio = false) {
  if (isFastH3Omni(template) || isRemakeTemplate(template) || template?.mode === "pi-h3" || template?.mode === "animate") return false;
  if (job.sceneType === "animate" || job.sceneType === "remake" || job.sceneType === "single-shot" || job.sceneType === "continue") return false;
  return !isVideoTransition(job) && !job.usePreviousSceneLastFrame && !lockedAudio;
}

export function sceneGenerationRequest(job: GenerationJob, config: ProjectConfig, folderPath: string, defaultGenerationSteps: number, template?: GeneratorTemplate): SlopfabGenerationRequest {
  const guided = videoGuidedScene(job, config);
  job = guided.job; config = guided.config;
  // Only the references actually bound to this scene, in list order. The same
  // ordered list drives the <Subject N> / <Picture N> numbering inside the
  // compiled prompt, because slopfab.rs adds reference_paths sequentially — so
  // array index 0 must be the asset the prompt calls <Picture 1>.
  const inputs = { ...sceneFrameInputs(job, config), ...longShotContinuationInputs(job, config)?.request };
  const bound = inputs.references;
  const settings = sceneVideoSettings(job, config);
  const canvas = generationDimensions(settings.resolution, settings.aspectRatio);
  const longShot = longShotInputs(job, config);
  const images = usableReferenceImages(bound);
  const anchorIndex = (id?: string | null) => {
    const reference = bound.find((entry) => entry.id === id);
    const image = reference && usableReferenceImages([reference])[0];
    const index = image ? images.findIndex((entry) => entry.id === image.id) : -1;
    return index >= 0 ? index : undefined;
  };
  return {
    generatorMode: template?.mode ?? "prompt",
    jobId: job.id,
    loraSnapshot: loraSnapshot(effectiveLoras(template?.loras, job.loraOverrides ?? [], template?.modelType)),
    ...(job.sceneType === "single-shot" && job.contextSceneId ? { contextSceneId: job.contextSceneId,
      keystoneRelativePath: config.generationJobs.find((scene) => scene.id === job.contextSceneId)?.latentRelativePath ?? undefined } : {}),
    ...(job.sceneType === "single-shot" ? { singleShot: { endingPrompt: job.contextSceneId ? "" : job.endingPrompt?.trim()
      ? compileScenePromptSegments({ shots: [{ id: `${job.id}-ending`, startSeconds: 0, action: job.endingPrompt }], soundscape: job.soundscape, music: job.music }, bound, settings.defaultLook).map((segment) => segment.value).join("")
      : compileGenerationJobPrompt(inputs.job, bound, settings.defaultLook) } } : {}),
    ...(longShot ? { latentBridge: longShot.bridge } : {}),
    ...(job.sceneType === "extend" || job.sceneType === "bridge" ? { videoTransition: job.sceneType } : {}),
    // Recompiled from current state so edits to a bound reference or a
    // retimed shot reach the engine, rather than sending a prompt frozen at
    // draft-creation time. This is the main prompt shown in the compiled-prompt
    // panel; Single Shot captures its separate ending prompt above.
    prompt: job.sceneType === "animate" ? "" : compileGenerationJobPrompt(inputs.job, bound, settings.defaultLook),
    ...(job.sceneType === "first-last-frame" ? { startAnchorIndex: anchorIndex(inputs.job.startFrameReferenceId), endAnchorIndex: anchorIndex(inputs.job.endFrameReferenceId) } : {}),
    ...(job.sceneType === "remake" ? { remakePins: job.remakePins ?? [], remakeKeyframeUntil: job.remakeKeyframeUntil ?? 0.9 } : {}),
    ...(inputs.previousSceneId ? { previousSceneId: inputs.previousSceneId } : {}),
    ...(inputs.continuationRelativePath ? { continuationRelativePath: inputs.continuationRelativePath } : {}),
    ...(inputs.previousSceneId ? { continuationOverlapFrames: inputs.continuationOverlapFrames,
      continuationLockOverlap: inputs.continuationLockOverlap,
      continuationFrom: inputs.continuationFrom, continuationSourceFrames: inputs.continuationSourceFrames } : {}),
    // The scene's own length, not a fixed six seconds.
    frames: Math.round(sceneDurationSeconds(job) * GENERATION_FRAME_RATE),
    steps: sceneGenerationSteps(job, defaultGenerationSteps),
    ...generationSigmaShifts(job, template),
    generationEffects: activeGenerationEffects(job.generationEffects),
    ...(job.audioRefineSteps && supportsAudioRefinement(job, template, !!longShot || !!inputs.previousSceneId) ? { audioRefineSteps: job.audioRefineSteps } : {}),
    seed: sceneGenerationSeed(job),
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    referencePaths: usableReferenceImages(bound)
      .map((image) => projectItemPath(folderPath, image) ?? "")
      .filter((path) => path.length > 0),
    refmods: referenceRefmodInputs(folderPath, bound),
    referenceVideos: usableVideoReferences(bound).map((reference) => ({
      name: reference.name, relativePath: reference.relativePath, sourcePath: reference.sourcePath,
      startSeconds: reference.video?.startSeconds ?? 0,
      durationSeconds: reference.video?.durationSeconds ?? 2,
      includeAudio: isVideoTransition(job) ? false : reference.video?.includeAudio ?? true,
    })),
    referenceAudios: usableAudioReferences(bound).map((reference) => ({
      name: reference.name, relativePath: reference.relativePath, sourcePath: reference.sourcePath,
      startSeconds: reference.audio?.startSeconds ?? 0,
      durationSeconds: reference.audio?.durationSeconds ?? reference.lipsync?.durationSeconds ?? 15,
    })),
  };
}

/** Validate the inputs required by the selected generator before submission. */
export function sendBlocker(job: GenerationJob, references: ProjectReference[], config?: ProjectConfig): string | null {
  if (config) {
    const guided = videoGuidedScene(job, config);
    return guided.blocker ?? sendBlocker(guided.job, guided.config.references);
  }
  const shots = sceneShots(job);
  if (job.sceneType === "single-shot") {
    if (sceneDurationSeconds(job) < 2) return "Single Shot needs at least 2 seconds.";
    if (!job.contextSceneId && danglingReferenceTokens([{ id: "ending", startSeconds: 0, action: job.endingPrompt ?? "" }], references).length)
      return "A reference in the ending prompt can't be used. Replace it or remove it.";
  }
  const animate = job.sceneType === "animate";
  const characterReplace = job.sceneType === "character-replace";
  if (job.sceneType === "remake") {
    const bound = sceneGenerationReferences(job, references);
    const count = usableReferenceImages(bound).length;
    const videos = usableVideoReferences(bound);
    if (videos.length !== 1 || count < 1 || count > 4) return "Choose one source video and one to four painted images.";
    const frames = Math.round(sceneDurationSeconds(job) * GENERATION_FRAME_RATE);
    if (frames < 90 || frames > 345) return "Remake needs 3.75 to 14.375 seconds.";
    const aligned = Math.ceil((frames - 5) / 17) * 17 + 5;
    if ((videos[0].video?.durationSeconds ?? 0) * GENERATION_FRAME_RATE + 0.01 < aligned) return "The source video must cover the aligned scene duration.";
    if (job.remakePins?.length && (job.remakePins.length !== count || job.remakePins.some((pin) => !Number.isInteger(pin) || pin < 0 || pin >= frames))) return "Enter one timeline frame per painted image, within the scene duration.";
    if (usableAudioReferences(bound).length || referenceRefmodInputs("", bound).length) return "Remake uses its source soundtrack and painted images, without sound references or refmods.";
  }
  if (job.sceneType === "pose") {
    const blocker = poseBlocker(job, references);
    if (blocker) return blocker;
  }
  if (isVideoTransition(job)) {
    const blocker = videoTransitionBlocker(job, references);
    if (blocker) return blocker;
  }
  if (characterReplace) {
    const blocker = characterReplaceBlocker(job, references);
    if (blocker) return blocker;
  }
  if (animate) {
    const bound = sceneGenerationReferences(job, references);
    if (usableVideoReferences(bound).length !== 1) return "Choose one reference video.";
    if (usableReferenceImages(bound).length !== 1) return "Choose one repainted frame.";
    if (job.usePreviousSceneLastFrame || bound.some((reference) => reference.refmods?.some((refmod) => refmod.strength > 0))) {
      return "Animate can’t continue a scene or use refmods.";
    }
    if (usableAudioReferences(bound).length) return "Animate can’t use sound references.";
  } else {
    const blocker = audioReferenceBlocker(job, sceneGenerationReferences(job, references));
    if (blocker) return blocker;
  }
  if (!animate && !characterReplace && shots.every((shot) => shot.action.trim().length === 0 && !(shot.speech ?? "").trim())) {
    return "Write a description or speech in at least one shot.";
  }
  if (sceneDurationSeconds(job) <= 0) {
    return "Give the scene a length.";
  }
  const dangling = danglingReferenceTokens(shots, references);
  if (!animate && !characterReplace && dangling.length > 0) {
    return "A reference in a shot can’t be used. Replace it or remove it from the line.";
  }
  return null;
}

export function templateSceneBlocker(type: SceneType, template: GeneratorTemplate): string | null {
  if (!templateSupportsVideo(template)) return "This model supports image generation only. Select a video generator.";
  if (type === "animate" && template.mode !== "animate") return "Select an Animate generator for this scene.";
  if (type === "remake" && !isRemakeTemplate(template)) return "Select a Remake Swap or Edit generator for this scene.";
  if (type !== "animate" && template.mode === "animate") return "Select a MiniMax prompt generator for this scene.";
  if (type !== "remake" && isRemakeTemplate(template)) return "Select the Remake scene type for this generator.";
  if (template.mode === "pi-h3" && type !== "prompt" && type !== "first-last-frame") return "pi-H3 supports Prompt and First & last frame scenes.";
  if ((type === "pose" || type === "character-replace" || type === "extend" || type === "bridge") && /fl2v/i.test(template.paths.transformer)) return `Select a References or Singularity generator for ${type === "pose" ? "Pose" : type === "character-replace" ? "Character Replace" : type === "extend" ? "Extend" : "Bridge"}.`;
  return null;
}

export function sceneLoraBlocker(job: GenerationJob, template: GeneratorTemplate): string | null {
  const selection = effectiveLoras(template.loras, job.loraOverrides ?? [], template.modelType);
  if (template.mode === "pi-h3") {
    const active = selection.filter((entry) => entry.enabled && entry.strength !== 0);
    if (active.length !== 1 || active[0].strength !== 1) return "pi-H3 needs one DWD adapter at strength 1, without other LoRAs.";
    if (activeGenerationEffects(job.generationEffects)) return "Disable generation effects for pi-H3.";
  }
  if (isRemakeTemplate(template) && activeGenerationEffects(job.generationEffects)) return "Disable generation effects for Remake.";
  return selectionConflict(selection);
}

