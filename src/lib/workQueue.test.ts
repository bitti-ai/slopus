// @vitest-environment jsdom
import { applyImageEditCommand } from "./imageEditCommands";
import { installH3TestDependencies } from "./h3TestUtils";
import { createGeneratorTemplate, newH3Templates, kreaImageTemplates, mossImageTemplate, fiboImageTemplate, fiboBaseTemplate } from "./settings";
import { waitFor } from "@testing-library/react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRendered, saveGeneratedScene, saveGenerationPreview } from "./generatedVideo";
import { createProjectConfig, parseProjectConfig, sceneGenerationSnapshot, type ProjectRecord } from "./project";
import { ProjectSession } from "./projectSession";
import { cancelSlopfabGeneration, enqueueSlopfabGeneration, resolveSlopfabPlan } from "./runtime";
import { saveEngineSettings, saveGeneratorTemplateSettings, loadGeneratorTemplateSettings, EMPTY_ENGINE_SETTINGS, type GeneratorTemplate } from "./settings";
import { generateAgentImage, generateAgentScene, generateAgentMusic, generateAgentMedia } from "./agentGeneration";
import { applyImageDraftCommand } from "./imageDraftCommands";
import { LATENT_UPSCALER_URL, OTHER_WEIGHT_TEMPLATES, saveLocalOtherWeightPaths, SHEETSAGE } from "./upscalers";
import { WorkQueue, type GenerationSubmission } from "./workQueue";
import { saveAlbumCoverGeneratorId, saveReferenceIconGeneratorId } from "./referenceIconSettings";
import { saveGenerationPreviewsEnabled } from "./generationPreviewSettings";
import { saveSceneLastFrame } from "./sceneLastFrame";
import { prepareReferenceVideos, releaseReferenceVideos } from "./referenceVideo";
import { downloadTemplateWeights, getWeightDownloadState } from "./weightDownloads";
import { compileImagePrompt } from "./imagePrompt";
import { addImageNode, createImageEditScene } from "./imageScene";
import { createEmptyImage, imageGenerationSnapshot, makeImagePrimary, restoreGeneratedImage } from "./imageHistory";
import { sceneGenerationRequest } from "./sceneGeneration";
import { AUDIO_ACTIONS, sceneAudioSubmission, sceneUpscaleSubmission } from "./sceneUpscale";
import { completeSceneGeneration, sceneInput } from "./sceneHistory";
import { newSong, newSpeech } from "./music";
import { musicTemplates, drama3Template, saveInferenceBackend } from "./settings";
import { bridgeGapFrames, currentLongShotArchives } from "./longShot";
import { DMAD_LORA, saveLoras, loadLoras, moveLibraryLora } from "./loras";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn(async () => {}) }));
vi.mock("./generatedVideo", () => ({ saveGeneratedScene: vi.fn(), saveGenerationPreview: vi.fn(), releaseRendered: vi.fn(async () => true) }));
vi.mock("./timelineThumbnails", () => ({ purgeTimelineThumbnails: vi.fn(async () => undefined) }));
vi.mock("./sceneLastFrame", () => ({ saveSceneLastFrame: vi.fn(async () => "cache/scene-last/work-new.png") }));
vi.mock("./referenceVideo", () => ({ prepareReferenceVideos: vi.fn(async () => ["video-1"]), releaseReferenceVideos: vi.fn(async () => undefined) }));
vi.mock("./runtime", () => ({ cancelSlopfabGeneration: vi.fn(), enqueueSlopfabGeneration: vi.fn(), resolveSlopfabPlan: vi.fn() }));
const handlers = new Map<string, (event: { payload: unknown }) => void>();
const stops: (() => void)[] = [];
const plan = { alignedFrames: 120, canvasWidth: 736, canvasHeight: 416, boundary: "Test plan" };
beforeEach(() => {
  localStorage.clear(); installH3TestDependencies();
  handlers.clear();
  vi.clearAllMocks();
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  vi.mocked(listen).mockImplementation((async (name: string, handler: (event: { payload: unknown }) => void) => { handlers.set(name, handler); return () => { handlers.delete(name); }; }) as typeof listen);
  vi.mocked(resolveSlopfabPlan).mockImplementation(async (request) => ({ ...plan,
    alignedFrames: request.continuationRelativePath ? (request.continuationFrom === "start" ? request.continuationOverlapFrames ?? 22 : request.continuationSourceFrames ?? 120) + Math.ceil(request.frames / 17) * 17 : plan.alignedFrames,
  }) as Awaited<ReturnType<typeof resolveSlopfabPlan>>);
  vi.mocked(enqueueSlopfabGeneration).mockResolvedValue(undefined);
  vi.mocked(cancelSlopfabGeneration).mockResolvedValue(true);
  vi.mocked(saveGeneratedScene).mockResolvedValue({ relativePath: "media/generated/result.mp4", bytes: 100, hasAudio: true, note: null });
  vi.mocked(saveGenerationPreview).mockReset().mockImplementation(async (_folder, id, preview) => ({
    relativePath: `media/generated/${id}.mp4`, bytes: 100, hasAudio: false, note: null,
    width: preview.width, height: preview.height, durationMs: Math.round(preview.frames.length / preview.fps * 1000),
  }));
});
afterEach(() => { stops.splice(0).forEach((stop) => stop()); delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; vi.restoreAllMocks(); });
const project = (name: string): ProjectRecord => ({ folderPath: `C:/${name}`, config: createProjectConfig({ name, prompt: "A quiet scene", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 }) });
const submission = (session: ProjectSession): GenerationSubmission => ({
  job: session.getSnapshot().config.generationJobs[0], snapshot: "submitted settings",
  request: { jobId: "job-initial-brief", prompt: "Original prompt", frames: 120, steps: 12, seed: 42, canvasWidth: 736, canvasHeight: 416, referencePaths: ["C:/reference.png"] },
});
const setup = () => {
  const saved = vi.fn(async (record: ProjectRecord) => record);
  const queue = new WorkQueue(saved);
  stops.push(queue.start());
  return { queue, saved, first: queue.project(project("First")), second: queue.project(project("Second")) };
};
const emit = (name: string, payload: unknown) => handlers.get(name)?.({ payload });
const finish = async (queue: WorkQueue, id: string, musicAbc?: string) => {
  emit("slopfab-job", { jobId: id, state: "framesReady", detail: "Frames ready", output: musicAbc ? { musicAbc } : undefined });
  await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === id)?.status).toBe("completed"));
};

it("saves pi-H3 video without claiming a reusable latent archive or scene segment", async () => {
  const { queue, first } = setup();
  const template = newH3Templates().find((entry) => entry.id === "pi-h3-2step")!;
  saveLoras(loadLoras().map((entry) => ({ ...entry, path: `C:/weights/${entry.id}.safetensors` })));
  const run = submission(first);
  run.request.referencePaths = [];
  const [id] = queue.enqueue(first, [run], template);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].steps).toBe(2);
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][1].providerSettings.slopfab.options.generationMode).toBe("pi-h3");
  await finish(queue, id);
  const job = parseProjectConfig(first.getSnapshot().config).generationJobs[0];
  expect(job.latentRelativePath).toBeNull();
  expect(job.generationHistory!.versions[0].latentRelativePath).toBeNull();
  expect(job.generationHistory!.versions[0].media.sceneSegments).toBeUndefined();
});

it("records the actual random video seed and generator name without changing the scene's random setting", async () => {
  const { queue, first } = setup();
  const run = submission(first);
  run.job = { ...run.job, seed: -1 };
  run.request.seed = -1;
  const template = loadGeneratorTemplateSettings().templates[0];
  queue.enqueue(first, [run], template);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
  expect(Number.isSafeInteger(request.seed)).toBe(true);
  expect(request.seed).toBeGreaterThanOrEqual(0);
  expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0].seed).toBe(request.seed);
  await finish(queue, request.jobId);
  const job = parseProjectConfig(first.getSnapshot().config).generationJobs[0];
  const take = job.generationHistory!.versions[0];
  expect(job.seed).toBe(-1);
  expect(take.scene).toMatchObject({ seed: -1, generatorTemplateId: template.id });
  expect(JSON.parse(take.generationSnapshot!).seed).toBe(request.seed);
  expect(take.generatorName).toBe(template.name);
});

const coverTemplate = () => {
  const template = kreaImageTemplates()[0];
  return { ...template, sources: {}, paths: { ...template.paths, transformer: "C:/weights/krea.safetensors", textEncoder: "C:/weights/text.safetensors", videoVae: "C:/weights/vae.safetensors" } };
};

it("generates a cover with the selected image model and attaches it only to the requested song", async () => {
  const { queue, first, saved } = setup();
  const template = coverTemplate();
  const settings = loadGeneratorTemplateSettings();
  saveGeneratorTemplateSettings({ ...settings, templates: [...settings.templates.filter((item) => item.id !== template.id), template] });
  saveReferenceIconGeneratorId(settings.defaultTemplateId);
  saveAlbumCoverGeneratorId(template.id);
  const song = { ...newSong(), title: "Evening", style: "Soft jazz", coverRelativePath: "media/old.jpg" };
  const other = { ...newSong(), title: "Morning" };
  first.update((config) => ({ ...config, musicSongs: [song, other] }));
  const original = first.getSnapshot().config;
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/cover.jpg", width: 1024, height: 1024 });
  queue.enqueueAlbumCover(first, song.id);
  queue.enqueueAlbumCover(first, song.id);
  saveAlbumCoverGeneratorId(settings.defaultTemplateId);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const [request, captured] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
  expect(request).toMatchObject({ stillImage: true, frames: 1, canvasWidth: 1024, canvasHeight: 1024, steps: template.defaultSteps, guidanceScale: 0, referencePaths: [] });
  expect(request.prompt).toContain("Evening");
  expect(request.prompt).toContain("Soft jazz");
  expect(captured.providerSettings.slopfab.options).toMatchObject({ modelType: "krea2", transformer: template.paths.transformer });
  expect(captured.providerSettings.slopfab.options).not.toHaveProperty("loras");
  expect(first.getSnapshot().config.musicSongs![0].coverRelativePath).toBe("media/old.jpg");
  expect(queue.getSnapshot()).toHaveLength(1);
  await finish(queue, request.jobId);
  expect(invoke).toHaveBeenCalledWith("save_generated_image", { folderPath: "C:/First", jobId: request.jobId });
  expect(first.getSnapshot().config.musicSongs).toEqual([{ ...song, coverRelativePath: "media/generated/cover.jpg" }, other]);
  expect(first.getSnapshot().config.imageScene).toEqual(original.imageScene);
  expect(first.getSnapshot().config.assets).toEqual(original.assets);
  expect(parseProjectConfig(saved.mock.calls.at(-1)![0].config).musicSongs![0].coverRelativePath).toBe("media/generated/cover.jpg");
  expect(releaseRendered).toHaveBeenCalledWith(request.jobId);
});

it.each(["failed", "cancelled"])("preserves the previous album cover when generation is %s", async (state) => {
  const { queue, first } = setup();
  const template = coverTemplate();
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id });
  saveAlbumCoverGeneratorId(template.id);
  const song = { ...newSong(), coverRelativePath: "media/old.jpg" };
  first.update((config) => ({ ...config, musicSongs: [song] }));
  queue.enqueueAlbumCover(first, song.id);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const id = queue.getSnapshot()[0].id;
  if (state === "cancelled") await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state, detail: state });
  await waitFor(() => expect(queue.getSnapshot()[0].status).toBe(state));
  expect(first.getSnapshot().config.musicSongs).toEqual([song]);
  expect(saveGeneratedScene).not.toHaveBeenCalled();
});

it.each(["completed", "failed", "cancelled", "save-failed"])("returns an agent album cover receipt when %s", async (state) => {
  const { queue, first, saved } = setup();
  const template = coverTemplate();
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id });
  saveAlbumCoverGeneratorId(template.id);
  const song = { ...newSong(), coverRelativePath: "media/old.jpg" };
  first.update((config) => ({ ...config, musicSongs: [song] }));
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/cover.jpg", width: 1024, height: 1024 });
  const pending = generateAgentMedia(queue, first, { op: "music.cover.generate", song: song.id }, new AbortController().signal, vi.fn());
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const id = queue.getSnapshot()[0].id;
  if (state === "save-failed") saved.mockRejectedValueOnce(new Error("Disk full"));
  if (state === "cancelled") await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state: state === "completed" || state === "save-failed" ? "framesReady" : state, detail: state });
  const receipt = await pending;
  expect(receipt).toMatchObject({ song: song.id, template: template.id, workId: id,
    status: state === "save-failed" ? "failed" : state, needsSave: state === "save-failed" });
  if (state === "completed" || state === "save-failed") expect(receipt.outputRelativePath).toBe("media/generated/cover.jpg");
  else {
    expect(receipt).not.toHaveProperty("outputRelativePath");
    expect(first.getSnapshot().config.musicSongs![0].coverRelativePath).toBe("media/old.jpg");
  }
});

it("rejects active album covers and stopping the agent cancels only its own cover", async () => {
  const { queue, first } = setup();
  const template = coverTemplate();
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id });
  saveAlbumCoverGeneratorId(template.id);
  const song = newSong(), other = newSong();
  first.update((config) => ({ ...config, musicSongs: [song, other] }));
  const controller = new AbortController();
  const command = { op: "music.cover.generate" as const, song: song.id };
  const pending = generateAgentMedia(queue, first, command, controller.signal, vi.fn());
  const stopped = expect(pending).rejects.toThrow();
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const ownId = queue.getSnapshot()[0].id;
  const otherId = queue.enqueueAlbumCover(first, other.id);
  await expect(generateAgentMedia(queue, first, command, new AbortController().signal, vi.fn())).rejects.toThrow("already");
  expect(cancelSlopfabGeneration).not.toHaveBeenCalled();
  controller.abort(); await stopped;
  await waitFor(() => expect(cancelSlopfabGeneration).toHaveBeenCalledExactlyOnceWith(ownId));
  expect(queue.getSnapshot().find((work) => work.id === otherId)?.status).toBe("queued");
  expect(queue.getSnapshot()).toHaveLength(2);
});

it("rejects missing songs and unavailable album cover generators without queueing", async () => {
  const { queue, first } = setup();
  const command = { op: "music.cover.generate" as const, song: "missing" };
  await expect(generateAgentMedia(queue, first, command, new AbortController().signal, vi.fn())).rejects.toThrow("not found");
  const song = newSong();
  first.update((config) => ({ ...config, musicSongs: [song] }));
  saveAlbumCoverGeneratorId("missing-template");
  const template = musicTemplates()[0];
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id });
  await expect(generateAgentMedia(queue, first, { ...command, song: song.id }, new AbortController().signal, vi.fn())).rejects.toThrow("Settings");
  expect(queue.getSnapshot()).toHaveLength(0);
});

it("captures global order and scene overrides before queued generation and keeps globals active", async () => {
  saveLoras([{ ...DMAD_LORA, path: "D:/dmad", globallyEnabled: true },
    { id: "style", name: "Style", path: "D:/style" }, { id: "template", name: "Template", path: "D:/template" }]);
  const { queue, first } = setup();
  first.update((config) => ({ ...config, generationJobs: config.generationJobs.map((job) => ({ ...job,
    loraOverrides: [{ loraId: DMAD_LORA.id, enabled: false, strength: 0 }, { loraId: "template", enabled: false, strength: 1 }, { loraId: "style", enabled: true, strength: 0.6 }] })) }));
  const template = { ...loadGeneratorTemplateSettings().templates[0], loras: [{ loraId: "template", enabled: true, strength: 1 }], motionCache: true };
  const config = first.getSnapshot().config, job = config.generationJobs[0];
  const request = sceneGenerationRequest(job, config, first.record.folderPath, 30, template);
  const snapshot = sceneGenerationSnapshot(job, request);
  const [id] = queue.enqueue(first, [{ job, request, snapshot }], template);
  moveLibraryLora("style", DMAD_LORA.id);
  saveLoras(loadLoras().map((lora) => ({ ...lora, globallyEnabled: false })));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
  const [sent, captured] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
  expect(sent.steps).toBe(4);
  expect(sent.videoSigmaShift).toBe(12); expect(sent.audioSigmaShift).toBe(2);
  const options = captured.providerSettings.slopfab.options;
  expect(options.motionCache).toBeUndefined();
  expect(JSON.parse(options.loras as string)).toEqual([{ path: "D:/dmad", strength: 1 }, { path: "D:/style", strength: 0.6 }]);
  expect(JSON.parse(first.getSnapshot().config.generationJobs[0].generationSnapshot!)).toEqual({ ...JSON.parse(snapshot), seed: sent.seed });
  await finish(queue, id);
  expect(first.getSnapshot().config.generationJobs[0].generationHistory?.versions[0].scene.loraOverrides).toEqual(job.loraOverrides);
});

it("isolates live previews by native job and clears them on disable, cancel and completion", async () => {
  const { queue, first, second } = setup();
  const [id] = queue.enqueue(first, [submission(first)]);
  const [other] = queue.enqueue(second, [submission(second)]);
  await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === id)?.status).toBe("generating"));
  const preview = { jobId: id, width: 2, height: 2, fps: 4, step: 0, frames: ["/9j/AA=="] };
  emit("slopfab-preview", { ...preview, jobId: "unknown" });
  expect(queue.getSnapshot().every((item) => !item.preview)).toBe(true);
  emit("slopfab-preview", preview);
  expect(queue.getSnapshot().find((item) => item.id === id)?.preview).toEqual(preview);
  expect(queue.getSnapshot().find((item) => item.id === other)?.preview).toBeUndefined();
  expect(JSON.stringify(first.getSnapshot().config)).not.toContain("/9j/AA==");
  saveGenerationPreviewsEnabled(false);
  emit("slopfab-preview", preview);
  expect(queue.getSnapshot().find((item) => item.id === id)?.preview).toBeUndefined();
  saveGenerationPreviewsEnabled(true);
  emit("slopfab-preview", preview);
  await finish(queue, id);
  emit("slopfab-preview", preview);
  expect(queue.getSnapshot().find((item) => item.id === id)?.preview).toBeUndefined();
  await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === other)?.status).toBe("generating"));
  emit("slopfab-preview", { ...preview, jobId: other });
  await queue.cancel(other);
  emit("slopfab-preview", { ...preview, jobId: other });
  expect(queue.getSnapshot().find((item) => item.id === other)?.preview).toBeUndefined();
  emit("slopfab-job", { jobId: other, state: "cancelled", detail: "Cancelled" });
  await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === other)?.status).toBe("cancelled"));
});

it.each(["cancelled", "framesReady", "failed"])("saves the latest cancelled preview as a Take when the native result is %s", async (state) => {
  const { queue, first, second } = setup();
  const source = submission(first);
  first.update(config => completeSceneGeneration(config, source.job.id, {
    id: "original", createdAt: config.createdAt, scene: sceneInput(source.job), latentRelativePath: "latents/original.safetensors",
    media: { id: `asset-${source.job.id}`, kind: "generated", mimeType: "video/mp4", name: source.job.title, relativePath: "media/original.mp4", createdAt: config.createdAt },
  }));
  const [id] = queue.enqueue(first, [submission(first)]);
  const child = { ...source.job, id: "child" }, grandchild = { ...source.job, id: "grandchild" };
  first.update(config => ({ ...config, generationJobs: [...config.generationJobs, child, grandchild] }));
  const descendants = queue.enqueue(first, [child, grandchild].map((job, index) => ({ ...source, job,
    request: { ...source.request, previousSceneId: index ? child.id : source.job.id } })));
  const [other] = queue.enqueue(second, [submission(second)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const preview = { jobId: id, step: 2, width: 168, height: 96, fps: 4, frames: ["/9j/AA==", "/9j/AQ=="] };
  emit("slopfab-preview", { ...preview, step: 1, frames: ["old"] });
  emit("slopfab-preview", preview);
  let saved!: (result: Awaited<ReturnType<typeof saveGenerationPreview>>) => void;
  vi.mocked(saveGenerationPreview).mockImplementationOnce(() => new Promise(resolve => { saved = resolve; }));
  await queue.cancel(id);
  expect(cancelSlopfabGeneration).toHaveBeenCalledExactlyOnceWith(id);
  emit("slopfab-preview", { ...preview, step: 3, frames: ["too-late"] });
  emit("slopfab-job", { jobId: id, state, detail: "Stopped" });
  await waitFor(() => expect(saveGenerationPreview).toHaveBeenCalledExactlyOnceWith(first.record.folderPath, id, preview));
  emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Duplicate" });
  expect(descendants.map(childId => queue.getSnapshot().find(item => item.id === childId)?.status)).toEqual(["cancelled", "cancelled"]);
  expect(queue.getSnapshot().find(item => item.id === other)?.status).toBe("queued");
  expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
  saved({ relativePath: `media/generated/${id}.mp4`, bytes: 100, note: null, hasAudio: false, width: 168, height: 96, durationMs: 500 });
  await expect(queue.waitFor(id, new AbortController().signal)).resolves.toMatchObject({ status: "cancelled", needsSave: false });
  const config = parseProjectConfig(JSON.parse(JSON.stringify(first.getSnapshot().config)));
  const result = config.generationJobs[0];
  expect(result).toMatchObject({ status: "completed", outputRelativePath: `media/generated/${id}.mp4`, latentRelativePath: null });
  expect(result.generationHistory).toMatchObject({ primaryId: id, selectedId: id });
  expect(result.generationHistory!.versions).toHaveLength(2);
  expect(result.generationHistory!.versions[0].latentRelativePath).toBe("latents/original.safetensors");
  expect(result.generationHistory!.versions[1].media).toMatchObject({ width: 168, height: 96, durationMs: 500, hasAudio: false });
  expect(result.generationHistory!.versions[1].media.sceneSegments).toBeUndefined();
  expect(config.assets.find(asset => asset.id === `asset-${source.job.id}`)?.relativePath).toBe(`media/generated/${id}.mp4`);
  expect(JSON.stringify(config)).not.toContain("/9j/");
  expect(saveGenerationPreview).toHaveBeenCalledOnce();
  expect(saveGeneratedScene).not.toHaveBeenCalled();
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
});

it("retains the last preview for cancellation after live previews are disabled", async () => {
  const { queue, first } = setup();
  const [id] = queue.enqueue(first, [submission(first)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const preview = { jobId: id, step: 1, width: 2, height: 2, fps: 4, frames: ["jpeg"] };
  emit("slopfab-preview", preview);
  saveGenerationPreviewsEnabled(false);
  await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Stopped" });
  await expect(queue.waitFor(id, new AbortController().signal)).resolves.toMatchObject({ status: "cancelled" });
  expect(saveGenerationPreview).toHaveBeenCalledExactlyOnceWith(first.record.folderPath, id, preview);
});

it("finishes saving a preview before advancing the queue when cancellation arrives during encoding", async () => {
  const { queue, first, second } = setup();
  let encoded!: (result: Awaited<ReturnType<typeof saveGeneratedScene>>) => void;
  let previewSaved!: (result: Awaited<ReturnType<typeof saveGenerationPreview>>) => void;
  vi.mocked(saveGeneratedScene).mockImplementationOnce(() => new Promise(resolve => { encoded = resolve; }));
  vi.mocked(saveGenerationPreview).mockImplementationOnce(() => new Promise(resolve => { previewSaved = resolve; }));
  const [id] = queue.enqueue(first, [submission(first)]);
  queue.enqueue(second, [submission(second)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  emit("slopfab-preview", { jobId: id, step: 1, width: 2, height: 2, fps: 4, frames: ["jpeg"] });
  emit("slopfab-job", { jobId: id, state: "framesReady" });
  await waitFor(() => expect(saveGeneratedScene).toHaveBeenCalledOnce());
  await queue.cancel(id);
  encoded({ relativePath: "media/full.mp4", bytes: 100, note: null });
  await waitFor(() => expect(saveGenerationPreview).toHaveBeenCalledOnce());
  expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
  expect(queue.getSnapshot()[0].status).toBe("encoding");
  previewSaved({ relativePath: "media/preview.mp4", bytes: 100, note: null, width: 2, height: 2, hasAudio: false, durationMs: 250 });
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
  expect(queue.getSnapshot()[0].status).toBe("cancelled");
  expect(first.getSnapshot().config.generationJobs[0].outputRelativePath).toBe("media/preview.mp4");
});

it.each([false, true])("keeps cancellation without a valid video preview unchanged (malformed preview: %s)", async (malformed) => {
  const { queue, first } = setup();
  const [id] = queue.enqueue(first, [submission(first)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  if (malformed) emit("slopfab-preview", { jobId: id, step: 1, width: 2, height: 2, fps: 4, frames: [] });
  await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Stopped" });
  await expect(queue.waitFor(id, new AbortController().signal)).resolves.toMatchObject({ status: "cancelled" });
  expect(saveGenerationPreview).not.toHaveBeenCalled();
  expect(first.getSnapshot().config.generationJobs[0].outputRelativePath).toBeFalsy();
});

it("keeps the prior Take when saving a cancelled preview fails", async () => {
  const { queue, first } = setup();
  const source = submission(first);
  first.update(config => completeSceneGeneration(config, source.job.id, {
    id: "original", createdAt: config.createdAt, scene: sceneInput(source.job), latentRelativePath: "latents/original.safetensors",
    media: { id: `asset-${source.job.id}`, kind: "generated", mimeType: "video/mp4", name: source.job.title, relativePath: "media/original.mp4", createdAt: config.createdAt },
  }));
  const [id] = queue.enqueue(first, [submission(first)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  emit("slopfab-preview", { jobId: id, step: 1, width: 2, height: 2, fps: 4, frames: ["jpeg"] });
  vi.mocked(saveGenerationPreview).mockRejectedValueOnce(new Error("Disk full"));
  await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Stopped" });
  await expect(queue.waitFor(id, new AbortController().signal)).resolves.toMatchObject({ status: "cancelled", detail: expect.stringContaining("Disk full") });
  expect(first.getSnapshot().config.generationJobs[0]).toMatchObject({ outputRelativePath: "media/original.mp4", latentRelativePath: "latents/original.safetensors" });
  expect(first.getSnapshot().config.generationJobs[0].generationHistory!.versions).toHaveLength(1);
});

it("retries project persistence for a saved cancelled preview without encoding it again", async () => {
  const { queue, first, saved } = setup();
  const [id] = queue.enqueue(first, [submission(first)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  emit("slopfab-preview", { jobId: id, step: 1, width: 2, height: 2, fps: 4, frames: ["jpeg"] });
  await queue.cancel(id);
  saved.mockRejectedValueOnce(new Error("Project save failed"));
  emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Stopped" });
  await expect(queue.waitFor(id, new AbortController().signal)).resolves.toMatchObject({ status: "cancelled", needsSave: true });
  await queue.retrySave(id);
  expect(queue.getSnapshot()[0]).toMatchObject({ status: "cancelled", needsSave: false, error: null });
  expect(saveGenerationPreview).toHaveBeenCalledOnce();
  expect(first.getSnapshot().config.generationJobs[0].generationHistory!.versions).toHaveLength(1);
});

it.each(AUDIO_ACTIONS)("saves $label as a new Take with the selected generator", async action => {
  const { queue, first } = setup();
  const job = first.getSnapshot().config.generationJobs[0];
  const path = "latents/source.safetensors";
  first.update(config => completeSceneGeneration(config, job.id, { id: "original", scene: sceneInput(job), createdAt: config.createdAt,
    latentRelativePath: path, generatorName: "Original", generationSnapshot: JSON.stringify({seed: 42}),
    media: { id: "asset-" + job.id, kind: "generated", mimeType: "video/mp4", name: job.title, relativePath: "media/original.mp4",
      createdAt: config.createdAt, width: 736, height: 416, durationMs: 5167,
      sceneSegments: [{ sceneId: job.id, startFrame: 0, frameCount: 124, latentRelativePath: path }] } }));
  const config = first.getSnapshot().config;
  const template = { ...createGeneratorTemplate("Selected H3"), paths: { ...EMPTY_ENGINE_SETTINGS, transformer: "active.safetensors" } };
  const submission = sceneAudioSubmission(config.generationJobs[0], config, "C:/project", action, template);
  vi.mocked(resolveSlopfabPlan).mockResolvedValueOnce({ ...plan, alignedFrames: 124 } as Awaited<ReturnType<typeof resolveSlopfabPlan>>);
  const [id] = queue.enqueue(first, [submission]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const [sent, captured] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
  expect(captured.providerSettings.slopfab.options.transformer).toBe("active.safetensors");
  expect(sent.audioUpscaleSource).toEqual({ path, regenerate: action.regenerate });
  expect(sent.audioRefineSteps).toBe(action.steps);
  expect(sent.latentUpscaleSource).toBeUndefined();
  expect(sent.seed).toBeGreaterThanOrEqual(0);
  if (!action.regenerate) expect(sent.seed).toBe(42);
  await finish(queue, id);
  const result = parseProjectConfig(first.getSnapshot().config).generationJobs[0];
  const history = result.generationHistory!;
  expect(history.versions).toHaveLength(2);
  expect(history.versions[0].latentRelativePath).toBe(path);
  expect(history.selectedId).toBe(id);
  expect(history.versions[1]).toMatchObject({ generatorName: template.name,
    audioEdit: { seed: sent.seed, steps: action.steps, regenerate: action.regenerate, generatorTemplateId: template.id } });
  expect(history.versions[1].upscaleFactor).toBeUndefined();
  expect(result.latentRelativePath).toBe("latents/" + id + ".safetensors");
  expect(history.versions[1].media.sceneSegments![0].latentRelativePath).toBe(result.latentRelativePath);
});

it("upscales selected Takes repeatedly without diffusion, preserving source lineage and joined scene ranges", async () => {
  const { queue, first } = setup();
  const job = first.getSnapshot().config.generationJobs[0];
  const original = "latents/original.safetensors";
  const segments = [{ sceneId: job.id, startFrame: 0, frameCount: 124, latentRelativePath: original }];
  first.update(config => completeSceneGeneration(config, job.id, { id: "original", createdAt: config.createdAt, scene: sceneInput(job), generationSnapshot: "original settings", latentRelativePath: original,
    media: { id: `asset-${job.id}`, kind: "generated", mimeType: "video/mp4", name: job.title, relativePath: "media/original.mp4", width: 736, height: 416, durationMs: 124 / 24 * 1000, sceneSegments: segments, createdAt: config.createdAt } }));
  const template = loadGeneratorTemplateSettings().templates[0];
  let expectedSource = original;
  for (const scale of [1.5, 2, 4]) {
    const config = first.getSnapshot().config;
    const item = sceneUpscaleSubmission(config.generationJobs[0], config, scale, template);
    const [id] = queue.enqueue(first, [item]);
    item.request.latentUpscaleSource!.path = "edited-after-queue";
    await waitFor(() => expect(queue.getSnapshot().find(work => work.id === id)?.status).toBe("generating"));
    const sent = vi.mocked(enqueueSlopfabGeneration).mock.calls.at(-1)![0];
    expect(sent.latentUpscaleSource).toEqual({ path: expectedSource, scale });
    expect(sent.prompt).toBe(""); expect(sent.referencePaths).toEqual([]);
    expect(sent.singleShot).toBeUndefined(); expect(sent.previousSceneId).toBeUndefined();
    await finish(queue, id);
    const result = first.getSnapshot().config.generationJobs[0];
    const take = result.generationHistory!.versions.at(-1)!;
    expect(result.latentRelativePath).toBe(original);
    expect(result.generationSnapshot).toBe("original settings");
    expect(take.originalLatentRelativePath).toBe(original);
    expect(take.media.sceneSegments).toEqual(segments);
    expect(take.upscaleFactor).toBe(scale);
    expectedSource = take.latentRelativePath!;
  }
  expect(vi.mocked(saveGeneratedScene).mock.calls.every(([options]) => !options.outputSize)).toBe(true);
});

it.each(["failed", "cancelled"])("keeps the original Take usable when upscaling is %s", async state => {
  const { queue, first } = setup();
  const job = first.getSnapshot().config.generationJobs[0];
  first.update(config => completeSceneGeneration(config, job.id, { id: "original", createdAt: config.createdAt, scene: sceneInput(job), latentRelativePath: "latents/original.safetensors",
    media: { id: `asset-${job.id}`, kind: "generated", mimeType: "video/mp4", name: job.title, relativePath: "media/original.mp4", createdAt: config.createdAt } }));
  const config = first.getSnapshot().config;
  const [id] = queue.enqueue(first, [sceneUpscaleSubmission(config.generationJobs[0], config, 2, loadGeneratorTemplateSettings().templates[0])]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  if (state === "cancelled") await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state, detail: state });
  await waitFor(() => expect(queue.getSnapshot()[0].status).toBe(state));
  expect(first.getSnapshot().config.generationJobs[0]).toMatchObject({ status: "completed", outputRelativePath: "media/original.mp4", latentRelativePath: "latents/original.safetensors" });
  expect(first.getSnapshot().config.generationJobs[0].generationHistory!.versions).toHaveLength(1);
});

it.each([["yue2", "ace_music_v1_flash", "midpoint"], ["ace_music_v1_flash", "yue2", "dpmpp_2m"]])(
  "queues %s composition and %s rendering as one job", async (composer, renderer, flow) => {
    const { queue, first } = setup();
    const templates = musicTemplates().map(template => ({ ...template, name: "Studio " + template.name, sources: {},
      paths: { ...template.paths, transformer: `C:/weights/${template.modelType}.safetensors` } }));
    saveGeneratorTemplateSettings({ templates, defaultTemplateId: composer });
    const song = { ...newSong(composer), style: "Folk", rendererId: renderer, steps: 12, seed: 33 };
    song.settings.flow_sampler = "default";
    first.update(config => ({ ...config, musicSongs: [song] }));
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/song.wav", durationMs: 30000 });
    queue.enqueueMusic(first, song.id, templates.find(item => item.id === composer)!);
    saveGeneratorTemplateSettings({ templates: templates.map(item => ({ ...item, name: "Renamed " + item.name })), defaultTemplateId: renderer });
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(config.providerSettings.slopfab.options).toMatchObject({ modelType: composer, transformer: `C:/weights/${composer}.safetensors`,
      musicRenderer: renderer, musicRendererTransformer: `C:/weights/${renderer}.safetensors` });
    expect(request).toMatchObject({ music: { flow_sampler: flow }, steps: 12, seed: 33 });
    const beforeLoading = queue.getSnapshot()[0].progress;
    emit("slopfab-progress", { jobId: request.jobId, stage: "musicCompose", step: 0, totalSteps: 10 });
    expect(queue.getSnapshot()[0].progress).toBe(beforeLoading);
    emit("slopfab-progress", { jobId: request.jobId, stage: "musicCompose", step: 10, totalSteps: 10 });
    expect(queue.getSnapshot()[0]).toMatchObject({ detail: "Composing music (1 of 2)", progress: 0.5 });
    emit("slopfab-progress", { jobId: request.jobId, stage: "musicRender", step: 1, totalSteps: 12 });
    expect(queue.getSnapshot()[0].detail).toBe("Rendering music (2 of 2)");
    expect(queue.getSnapshot()[0].progress).toBeGreaterThan(0.5);
    await finish(queue, queue.getSnapshot()[0].id);
    expect(first.getSnapshot().config.musicSongs![0].generation).toMatchObject({ generatorId: composer, rendererId: renderer,
      composerName: templates.find(item => item.id === composer)!.name, rendererName: templates.find(item => item.id === renderer)!.name, steps: 12, seed: 33 });
    expect(first.getSnapshot().config.providerSettings.slopfab?.options.musicRendererTransformer).toBeUndefined();
  });

it.each(["yue2", "ace_music_v1_flash"])("preserves the original %s recipe and queues a fresh ending as a variation", async generatorId => {
  const { first, queue } = setup();
  const template = musicTemplates().find(item => item.id === generatorId)!;
  const draft = { ...newSong(generatorId), style: "Folk", seed: 27 };
  const generation = { generatorId, settings: draft.settings, style: draft.style, seed: 27, steps: 7, abc: "K:C\nC4|" };
  const song = { ...draft, generation, status: "completed" as const, assetId: "music-source" };
  first.update(config => ({ ...config, musicSongs: [song] }));
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/edited.wav", durationMs: 30000 });
  const id = queue.enqueueMusic(first, song.id, template, 1, undefined, 12.25);
  expect(id).not.toBe(song.id);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const [request] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
  const musicRetake = { sourceId: song.assetId, sourceSeed: 27, at: 12.25 };
  expect(request).toMatchObject({ prompt: "Folk", steps: 7, music: { abc: "" }, musicRetake });
  expect(request.seed).not.toBe(27);
  await finish(queue, request.jobId, generation.abc);
  expect(invoke).toHaveBeenCalledWith("save_generated_music", expect.objectContaining({ musicRetake }));
  const songs = first.getSnapshot().config.musicSongs!;
  expect(songs[0]).toEqual(song);
  expect(songs[1]).toMatchObject({ id, assetId: request.jobId, status: "completed", generation: { seed: request.seed, steps: 7 } });
});

describe("Lipsync", () => {
  const fullDuration = 187.25;
  beforeEach(() => {
    saveLocalOtherWeightPaths(Object.fromEntries(OTHER_WEIGHT_TEMPLATES.filter(t => t.id === "htdemucs" || t.id === "whisper")
      .map(t => [t.files[0].url, "D:/my weights/" + t.id])));
    vi.stubGlobal("OfflineAudioContext", class {
      constructor(_channels: number, _frames: number, readonly sampleRate: number) {}
      async decodeAudioData() {
        const channel = new Float32Array(this.sampleRate * fullDuration);
        channel[0] = 0.125;
        channel.set([0.25, 0.5], this.sampleRate);
        channel[channel.length - 1] = -0.5;
        return { sampleRate: this.sampleRate, numberOfChannels: 1, length: channel.length, duration: fullDuration, getChannelData: () => channel };
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { kind: "audio", startSeconds: 0, durationSeconds: 15, expected: fullDuration },
    { kind: "audio", startSeconds: 1, durationSeconds: 2, expected: fullDuration },
    { kind: "video", startSeconds: 1, durationSeconds: 2, expected: 2 },
  ] as const)("saves $expected seconds of Lipsync for a $durationSeconds second $kind selection", async ({ kind, startSeconds, durationSeconds, expected }) => {
    const { queue, first, saved } = setup();
    const range = { startSeconds, durationSeconds };
    const source = { id: "original", name: "Original", description: "", intendedUse: [], createdAt: new Date().toISOString(), kind,
      ...(kind === "video" ? { sourcePath: "D:/movie.mp4", video: { ...range, includeAudio: false } }
        : { relativePath: "media/generated/song.wav", audio: range }) };
    first.update(current => ({ ...current, references: [source] }));
    const lipsync = { durationSeconds: expected, text: "Hello", language: "en", cues: [{ startSeconds: expected - 0.5, endSeconds: expected, text: "Hello" }] };
    vi.mocked(invoke).mockImplementation(async (command, bytes, options) => {
      if (command === (kind === "video" ? "read_external_media_file" : "read_project_file")) return new ArrayBuffer(16);
      if (command !== "generate_lipsync") return;
      const samples = new Float32Array((bytes as Uint8Array).buffer);
      expect(samples.length).toBe(44100 * 2 * expected);
      if (kind === "audio") {
        expect([...samples.slice(0, 2)]).toEqual([0.125, 0.125]);
        expect([...samples.slice(-2)]).toEqual([-0.5, -0.5]);
      } else {
        expect([...samples.slice(0, 4)]).toEqual([0.25, 0.25, 0.5, 0.5]);
      }
      expect(options?.headers).toMatchObject({ "x-generated-job": id, "x-demucs": encodeURIComponent("D:/my weights/htdemucs"),
        "x-whisper": encodeURIComponent("D:/my weights/whisper") });
      return { relativePath: "references/" + id + ".wav", lipsync };
    });
    const id = queue.enqueueLipsync(first, source.id);
    expect(() => queue.enqueueLipsync(first, source.id)).toThrow(/already queued/);
    await waitFor(() => expect(queue.getSnapshot()[0]).toMatchObject({ status: "completed", kind: "lipsync", sceneId: id }));
    const config = parseProjectConfig(first.getSnapshot().config);
    expect(config.references).toHaveLength(2);
    expect(config.references[0]).toMatchObject({ id, name: "Original Lipsync", kind: "lipsync", lipsync, relativePath: "references/" + id + ".wav" });
    expect(config.references[1]).toMatchObject(source);
    expect(saved.mock.calls.at(-1)?.[0].config.references[0].id).toBe(id);
    expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
  });

  it.each(["cancel", "fail"])("does not leave an empty reference on %s", async outcome => {
    const { queue, first } = setup();
    first.update(current => ({ ...current, references: [{ id: "voice", name: "V", kind: "audio", description: "",
      intendedUse: [], createdAt: current.createdAt, sourcePath: "D:/voice.wav" }] }));
    let reject!: (reason: Error) => void;
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "read_external_media_file") return new ArrayBuffer(16);
      if (command === "generate_lipsync") return new Promise((_, no) => { reject = no; });
    });
    const id = queue.enqueueLipsync(first, "voice");
    await waitFor(() => expect(reject).toBeDefined());
    emit("progress-" + id, 0.7);
    expect(queue.getSnapshot()[0].detail).toContain("Whisper");
    if (outcome === "cancel") {
      await queue.cancel(id);
      expect((await import("@tauri-apps/api/event")).emit).toHaveBeenCalledWith("cancel-" + id);
    }
    reject(new Error("No speech"));
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe(outcome === "cancel" ? "cancelled" : "failed"));
    expect(first.getSnapshot().config.references.map(ref => ref.id)).toEqual(["voice"]);
  });
});

describe("song import", () => {
  const file = { arrayBuffer: async () => new ArrayBuffer(16) } as File;
  beforeEach(() => {
    saveLocalOtherWeightPaths(Object.fromEntries(SHEETSAGE.files.map(file => [file.url, "D:/weights/" + file.id])));
    vi.stubGlobal("OfflineAudioContext", class {
      async decodeAudioData() {
        return { numberOfChannels: 2, length: 2,
          getChannelData: (channel: number) => Float32Array.of(channel, channel + 0.25) };
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("uses local transcription, saves a playable song and reuses the score without a composer pass", async () => {
    const { queue, first } = setup();
    const song = { ...newSong(), title: "Recorded", style: "Soft jazz" };
    const abc = "X:1\nK:C\nCDEF|";
    vi.mocked(invoke).mockImplementation(async (command, bytes, options) => {
      if (command !== "import_song") return;
      expect([...new Float32Array((bytes as Uint8Array).buffer)]).toEqual([0, 1, 0.25, 1.25]);
      expect(options?.headers).toMatchObject({ "x-channels": "2", "x-generated-folder": encodeURIComponent("C:/First") });
      return { relativePath: "media/generated/imported.wav", durationMs: 20010, abc };
    });
    queue.enqueueSongImport(first, song, file);
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("completed"));
    const config = parseProjectConfig(first.getSnapshot().config);
    expect(config.musicSongs![0]).toMatchObject({ status: "completed", assetId: config.assets[0].id, settings: { abc, duration: 20 } });
    expect(config.assets[0]).toMatchObject({ name: "Recorded", kind: "audio", mimeType: "audio/wav", durationMs: 20010 });
    expect(config.musicSongs![0].generation).toBeFalsy();
    expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
    const template = musicTemplates().find(item => item.modelType === "yue2")!;
    template.paths.transformer = "C:/weights/composer.safetensors"; template.sources = {};
    const draftId = queue.enqueueMusic(first, song.id, template);
    expect(draftId).not.toBe(song.id);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].music?.abc).toBe(abc);
    expect(first.getSnapshot().config.musicSongs![0].assetId).toBe(config.assets[0].id);
  });

  it("cancels transcription and removes the pending song", async () => {
    const { queue, first } = setup();
    let reject!: (reason: Error) => void;
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "import_song") return new Promise((_, no) => { reject = no; });
    });
    queue.enqueueSongImport(first, newSong(), file);
    const id = queue.getSnapshot()[0].id;
    await waitFor(() => expect(reject).toBeDefined());
    emit("progress-" + id, 0.5);
    expect(queue.getSnapshot()[0].progress).toBeCloseTo(0.5);
    await queue.cancel(id);
    const events = await import("@tauri-apps/api/event");
    expect(events.emit).toHaveBeenCalledWith("cancel-" + id);
    reject(new Error("cancelled"));
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("cancelled"));
    expect(first.getSnapshot().config.musicSongs).toEqual([]);
    expect(first.getSnapshot().config.assets).toEqual([]);
    expect(handlers.has("progress-" + id)).toBe(false);
  });
});

it.each(["yue2", "ace_music_v1_flash"])("composes only ABC with %s and reuses it on Generate", async model => {
  const { queue, first, saved } = setup();
  const song = { ...newSong(model), style: "Soft jazz", rendererId: "unavailable" };
  song.settings.abc = "K:C\nCDEF|";
  first.update(config => ({ ...config, musicSongs: [song] }));
  const template = musicTemplates().find(item => item.modelType === model)!;
  template.paths.transformer = "C:/weights/composer.safetensors"; template.sources = {};
  expect(queue.enqueueMusicAbc(first, song.id, template)).toBe(song.id);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
  expect(request).toMatchObject({ musicAbcOnly: true, music: { abc: "", planning: "full" } });
  expect(config.providerSettings.slopfab?.options.musicRenderer).toBeUndefined();
  expect(first.getSnapshot().config.musicSongs![0].settings.abc).toBe(song.settings.abc);
  const beforeLoading = queue.getSnapshot()[0].progress;
  emit("slopfab-progress", { jobId: request.jobId, stage: "musicAbc", step: 0, totalSteps: 30 });
  expect(queue.getSnapshot()[0].progress).toBe(beforeLoading);
  emit("slopfab-progress", { jobId: request.jobId, stage: "musicAbc", step: 10, totalSteps: 30 });
  expect(queue.getSnapshot()[0].detail).toBe("Generating ABC");
  const abc = "X:1\nK:D\nDEFG|";
  emit("slopfab-job", { jobId: request.jobId, state: "abcReady", output: { musicAbc: abc } });
  await waitFor(() => expect(queue.getSnapshot()[0].detail).toBe("ABC saved"));
  expect(saved).toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith("save_generated_music", expect.anything());
  expect(releaseRendered).not.toHaveBeenCalled();
  const draft = first.getSnapshot().config.musicSongs![0];
  expect(draft).toMatchObject({ status: "draft", rendererId: song.rendererId, settings: { abc } });
  expect(draft.assetId).toBeFalsy();
  expect(draft.generation).toBeFalsy();
  expect(first.getSnapshot().config.assets).toHaveLength(0);
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/song.wav", durationMs: 30000 });
  queue.enqueueMusic(first, song.id, template, 1, template.id);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
  const rendered = vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0];
  expect(rendered.musicAbcOnly).toBeUndefined();
  expect(rendered.music?.abc).toBe(abc);
  await finish(queue, rendered.jobId);
  expect(first.getSnapshot().config.musicSongs![0].generation?.settings.abc).toBe(abc);
});

it("retains a rendered score across variations and an explicitly cancelled ABC replacement", async () => {
  const { queue, first } = setup();
  const song = { ...newSong(), style: "Piano", status: "completed" as const, assetId: "audio" };
  const abc = "X:1\nK:C\nCDEF|";
  song.generation = { generatorId: song.generatorId, style: song.style, settings: song.settings, steps: 6, seed: 1, abc };
  first.update(config => ({ ...config, musicSongs: [song] }));
  const template = musicTemplates()[0];
  template.paths.transformer = "C:/weights/composer.safetensors"; template.sources = {};
  const variation = queue.enqueueMusicAbc(first, song.id, template);
  expect(variation).not.toBe(song.id);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const id = queue.getSnapshot()[0].id;
  await queue.cancel(id);
  emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Cancelled" });
  await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("cancelled"));
  expect(first.getSnapshot().config.musicSongs![0]).toEqual(song);
  expect(first.getSnapshot().config.musicSongs![1].settings.abc).toBe(abc);
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/song.wav", durationMs: 30000 });
  queue.enqueueMusic(first, song.id, template);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
  const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0];
  expect(request.music?.abc).toBe(abc);
  await finish(queue, request.jobId);
});

it("queues an immutable music request and saves its audio into timeline media", async () => {
  const { queue, first, saved } = setup();
  const song = { ...newSong(), title: "Evening", style: "Soft jazz", seed: 42 };
  first.update((config) => ({ ...config, musicSongs: [song] }));
  const template = musicTemplates()[0];
  template.paths.transformer = "C:/weights/yue2.safetensors";
  template.sources = {};
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/song.wav", durationMs: 30000 });
  queue.enqueueMusic(first, song.id, template);
  queue.enqueueMusic(first, song.id, template);
  first.update((config) => ({ ...config, musicSongs: config.musicSongs!.map((item) => ({ ...item, style: "Changed later" })) }));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
  expect(request).toMatchObject({ prompt: "Soft jazz", seed: 42, steps: 6, music: { duration: 30, flow_sampler: "dpmpp_2m" }, referencePaths: [] });
  expect(request).not.toHaveProperty("saveLatentsPath");
  const id = queue.getSnapshot()[0].id;
  await finish(queue, id);
  expect(invoke).toHaveBeenCalledWith("save_generated_music", { folderPath: first.record.folderPath, jobId: id });
  expect(first.getSnapshot().config.musicSongs![0]).toMatchObject({ status: "completed", assetId: id, style: "Changed later",
    generation: { style: "Soft jazz", seed: 42, steps: 6, generatorId: template.id, composerName: template.name, rendererName: template.name, settings: { lyrics: "", duration: 30, flow_sampler: "dpmpp_2m" } } });
  expect(first.getSnapshot().config.assets).toContainEqual(expect.objectContaining({ id, kind: "audio", name: "Evening", relativePath: "media/generated/song.wav", durationMs: 30000 }));
  expect(saved).toHaveBeenCalled();
  expect(releaseRendered).toHaveBeenCalledWith(id);
  expect(saveGeneratedScene).not.toHaveBeenCalled();
});

it.each(["draft", "completed"] as const)("queues distinct music variations from a %s and saves each result", async (status) => {
  const { queue, first } = setup();
  const source = { ...newSong("yue2", 24, "jazz"), title: "Evening", style: "Soft jazz", seed: Number.MAX_SAFE_INTEGER,
    status, assetId: status === "completed" ? "original" : null };
  source.settings.lyrics = "[Verse]\nGood evening";
  const existing = { ...newSong(), title: "Evening (2)" };
  first.update((config) => ({ ...config, musicSongs: [source, existing] }));
  const template = musicTemplates()[0];
  template.paths.transformer = "C:/weights/yue2.safetensors"; template.sources = {};
  vi.mocked(invoke).mockImplementation(async (_command, args) => ({ relativePath: `media/generated/${(args as { jobId: string }).jobId}.wav`, durationMs: 30000 }));
  const selectedId = queue.enqueueMusic(first, source.id, template, 3);
  const items = [...queue.getSnapshot()];
  expect(items).toHaveLength(3);
  expect(selectedId).toBe(items[0].sceneId);
  expect(new Set(items.map((item) => item.sceneId)).size).toBe(3);
  expect(items.map((item) => item.settings!.seed)).toEqual([Number.MAX_SAFE_INTEGER, 0, 1]);
  const songs = first.getSnapshot().config.musicSongs!;
  expect(songs).toHaveLength(status === "draft" ? 4 : 5);
  expect(items.map((item) => item.title)).toEqual(status === "draft" ? ["Evening", "Evening (3)", "Evening (4)"] : ["Evening (3)", "Evening (4)", "Evening (5)"]);
  for (const item of items) {
    expect(songs.find((song) => song.id === item.sceneId)).toMatchObject({ folderId: "jazz", style: source.style, settings: source.settings, steps: 24, assetId: null });
  }
  // Re-submitting a queued variation must not create a second batch.
  queue.enqueueMusic(first, selectedId, template, 3);
  expect(queue.getSnapshot()).toHaveLength(3);
  first.update((config) => ({ ...config, musicSongs: config.musicSongs!.map((song) => song.id === selectedId ? { ...song, style: "Edited later" } : song) }));
  for (let index = 0; index < items.length; index++) {
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[index][0]).toMatchObject({ prompt: "Soft jazz", steps: 24, seed: items[index].settings!.seed, music: source.settings });
    const abc = "K:C\nCDEF|";
    await finish(queue, items[index].id, abc);
    expect(first.getSnapshot().config.musicSongs!.find((song) => song.id === items[index].sceneId)).toMatchObject({ status: "completed", assetId: items[index].id,
      generation: { abc, seed: items[index].settings!.seed, style: "Soft jazz", settings: source.settings } });
  }
  expect(first.getSnapshot().config.assets).toHaveLength(3);
  if (status === "completed") expect(first.getSnapshot().config.musicSongs![0]).toEqual(source);
});

it.each([0, -1, 1.5, 101, NaN, Infinity])("rejects invalid music batch count %s without creating drafts or work", (count) => {
  const { queue, first } = setup();
  const song = { ...newSong(), style: "Jazz" };
  first.update((config) => ({ ...config, musicSongs: [song] }));
  expect(() => queue.enqueueMusic(first, song.id, musicTemplates()[0], count)).toThrow("Count must be a whole number");
  expect(first.getSnapshot().config.musicSongs).toEqual([song]);
  expect(queue.getSnapshot()).toHaveLength(0);
});

it.each(["yue2", "minimax_music3", "ace_music_v1_flash"])("records the actual flow sampler sent for %s", async modelType => {
  const { queue, first } = setup();
  const song = { ...newSong(), style: "Jazz", steps: 32 };
  song.settings.flow_sampler = "midpoint";
  first.update(config => ({ ...config, musicSongs: [song] }));
  const template = musicTemplates().find(template => template.modelType === modelType)!;
  template.sources = {};
  template.paths.transformer = "C:/weights/music.safetensors";
  if (modelType === "minimax_music3") {
    template.paths.textEncoder = "C:/weights/text.safetensors";
    template.paths.audioVae = "C:/weights/vae.safetensors";
  }
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/song.wav", durationMs: 30000 });
  queue.enqueueMusic(first, song.id, template);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const expected = modelType === "minimax_music3" ? "default" : "midpoint";
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0]).toMatchObject({ steps: 32, music: { flow_sampler: expected } });
  await finish(queue, queue.getSnapshot()[0].id);
  expect(first.getSnapshot().config.musicSongs![0].generation?.settings.flow_sampler).toBe(expected);
});

it("cancels a queued song without altering another song", async () => {
  const { queue, first } = setup();
  const songs = [newSong(), newSong()].map((song) => ({ ...song, style: "Jazz" }));
  first.update((config) => ({ ...config, musicSongs: songs }));
  for (const song of songs) queue.enqueueMusic(first, song.id, musicTemplates()[0]);
  const id = queue.getSnapshot()[1].id;
  await queue.cancel(id);
  expect(first.getSnapshot().config.musicSongs![1].status).toBe("cancelled");
  expect(first.getSnapshot().config.musicSongs![0].status).not.toBe("cancelled");
});

it("returns the actual new song and asset to the agent when generating from completed music", async () => {
  const { queue, first } = setup();
  const song = { ...newSong(), style: "Jazz", status: "completed" as const, assetId: "original" };
  first.update((config) => ({ ...config, musicSongs: [song] }));
  const template = musicTemplates()[0]; template.paths.transformer = "C:/weights/yue2.safetensors"; template.sources = {};
  const renderer = musicTemplates()[2];
  renderer.paths.transformer = "C:/weights/ace.safetensors"; renderer.sources = {};
  saveGeneratorTemplateSettings({ templates: [template, renderer], defaultTemplateId: template.id });
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/agent.wav", durationMs: 30000 });
  const pending = generateAgentMusic(queue, first, { op: "music.generate", song: song.id, template: template.id, renderer: renderer.id }, new AbortController().signal, vi.fn());
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const work = queue.getSnapshot()[0];
  await finish(queue, work.id);
  await expect(pending).resolves.toMatchObject({ song: work.sceneId, sourceSong: song.id, status: "completed", assetId: work.id, outputRelativePath: "media/generated/agent.wav" });
  expect(work.sceneId).not.toBe(song.id);
  expect(first.getSnapshot().config.musicSongs![0]).toEqual(song);
  expect(first.getSnapshot().config.musicSongs![1].generation?.rendererId).toBe(renderer.id);
});

it("rejects duplicate active agent music jobs and cancels only the submitted song", async () => {
  const { queue, first } = setup();
  const song = { ...newSong(), style: "Jazz" };
  first.update((config) => ({ ...config, musicSongs: [song] }));
  const template = musicTemplates()[0]; template.paths.transformer = "C:/weights/yue2.safetensors"; template.sources = {};
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id });
  const controller = new AbortController();
  const command = { op: "music.generate" as const, song: song.id, template: template.id };
  const pending = generateAgentMusic(queue, first, command, controller.signal, vi.fn());
  const stopped = expect(pending).rejects.toThrow();
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  await expect(generateAgentMusic(queue, first, command, new AbortController().signal, vi.fn())).rejects.toThrow("already");
  controller.abort(); await stopped;
  await waitFor(() => expect(cancelSlopfabGeneration).toHaveBeenCalledWith(queue.getSnapshot()[0].id));
  expect(queue.getSnapshot()).toHaveLength(1);
});

it.each(["completed", "failed"])("generates a separate song from existing audio and preserves the original when %s", async (outcome) => {
  const { queue, first } = setup();
  const original = { ...newSong("yue2", 24, "jazz"), title: "Evening", style: "Soft jazz", seed: 42,
    status: "completed" as const, assetId: "original-audio", settings: { ...newSong().settings, lyrics: "[Verse]\nGood evening" } };
  const originalAsset = { id: "original-audio", kind: "audio" as const, name: "Evening", relativePath: "media/original.wav", durationMs: 30000, mimeType: "audio/wav", createdAt: original.createdAt };
  first.update((config) => ({ ...config, musicFolders: [{ id: "jazz", name: "Jazz" }], musicSongs: [original], assets: [originalAsset] }));
  const template = musicTemplates()[0];
  template.paths.transformer = "C:/weights/yue2.safetensors"; template.sources = {};
  vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/variation.wav", durationMs: 30000 });
  const songId = queue.enqueueMusic(first, original.id, template);
  expect(songId).not.toBe(original.id);
  expect(first.getSnapshot().config.musicSongs).toHaveLength(2);
  expect(first.getSnapshot().config.musicSongs![1]).toMatchObject({ id: songId, title: "Evening (2)", folderId: "jazz", settings: original.settings, seed: 42, steps: 24, assetId: null });
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const work = queue.getSnapshot()[0];
  expect(work.sceneId).toBe(songId);
  if (outcome === "completed") {
    await finish(queue, work.id);
    expect(first.getSnapshot().config.musicSongs![1]).toMatchObject({ status: "completed", assetId: work.id });
    expect(first.getSnapshot().config.assets).toHaveLength(2);
  } else {
    emit("slopfab-job", { jobId: work.id, state: "failed", detail: "Generation failed" });
    await waitFor(() => expect(first.getSnapshot().config.musicSongs![1].status).toBe("failed"));
  }
  expect(first.getSnapshot().config.musicSongs![0]).toEqual(original);
  expect(first.getSnapshot().config.assets).toContainEqual(originalAsset);
});

it("releases submitted snapshots after each generation while keeping completed results available", async () => {
  const { queue, first } = setup();
  const pending = (queue as unknown as { work: Map<string, unknown> }).work;
  for (let index = 0; index < 3; index++) {
    const [id] = queue.enqueue(first, [submission(first)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
    await finish(queue, id);
    await waitFor(() => expect(pending.size).toBe(0));
    const progress = vi.fn();
    await expect(queue.waitFor(id, new AbortController().signal, progress)).resolves.toMatchObject({ id, status: "completed" });
    expect(progress).toHaveBeenCalledOnce();
  }
  expect(queue.getSnapshot()).toHaveLength(3);
  const id = queue.getSnapshot()[0].id;
  vi.mocked(releaseRendered).mockClear();
  emit("slopfab-job", { jobId: id, state: "framesReady", detail: "Late result" });
  expect(releaseRendered).toHaveBeenCalledWith(id);
  expect(saveGeneratedScene).toHaveBeenCalledTimes(3);
});

it("resolves queued Long Shot dependencies after encoding and extends the joined archive", async () => {
  const { queue, first } = setup();
  first.update((config) => ({ ...config, generationJobs: Array.from({ length: 5 }, (_, i) => ({ ...config.generationJobs[0], id: String(i + 1), sceneType: "long-shot" as const })) }));
  vi.mocked(resolveSlopfabPlan).mockImplementation(async (request) => ({ ...plan, alignedFrames: request.latentBridge
    ? request.latentBridge.leftFrames! + bridgeGapFrames(request.frames) + request.latentBridge.rightFrames! : 124 }) as Awaited<ReturnType<typeof resolveSlopfabPlan>>);
  const config = first.getSnapshot().config;
  const submissions = [0, 2, 1, 4, 3].map((i) => ({ job: config.generationJobs[i], snapshot: "queued",
    request: sceneGenerationRequest(config.generationJobs[i], config, first.record.folderPath, 8) }));
  const ids = queue.enqueue(first, submissions);
  // Later UI edits must not change the queued margin.
  first.update((current) => ({ ...current, generationJobs: current.generationJobs.map((job) => job.id === "2" ? { ...job, bridgeLeftMargin: 34 } : job) }));
  for (let index = 0; index < ids.length; index++) {
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
    await finish(queue, ids[index]);
  }
  const requests = vi.mocked(enqueueSlopfabGeneration).mock.calls.map(([request]) => request);
  expect(requests[2].latentBridge).toMatchObject({ leftRelativePath: `latents/${ids[0]}.safetensors`, rightRelativePath: `latents/${ids[1]}.safetensors`, leftFrames: 124, rightFrames: 124, leftMarginFrames: 17 });
  const bridgeGap = bridgeGapFrames(requests[2].frames);
  expect(requests[4].latentBridge).toMatchObject({ leftRelativePath: `latents/${ids[2]}.safetensors`, rightRelativePath: `latents/${ids[3]}.safetensors`, leftFrames: 248 + bridgeGap });
  const saved = parseProjectConfig(JSON.parse(JSON.stringify(first.getSnapshot().config)));
  expect(saved.assets.find((asset) => asset.id === "asset-4")?.sceneSegments?.map((part) => part.sceneId)).toEqual(["1", "2", "3", "4", "5"]);
  expect(saved.assets.find((asset) => asset.id === "asset-3")?.sceneSegments).toHaveLength(1);
  expect(JSON.parse(saved.generationJobs[1].generationSnapshot!).latentBridge.leftMarginFrames).toBe(17);
});

it.each([false, true])("chains Single Shots with persistent context %s while capturing prompts and joined scene ranges", async (context) => {
  const { queue, first } = setup();
  first.update((config) => ({ ...config, generationJobs: ["a", "b", "c"].map((id, index) => ({ ...config.generationJobs[0], id,
    sceneType: index === 0 ? "prompt" as const : "single-shot" as const, endingPrompt: `Ending ${id}`, continuationSceneId: index ? ["a", "b"][index - 1] : null,
    contextSceneId: context && index ? "a" : null })) }));
  vi.mocked(resolveSlopfabPlan).mockImplementation(async (request) => {
    const live = first.getSnapshot().config;
    const source = live.generationJobs.find((job) => job.latentRelativePath === request.continuationRelativePath);
    const tail = live.assets.find((asset) => asset.id === `asset-${source?.id}`)?.sceneSegments?.at(-1);
    return { ...plan, alignedFrames: request.continuationRelativePath ? tail!.startFrame + tail!.frameCount + Math.ceil(request.frames / 17) * 17 : 158 } as Awaited<ReturnType<typeof resolveSlopfabPlan>>;
  });
  const config = first.getSnapshot().config;
  const submissions = config.generationJobs.map((job) => {
    const request = sceneGenerationRequest(job, config, first.record.folderPath, 8);
    return { job, request, snapshot: sceneGenerationSnapshot(job, request) };
  });
  const ids = queue.enqueue(first, submissions);
  first.update((current) => ({ ...current, generationJobs: current.generationJobs.map((job) => ({ ...job, endingPrompt: "Edited later" })) }));
  for (let index = 0; index < ids.length; index++) {
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
    if (index > 0 && !context) {
      emit("slopfab-progress", { jobId: ids[index], stage: "singleShotEnding", step: 1, totalSteps: 14, plannedSteps: 14, elapsedSeconds: 1, timingProfile: "test" });
      expect(queue.getSnapshot().find((item) => item.id === ids[index])?.detail).toBe("Generating ending (1 of 2)");
      emit("slopfab-progress", { jobId: ids[index], stage: "singleShotFull", step: 8, totalSteps: 14, plannedSteps: 14, elapsedSeconds: 2, timingProfile: "test" });
      expect(queue.getSnapshot().find((item) => item.id === ids[index])?.detail).toBe("Generating full shot (2 of 2)");
    }
    await finish(queue, ids[index]);
  }
  const requests = vi.mocked(enqueueSlopfabGeneration).mock.calls.map(([request]) => request);
  expect(requests[0].singleShot).toBeUndefined();
  expect(requests[1].continuationRelativePath).toBe(`latents/${ids[0]}.safetensors`);
  expect(requests[2].continuationRelativePath).toBe(`latents/${ids[1]}.safetensors`);
  expect(requests[1].continuationOverlapFrames).toBe(22);
  expect(requests[2].continuationOverlapFrames).toBe(22);
  expect(requests[1].continuationLockOverlap).toBe(true);
  expect(requests[2].continuationLockOverlap).toBe(true);
  if (context) {
    expect(requests[1].keystoneRelativePath).toBe(`latents/${ids[0]}.safetensors`);
    expect(requests[2].keystoneRelativePath).toBe(`latents/${ids[0]}.safetensors`);
    expect(requests[2].singleShot?.endingPrompt).toBe("");
    const snapshot = JSON.parse(first.getSnapshot().config.generationJobs[2].generationSnapshot!);
    expect(snapshot.keystoneRelativePath).toBe(`latents/${ids[0]}.safetensors`);
  } else expect(requests[2].singleShot?.endingPrompt).toContain("Ending c");
  expect(requests[2].singleShot?.endingPrompt).not.toContain("Edited later");
  const saved = first.getSnapshot().config;
  expect(saved.assets.find((asset) => asset.id === "asset-c")?.sceneSegments?.map((part) => part.sceneId)).toEqual(["a", "b", "c"]);
  expect(saved.generationJobs.every((job) => job.generationHistory?.versions.length === 1)).toBe(true);
});

it.each(["failure", "reorder"])("refuses a queued Long Shot bridge after anchor %s", async (reason) => {
  const { queue, first } = setup();
  first.update((config) => ({ ...config, generationJobs: Array.from({ length: 3 }, (_, i) => ({ ...config.generationJobs[0], id: String(i + 1), sceneType: "long-shot" as const })) }));
  const config = first.getSnapshot().config;
  const ids = queue.enqueue(first, [0, 2, 1].map((i) => ({ job: config.generationJobs[i], snapshot: "queued",
    request: sceneGenerationRequest(config.generationJobs[i], config, first.record.folderPath, 8) })));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  if (reason === "failure") emit("slopfab-job", { jobId: ids[0], state: "failed", detail: "Anchor failed" });
  else {
    first.update((current) => ({ ...current, generationJobs: [...current.generationJobs].reverse() }));
    await finish(queue, ids[0]);
  }
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
  await finish(queue, ids[1]);
  await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === ids[2])?.status).toBe("failed"));
  expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2);
  expect(queue.getSnapshot().find((item) => item.id === ids[2])?.error).toMatch(reason === "failure" ? /Generate/ : /neighbors changed/);
});

it.each([2, 4])("completes all %s Long Shot scenes and continues their freshly joined archive", async (count) => {
  const { queue, first } = setup();
  first.update((config) => ({ ...config, generationJobs: Array.from({ length: count }, (_, i) => ({ ...config.generationJobs[0], id: String(i + 1), sceneType: "long-shot" as const })) }));
  vi.mocked(resolveSlopfabPlan).mockImplementation(async (request) => {
    const live = first.getSnapshot().config;
    const owner = live.generationJobs.find((job) => job.latentRelativePath === request.continuationRelativePath);
    const tail = live.assets.find((asset) => asset.id === `asset-${owner?.id}`)?.sceneSegments?.at(-1);
    return { ...plan, alignedFrames: request.latentBridge
      ? request.latentBridge.leftFrames! + bridgeGapFrames(request.frames) + request.latentBridge.rightFrames!
      : request.continuationRelativePath ? tail!.startFrame + tail!.frameCount + Math.ceil(request.frames / 17) * 17 : 124
    } as Awaited<ReturnType<typeof resolveSlopfabPlan>>;
  });
  const config = first.getSnapshot().config;
  const order = count === 2 ? [0, 1] : [0, 2, 1, 3];
  const ids = queue.enqueue(first, order.map((i) => ({ job: config.generationJobs[i], snapshot: "queued",
    request: sceneGenerationRequest(config.generationJobs[i], config, first.record.folderPath, 8) })));
  for (let index = 0; index < ids.length; index++) {
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
    await finish(queue, ids[index]);
  }
  const request = vi.mocked(enqueueSlopfabGeneration).mock.calls.at(-1)![0];
  expect(request).toMatchObject({ previousSceneId: String(count - 1), continuationRelativePath: `latents/${ids.at(-2)}.safetensors`,
    continuationSourceFrames: 124, continuationFrom: "end", continuationOverlapFrames: 22 });
  expect(request.latentBridge).toBeUndefined();
  const saved = parseProjectConfig(JSON.parse(JSON.stringify(first.getSnapshot().config)));
  expect(saved.generationJobs.every((job) => job.status === "completed")).toBe(true);
  const joined = currentLongShotArchives(saved)[0];
  expect(joined.id).toBe(`asset-${count}`);
  expect(joined.sceneSegments?.map((part) => part.sceneId)).toEqual(Array.from({ length: count }, (_, i) => String(i + 1)));
  expect(JSON.parse(saved.generationJobs.at(-1)!.generationSnapshot!).continuationRelativePath).toBe(request.continuationRelativePath);
});

it("rejects a queued final Long Shot continuation when a following anchor is added", async () => {
  const { queue, first } = setup();
  first.update((config) => ({ ...config, generationJobs: Array.from({ length: 2 }, (_, i) => ({ ...config.generationJobs[0], id: String(i + 1), sceneType: "long-shot" as const })) }));
  const config = first.getSnapshot().config;
  const ids = queue.enqueue(first, config.generationJobs.map((job) => ({ job, snapshot: "queued",
    request: sceneGenerationRequest(job, config, first.record.folderPath, 8) })));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  first.update((current) => ({ ...current, generationJobs: [...current.generationJobs, { ...config.generationJobs[0], id: "3" }] }));
  await finish(queue, ids[0]);
  await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === ids[1])?.status).toBe("failed"));
  expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
  expect(queue.getSnapshot().find((item) => item.id === ids[1])?.error).toContain("neighbors changed");
});

it.each([
  ["source", ["source", "child", "grandchild", "branch"]],
  ["child", ["child", "grandchild"]],
  ["grandchild", ["grandchild"]],
  ["branch", ["branch"]],
])("cancelling %s cancels only it and its queued dependents", async (cancelScene, cancelledScenes) => {
  const { queue, first, second } = setup();
  queue.enqueue(second, [submission(second)]);
  first.update((config) => ({ ...config, generationJobs: ["source", "child", "grandchild", "branch", "unrelated"].map((id) => ({ ...config.generationJobs[0], id })) }));
  const enqueue = (id: string, previousSceneId?: string) => queue.enqueue(first, [{ ...submission(first),
    job: first.getSnapshot().config.generationJobs.find((job) => job.id === id)!, request: { ...submission(first).request,
      ...(id === "branch" ? { contextSceneId: previousSceneId } : { previousSceneId }) } }])[0];
  const ids = [enqueue("source"), enqueue("child", "source"), enqueue("grandchild", "child"), enqueue("branch", "source")];
  const unrelated = enqueue("unrelated");
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  // Editing the draft after submission must not change captured dependencies.
  first.update((config) => ({ ...config, generationJobs: [...config.generationJobs].reverse().map((job) => ({ ...job, previousSceneId: "unrelated" })) }));
  await queue.cancel(queue.getSnapshot().find((item) => item.sceneId === cancelScene)!.id);
  for (const item of queue.getSnapshot().filter((item) => ids.includes(item.id))) {
    expect(item.status).toBe(cancelledScenes.includes(item.sceneId) ? "cancelled" : "queued");
  }
  expect(queue.getSnapshot().find((item) => item.id === unrelated)?.status).toBe("queued");
  expect(queue.getSnapshot()[0].status).toBe("generating");
  expect(cancelSlopfabGeneration).not.toHaveBeenCalled();
});

it.each(["source", "child"])("cancelling %s only stops the running source when it is selected", async (cancelScene) => {
  const { queue, first } = setup();
  const [sourceId] = queue.enqueue(first, [submission(first)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  const source = submission(first);
  const child = { ...source.job, id: "child" };
  first.update((config) => ({ ...config, generationJobs: [...config.generationJobs, child] }));
  const [childId] = queue.enqueue(first, [{ ...source, job: child, request: { ...source.request, previousSceneId: source.job.id } }]);
  await queue.cancelScenes(first, [cancelScene === "source" ? source.job.id : child.id]);
  expect(queue.getSnapshot().find((item) => item.id === childId)?.status).toBe("cancelled");
  expect(queue.getSnapshot().find((item) => item.id === sourceId)).toMatchObject({ status: "generating", cancelling: cancelScene === "source" });
  if (cancelScene === "source") {
    expect(cancelSlopfabGeneration).toHaveBeenCalledExactlyOnceWith(sourceId);
    emit("slopfab-job", { jobId: sourceId, state: "cancelled", detail: "Stopped" });
    await waitFor(() => expect(queue.getSnapshot().every((item) => item.status === "cancelled")).toBe(true));
  } else {
    expect(cancelSlopfabGeneration).not.toHaveBeenCalled();
    await finish(queue, sourceId);
    expect(first.getSnapshot().config.generationJobs[0].outputRelativePath).toBe("media/generated/result.mp4");
  }
  expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
});

it("finds downstream dependencies across a batch submitted in reverse order", async () => {
  const { queue, first, second } = setup();
  queue.enqueue(second, [submission(second)]);
  first.update((config) => ({ ...config, generationJobs: ["source", "child", "grandchild"].map((id) => ({ ...config.generationJobs[0], id })) }));
  const jobs = first.getSnapshot().config.generationJobs;
  queue.enqueue(first, jobs.map((job, index) => ({ ...submission(first), job,
    request: { ...submission(first).request, previousSceneId: jobs[index - 1]?.id } })).reverse());
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  await queue.cancelScenes(first, ["child"]);
  expect(queue.getSnapshot().slice(1).map((item) => [item.sceneId, item.status])).toEqual([
    ["grandchild", "cancelled"], ["child", "cancelled"], ["source", "queued"],
  ]);
});

it.each([
  ["bridge", ["queued", "queued", "cancelled"]],
  ["left", ["cancelled", "queued", "cancelled"]],
  ["right", ["queued", "cancelled", "cancelled"]],
])("cancels Long Shot %s downstream without cancelling its other anchors", async (sceneId, statuses) => {
  const { queue, first, second } = setup();
  queue.enqueue(second, [submission(second)]);
  first.update((config) => ({ ...config, generationJobs: ["left", "bridge", "right"].map((id) => ({ ...config.generationJobs[0], id, sceneType: "long-shot" as const })) }));
  const config = first.getSnapshot().config;
  for (const index of [0, 2, 1]) {
    const job = config.generationJobs[index], request = sceneGenerationRequest(job, config, first.record.folderPath, 8);
    queue.enqueue(first, [{ job, request, snapshot: sceneGenerationSnapshot(job, request) }]);
  }
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  await queue.cancelScenes(first, [sceneId]);
  expect(queue.getSnapshot().slice(1).map((item) => item.status)).toEqual(statuses);
});

it.each(["source", "child"])("handles cancelling %s while the source video is being saved", async (cancelScene) => {
  const { queue, first } = setup();
  let encoded!: (saved: Awaited<ReturnType<typeof saveGeneratedScene>>) => void;
  vi.mocked(saveGeneratedScene).mockImplementationOnce(() => new Promise((resolve) => { encoded = resolve; }));
  const source = submission(first), child = { ...source.job, id: "child" };
  first.update((config) => ({ ...config, generationJobs: [...config.generationJobs, child] }));
  const [sourceId] = queue.enqueue(first, [source]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  emit("slopfab-job", { jobId: sourceId, state: "framesReady" });
  await waitFor(() => expect(saveGeneratedScene).toHaveBeenCalledOnce());
  const [childId] = queue.enqueue(first, [{ ...source, job: child, request: { ...source.request, previousSceneId: source.job.id } }]);
  await queue.cancel(cancelScene === "source" ? sourceId : childId);
  expect(queue.getSnapshot()[0]).toMatchObject({ status: "encoding", cancelling: cancelScene === "source" });
  expect(queue.getSnapshot()[1].status).toBe("cancelled");
  expect(cancelSlopfabGeneration).not.toHaveBeenCalled();
  encoded({ relativePath: "media/result.mp4", bytes: 100, note: null });
  await waitFor(() => expect(queue.getSnapshot()[0].status).toBe(cancelScene === "source" ? "cancelled" : "completed"));
  if (cancelScene === "source") expect(first.getSnapshot().config.generationJobs[0].outputRelativePath).toBeFalsy();
  else expect(first.getSnapshot().config.generationJobs[0].outputRelativePath).toBe("media/result.mp4");
  expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
});

it("releases a cancelled queued snapshot before the running job finishes", async () => {
  const { queue, first, second } = setup();
  const [running] = queue.enqueue(first, [submission(first)]);
  const [cancelled] = queue.enqueue(second, [submission(second)]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  await queue.cancel(cancelled);
  expect((queue as unknown as { work: Map<string, unknown> }).work.has(cancelled)).toBe(false);
  await expect(queue.waitFor(cancelled, new AbortController().signal)).resolves.toMatchObject({ status: "cancelled" });
  await finish(queue, running);
});

it.each([undefined, 17])("freezes audio refinement steps %s independently of video steps through the queue", async (audioRefineSteps) => {
  const { queue, first } = setup();
  const item = submission(first);
  item.request.audioRefineSteps = audioRefineSteps;
  item.request.videoSigmaShift = 8.5;
  item.request.audioSigmaShift = 2.5;
  queue.enqueue(first, [item]);
  item.request.audioRefineSteps = 99;
  item.request.videoSigmaShift = 99;
  item.request.audioSigmaShift = 99;
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0]).toMatchObject({ steps: 12, audioRefineSteps, videoSigmaShift: 8.5, audioSigmaShift: 2.5 });
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0]).toMatchObject({ steps: 12, audioRefineSteps, videoSigmaShift: 8.5, audioSigmaShift: 2.5 });
  expect(queue.getSnapshot()[0].settings).toMatchObject({ steps: 12, audioRefineSteps, videoSigmaShift: 8.5, audioSigmaShift: 2.5 });
  await finish(queue, queue.getSnapshot()[0].id);
});

describe("agent scene generation", () => {
  const templates = () => {
    const chosen: GeneratorTemplate = { id: "chosen", name: "Chosen engine", modelType: "minimax-h3", defaultSteps: 8, attention: "exact",
      paths: { transformer: "C:/chosen.safetensors", textEncoder: "C:/text.safetensors", tokenizer: "C:/tokenizer", videoVae: "C:/video.safetensors", audioVae: "C:/audio.safetensors" } };
    saveGeneratorTemplateSettings({ defaultTemplateId: "default", templates: [
      { ...chosen, id: "default", name: "User selection", motionCache: true, paths: { ...chosen.paths, transformer: "C:/default.safetensors" } }, chosen,
    ] });
    return chosen;
  };

  it.each(["edit", "extend", "character-sheet"] as const)("generates an agent %s draft into its existing entry", async (kind) => {
    const chosen = { ...templates(), modelType: "ideogram4.6", defaultSteps: 12 };
    saveGeneratorTemplateSettings({ templates: [chosen], defaultTemplateId: chosen.id });
    const { queue, first } = setup();
    first.update((config) => ({ ...config, assets: [{ id: "source", kind: "image", name: "Original", mimeType: "image/png", relativePath: "media/source.png", width: 512, height: 512, createdAt: config.createdAt }] }));
    first.update((config) => applyImageEditCommand(config, kind === "edit"
      ? { op: "image.edit.add", id: "prepared", name: "My result", source: "source", prompt: "Warmer light" }
      : { op: "image.template.add", id: "prepared", name: "My result", source: "source", options: kind === "extend"
        ? { kind, prompt: "Forest", steps: 12, seed: 1, bounds: { x: -64, y: -64, width: 640, height: 640 } }
        : { kind, prompt: "Same outfit", steps: 12, seed: 1, height: 512, views: { closeUp: false, front: true, side: false, back: false } } }, config.updatedAt));
    const before = first.getSnapshot().config;
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/result.png", width: 640, height: 640 });
    const pending = generateAgentImage(queue, first, { op: "image.generate", image: "prepared", template: chosen.id }, new AbortController().signal, vi.fn());
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    expect(first.getSnapshot().config.assets.map((a) => a.id)).toEqual(["source", "prepared"]);
    expect(queue.getSnapshot()[0].imageDraftId).toBe("prepared");
    const [request] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    if (kind !== "edit") expect(request).toMatchObject({ steps: 12, imageSnapback: false });
    emit("slopfab-job", { jobId: request.jobId, state: "framesReady" });
    await expect(pending).resolves.toMatchObject({ status: "completed", image: "prepared", assetId: "prepared", outputRelativePath: "media/generated/result.png" });
    const current = first.getSnapshot().config;
    expect(current.assets).toHaveLength(2);
    expect(current.assets[0]).toEqual(before.assets[0]);
    expect(current.assets[1]).toMatchObject({ id: "prepared", name: "My result", imageDraft: false, parentAssetId: "source" });
    expect(current.settings).toEqual(before.settings);
    expect(current.timeline).toEqual(before.timeline);
  });

  it("retries a cancelled template without reusing its work ID or duplicating the draft", async () => {
    vi.mocked(invoke).mockResolvedValue(null);
    const chosen = templates();
    const { queue, first } = setup();
    first.update((config) => ({ ...config, assets: [{ id: "source", kind: "image", name: "Original", mimeType: "image/png", relativePath: "media/source.png", width: 512, height: 512, createdAt: config.createdAt }] }));
    first.update((config) => applyImageEditCommand(config, { op: "image.template.add", id: "prepared", name: "My result", source: "source",
      options: { kind: "extend", prompt: "Forest", steps: 12, seed: 1, bounds: { x: -64, y: -64, width: 640, height: 640 } } }, config.updatedAt));
    const run = () => generateAgentImage(queue, first, { op: "image.generate", image: "prepared", template: chosen.id }, new AbortController().signal, vi.fn());
    const pending = run();
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const firstId = queue.getSnapshot()[0].id;
    await queue.cancel(firstId);
    emit("slopfab-job", { jobId: firstId, state: "cancelled" });
    await expect(pending).resolves.toMatchObject({ status: "cancelled" });
    const retry = run();
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    const secondId = queue.getSnapshot()[1].id;
    expect(secondId).not.toBe(firstId);
    expect(first.getSnapshot().config.assets).toHaveLength(2);
    await queue.cancel(secondId);
    emit("slopfab-job", { jobId: secondId, state: "cancelled" });
    await expect(retry).resolves.toMatchObject({ status: "cancelled", workId: secondId });
  });

  it("generates the named image draft at its saved dimensions, preserves other drafts and waits for saving", async () => {
    const chosen = templates();
    const { queue, first, saved } = setup();
    first.update((config) => applyImageDraftCommand(config, { op: "image.draft.add", id: "poster", name: "Poster", prompt: "A red balloon", resolution: "768p", aspectRatio: "1:1" }, config.updatedAt));
    first.update((config) => applyImageDraftCommand(config, { op: "image.draft.add", id: "banner", name: "Banner", prompt: "A blue boat", resolution: "416p", aspectRatio: "16:9" }, config.updatedAt));
    const before = structuredClone(first.getSnapshot().config);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/poster.jpg", width: 768, height: 768 });
    const pending = generateAgentImage(queue, first, { op: "image.generate", image: "poster", template: chosen.id }, new AbortController().signal, vi.fn());
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request).toMatchObject({ stillImage: true, canvasWidth: 768, canvasHeight: 768 });
    expect(request.prompt).toContain("A red balloon");
    expect(loadGeneratorTemplateSettings().defaultTemplateId).toBe("default");
    await expect(generateAgentImage(queue, first, { op: "image.generate", image: "poster", template: chosen.id }, new AbortController().signal, vi.fn())).rejects.toThrow("already has generation in progress");
    first.edit((config) => restoreGeneratedImage(config, "banner"));
    let finishSave!: (record: ProjectRecord) => void;
    saved.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    const completed = vi.fn();
    void pending.then(completed);
    emit("slopfab-job", { jobId: request.jobId, state: "framesReady" });
    await waitFor(() => expect(finishSave).toBeDefined());
    expect(completed).not.toHaveBeenCalled();
    finishSave({ ...first.record, config: first.getSnapshot().config });
    await expect(pending).resolves.toMatchObject({ status: "completed", image: "poster", assetId: "poster", outputRelativePath: "media/generated/poster.jpg" });
    const config = first.getSnapshot().config;
    expect(config.assets.find((asset) => asset.id === "poster")).toMatchObject({ name: "Poster", imageDraft: false });
    expect(config.assets.find((asset) => asset.id === "banner")).toEqual(before.assets.find((asset) => asset.id === "banner"));
    expect(config.imageScene?.outputAssetId).toBe("banner");
    expect(config.settings).toEqual(before.settings);
    expect(config.generationJobs).toEqual(before.generationJobs);
  });

  it("cancels only the agent's image work and leaves the draft available", async () => {
    templates();
    const { queue, first } = setup();
    first.update((config) => applyImageDraftCommand(config, { op: "image.draft.add", id: "poster", name: "Poster", prompt: "A red balloon" }, config.updatedAt));
    const controller = new AbortController();
    const pending = generateAgentImage(queue, first, { op: "image.generate", image: "poster", template: "chosen" }, controller.signal, vi.fn());
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const id = queue.getSnapshot()[0].id;
    controller.abort(new Error("Stopped"));
    await expect(pending).rejects.toThrow("Stopped");
    await waitFor(() => expect(cancelSlopfabGeneration).toHaveBeenCalledWith(id));
    expect(first.getSnapshot().config.assets.find((asset) => asset.id === "poster")?.imageDraft).toBe(true);
  });

  it("rejects missing drafts and incompatible image generators before changing selection", async () => {
    const chosen = templates();
    const { queue, first } = setup();
    first.update((config) => applyImageDraftCommand(config, { op: "image.draft.add", id: "poster", name: "Poster", prompt: "A red balloon" }, config.updatedAt));
    const before = first.getSnapshot().config;
    const run = (image: string, template = "chosen") => generateAgentImage(queue, first, { op: "image.generate", image, template }, new AbortController().signal, vi.fn());
    await expect(run("missing")).rejects.toThrow("draft");
    await expect(run("poster", "missing")).rejects.toThrow("template");
    saveGeneratorTemplateSettings({ defaultTemplateId: "chosen", templates: [{ ...chosen, mode: "animate" }] });
    await expect(run("poster")).rejects.toThrow("prompt generator");
    expect(first.getSnapshot().config).toBe(before);
    expect(queue.getSnapshot()).toEqual([]);
  });

  it("uses the requested template without changing the default and waits through encoding and saving", async () => {
    const chosen = templates();
    const { queue, first, saved } = setup();
    let encoded!: (value: Awaited<ReturnType<typeof saveGeneratedScene>>) => void;
    vi.mocked(saveGeneratedScene).mockImplementationOnce(() => new Promise((resolve) => { encoded = resolve; }));
    const command = { op: "scene.generate" as const, scene: first.getSnapshot().config.generationJobs[0].id, template: chosen.id };
    const complete = vi.fn();
    const pending = generateAgentScene(queue, first, command, new AbortController().signal, vi.fn()).then((result) => { complete(result); return result; });
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(config.providerSettings.slopfab.options).toMatchObject({ transformer: "C:/chosen.safetensors", attention: "exact" });
    expect(config.providerSettings.slopfab.options.motionCache).toBeUndefined();
    expect(loadGeneratorTemplateSettings().defaultTemplateId).toBe("default");
    expect(first.getSnapshot().config.providerSettings.slopfab?.options.transformer).not.toBe("C:/chosen.safetensors");
    first.edit((current) => ({ ...current, name: "User edit during generation" }));
    emit("slopfab-job", { jobId: request.jobId, state: "framesReady" });
    expect(complete).not.toHaveBeenCalled();
    let persisted!: (record: ProjectRecord) => void;
    saved.mockImplementationOnce(() => new Promise((resolve) => { persisted = resolve; }));
    encoded({ relativePath: "media/generated/agent.mp4", bytes: 100, note: null });
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
    expect(complete).not.toHaveBeenCalled();
    persisted({ ...first.record, config: first.getSnapshot().config });
    await expect(pending).resolves.toMatchObject({ status: "completed", scene: command.scene, template: chosen.id, workId: request.jobId, outputRelativePath: "media/generated/agent.mp4" });
    expect(first.getSnapshot().config.name).toBe("User edit during generation");
  });

  it.each(["failed", "cancelled"] as const)("returns terminal %s state instead of waiting forever", async (status) => {
    templates();
    const { queue, first } = setup();
    const pending = generateAgentScene(queue, first, { op: "scene.generate", scene: first.getSnapshot().config.generationJobs[0].id, template: "chosen" }, new AbortController().signal, vi.fn());
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const id = queue.getSnapshot()[0].id;
    emit("slopfab-job", { jobId: id, state: status, detail: "Generation stopped" });
    await expect(pending).resolves.toMatchObject({ status, workId: id });
  });

  it("reports failed persistence separately from successfully rendered output", async () => {
    templates();
    const { queue, first, saved } = setup();
    const pending = generateAgentScene(queue, first, { op: "scene.generate", scene: first.getSnapshot().config.generationJobs[0].id, template: "chosen" }, new AbortController().signal, vi.fn());
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    saved.mockRejectedValueOnce(new Error("Disk full"));
    emit("slopfab-job", { jobId: queue.getSnapshot()[0].id, state: "framesReady" });
    await expect(pending).resolves.toMatchObject({ status: "failed", needsSave: true, error: "Disk full", outputRelativePath: "media/generated/result.mp4" });
  });

  it("cancels only its own queued generation when the agent is stopped", async () => {
    templates();
    const { queue, first, second } = setup();
    queue.enqueue(second, [submission(second)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const controller = new AbortController();
    const pending = generateAgentScene(queue, first, { op: "scene.generate", scene: first.getSnapshot().config.generationJobs[0].id, template: "chosen" }, controller.signal, vi.fn());
    controller.abort(new Error("Agent stopped"));
    await expect(pending).rejects.toThrow("Agent stopped");
    expect(queue.getSnapshot().map((item) => item.status)).toEqual(["generating", "cancelled"]);
    expect(cancelSlopfabGeneration).not.toHaveBeenCalled();
    await finish(queue, queue.getSnapshot()[0].id);
  });

  it("rejects unknown targets, incompatible templates and duplicate active scenes before enqueueing", async () => {
    const chosen = templates();
    const { queue, first } = setup();
    const scene = first.getSnapshot().config.generationJobs[0].id;
    const run = (sceneId: string, template: string) => generateAgentScene(queue, first, { op: "scene.generate", scene: sceneId, template }, new AbortController().signal, vi.fn());
    await expect(run("missing", "chosen")).rejects.toThrow("no longer exists");
    await expect(run(scene, "missing")).rejects.toThrow("no longer exists");
    saveGeneratorTemplateSettings({ defaultTemplateId: "chosen", templates: [{ ...chosen, mode: "animate" }] });
    await expect(run(scene, "chosen")).rejects.toThrow("prompt generator");
    expect(queue.getSnapshot()).toHaveLength(0);
    templates();
    queue.enqueue(first, [submission(first)]);
    await expect(run(scene, "chosen")).rejects.toThrow("already has generation in progress");
    expect(queue.getSnapshot()).toHaveLength(1);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    await finish(queue, queue.getSnapshot()[0].id);
  });
});

describe("image generation work", () => {
  const template: GeneratorTemplate = { id: "image-test", name: "MiniMax H3", modelType: "minimax-h3", defaultSteps: 20, attention: "sage2", paths: { ...EMPTY_ENGINE_SETTINGS, transformer: "C:/h3.safetensors" } };
  const imageProject = (): ProjectRecord => ({ folderPath: "C:/Image", config: createProjectConfig({ name: "Poster", prompt: "An ocean poster", generationType: "image", aspectRatio: "1:1", resolution: "768p", targetDurationSeconds: 60 }) });
  it("submits H3 Image scaled by 1.675 on the generation grid and rejects oversized legacy presets before creating a draft", async () => {
    const { queue } = setup();
    const session = queue.project(imageProject());
    const h3 = { ...template, modelType: "h3_image" };
    const id = queue.enqueueImage(session, h3);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    expect(queue.getSnapshot().find(item => item.id === id)?.settings).toMatchObject({ canvasWidth: 1280, canvasHeight: 1280 });
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0]).toMatchObject({ canvasWidth: 1280, canvasHeight: 1280 });
    const oversized = imageProject();
    oversized.folderPath = "C:/Oversized";
    oversized.config.imageSettings = { resolution: "4k", aspectRatio: "16:9" };
    const other = queue.project(oversized);
    const before = other.getSnapshot().config;
    expect(() => queue.enqueueImage(other, h3)).toThrow("20 MP");
    expect(other.getSnapshot().config).toBe(before);
  });
  it.each(["minimax-h3", "moss-image"] as const)("accepts single-frame image previews only for MiniMax (%s)", async modelType => {
    const { queue } = setup();
    const session = queue.project(imageProject());
    const id = queue.enqueueImage(session, { ...template, modelType });
    await waitFor(() => expect(queue.getSnapshot().find(item => item.id === id)?.status).toBe("generating"));
    const preview = { jobId: id, width: 2, height: 2, fps: 24, step: 1, frames: ["/9j/AA=="] };
    emit("slopfab-preview", { ...preview, frames: [...preview.frames, ...preview.frames] });
    expect(queue.getSnapshot().find(item => item.id === id)?.preview).toBeUndefined();
    emit("slopfab-preview", preview);
    expect(queue.getSnapshot().find(item => item.id === id)?.preview).toEqual(modelType === "minimax-h3" ? preview : undefined);
    saveGenerationPreviewsEnabled(false);
    expect(queue.getSnapshot().find(item => item.id === id)?.preview).toBeUndefined();
    saveGenerationPreviewsEnabled(true);
    emit("slopfab-preview", preview);
    await queue.cancel(id!);
    expect(queue.getSnapshot().find(item => item.id === id)?.preview).toBeUndefined();
    emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Cancelled" });
  });
  it.each([-1, 42, Number.MAX_SAFE_INTEGER])("queues a batch of independent images with unique seeds starting at %s", async (seed) => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene!.seed = seed;
    const session = queue.project(record);
    vi.mocked(invoke).mockImplementation(async (_command, args) => ({ relativePath: `media/${(args as { jobId: string }).jobId}.jpg`, width: 768, height: 768 }));
    const id = queue.enqueueImage(session, template, 3);
    const items = queue.getSnapshot();
    expect(items).toHaveLength(3);
    expect(id).toBe(items[0].id);
    const seeds = items.map((item) => item.settings.seed);
    expect(new Set(seeds).size).toBe(3);
    expect(seeds.every((value) => Number.isSafeInteger(value) && value >= 0)).toBe(true);
    if (seed >= 0) expect(seeds[0]).toBe(seed);
    if (seed === Number.MAX_SAFE_INTEGER) expect(seeds).toEqual([seed, 0, 1]);
    const pending = session.getSnapshot().config;
    expect(pending.assets).toHaveLength(3);
    expect(pending.assets.every((asset) => asset.imageDraft && !asset.relativePath)).toBe(true);
    expect(new Set(items.map((item) => item.imageDraftId)).size).toBe(3);
    expect(pending.imageScene!.outputAssetId).toBe(items[0].imageDraftId);
    expect(pending.assets.slice(1).map((asset) => asset.parentAssetId)).toEqual([items[0].imageDraftId, items[0].imageDraftId]);
    // Duplicate clicks cannot queue the same selected draft again.
    expect(queue.enqueueImage(session, template, 3)).toBeUndefined();
    expect(queue.getSnapshot()).toHaveLength(3);
    for (const [index, item] of items.entries()) {
      await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
      const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[index][0];
      expect(request).toMatchObject({ seed: seeds[index], jobId: item.id, stillImage: true });
      expect(request.prompt).toBe(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].prompt);
      await finish(queue, item.id);
    }
    const result = parseProjectConfig(JSON.parse(JSON.stringify(session.getSnapshot().config)));
    expect(result.assets).toHaveLength(3);
    expect(result.assets.every((asset) => !asset.imageDraft)).toBe(true);
    expect(result.assets.map((asset) => asset.imageGeneration!.usedSeed)).toEqual(seeds);
    expect(result.imageScene!.outputAssetId).toBe(items[0].imageDraftId);
    expect(result.imageScene!.seed).toBe(seed);
    // Count is an argument for one submission, never a project preference.
    queue.enqueueImage(session, template);
    expect(queue.getSnapshot()).toHaveLength(4);
    await queue.cancel(queue.getSnapshot()[3].id);
  });

  it("ramps image edits with known totals, hands off early and starts the next edit job at zero", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene = createImageEditScene({ name: "Original", relativePath: "media/source.png", width: 640, height: 480 });
    record.config.imageScene.nodes[0].description = "Add snow";
    const session = queue.project(record);
    vi.useFakeTimers();
    try {
      queue.enqueueImage(session, template, 2);
      await vi.advanceTimersByTimeAsync(0);
      const [first, second] = queue.getSnapshot();
      const loading = { jobId: first.id, stage: "starting", step: 0, totalSteps: 12 };
      emit("slopfab-progress", loading);
      expect(queue.getSnapshot()[0]).toMatchObject({ progress: 0, detail: "Applying image edits (1 of 1)" });
      vi.advanceTimersByTime(5_000);
      emit("slopfab-progress", { ...loading, stage: "denoising" });
      expect(queue.getSnapshot().map(item => item.progress)).toEqual([0.04, 0]);
      emit("slopfab-progress", { ...loading, stage: "denoising", step: 3 });
      vi.advanceTimersByTime(6_000);
      expect(queue.getSnapshot()[0].progress).toBeCloseTo(0.31);
      emit("slopfab-job", { jobId: first.id, state: "failed", detail: "Failed" });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(queue.getSnapshot()[1]).toMatchObject({ status: "generating", progress: 0.008 });
      emit("slopfab-job", { jobId: second.id, state: "failed", detail: "Failed" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(queue.getSnapshot()[1]).toMatchObject({ status: "failed", progress: 0.008 });
    } finally { vi.useRealTimers(); }
  });

  it("keeps batched edits on the same source with frozen settings and independent cancellation", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene = createImageEditScene({ name: "Original", relativePath: "media/source.png", width: 640, height: 480 });
    record.config.imageScene.nodes[0].description = "Add snow";
    record.config.imageScene.seed = 10;
    const session = queue.project(record);
    queue.enqueueImage(session, template, 3);
    const items = queue.getSnapshot();
    const original = structuredClone(session.getSnapshot().config.assets[0]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    session.update((config) => ({ ...config, imageScene: { ...config.imageScene!, nodes: config.imageScene!.nodes.map((node) => ({ ...node, description: "Make it sunny" })) } }));
    await queue.cancel(items[1].id);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/edited.png", width: 640, height: 480 });
    await finish(queue, items[0].id);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0];
    expect(request).toMatchObject({ jobId: items[2].id, seed: 12, imageEdit: { sourceRelativePath: "media/source.png" } });
    expect(request.prompt).toContain("Add snow");
    expect(request.prompt).not.toContain("Make it sunny");
    await finish(queue, items[2].id);
    const config = session.getSnapshot().config;
    expect(config.assets[0]).toEqual(original);
    expect(config.assets.find((asset) => asset.id === items[1].imageDraftId)?.imageDraft).toBe(true);
    expect(config.imageScene!.nodes[0].description).toBe("Make it sunny");
    expect(queue.getSnapshot().map((item) => item.status)).toEqual(["completed", "cancelled", "completed"]);
  });

  it.each([0, -1, 1.5, 101, NaN, Infinity])("rejects invalid batch count %s without changing the project", (count) => {
    const { queue } = setup();
    const session = queue.project(imageProject());
    const before = session.getSnapshot().config;
    expect(() => queue.enqueueImage(session, template, count)).toThrow("Count must be a whole number");
    expect(session.getSnapshot().config).toBe(before);
    expect(queue.getSnapshot()).toHaveLength(0);
  });

  it("queues Fibo text-to-image without source pixels or references", async () => {
    const { queue } = setup();
    const fibo = { ...fiboImageTemplate(), sources: {}, paths: { transformer: "fibo", textEncoder: "qwen", videoVae: "flux", tokenizer: "", audioVae: "" } };
    const record = imageProject();
    record.config.imageScene!.steps = 4;
    const session = queue.project(record);
    queue.enqueueImage(session, fibo);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, steps: 4, referencePaths: [] });
    expect(request.imageEdit).toBeUndefined();
    expect(request.prompt).toContain("An ocean poster");
    expect(request.prompt).not.toMatch(/Shot|Picture|overall_soundscape/);
    expect(config.providerSettings.slopfab.options.modelType).toBe("fibo2");
    await queue.cancel(queue.getSnapshot()[0].id);
  });

  it.each([false, true])("queues Fibo Zoom without duplicate references or H3 overrides (crop: %s)", async (crop) => {
    const { queue } = setup();
    const fibo = { ...fiboImageTemplate(), sources: {}, paths: { transformer: "fibo", textEncoder: "qwen", videoVae: "flux", tokenizer: "", audioVae: "" } };
    const record = imageProject();
    const source = { id: "source", name: "Source", kind: "image" as const, mimeType: "image/png", relativePath: "media/source.png", width: 128, height: 96, createdAt: record.config.createdAt };
    record.config.assets = [source];
    const session = queue.project(record);
    const options = { bounds: crop ? { x: 0, y: 0, width: 64, height: 64 } : { x: -32, y: -32, width: 192, height: 160 }, prompt: "Forest", steps: 4, seed: 1 };
    expect(() => queue.enqueueExtendImage(session, fiboBaseTemplate(), source.id, options)).toThrow(/supports image editing/);
    queue.enqueueExtendImage(session, fibo, source.id, options);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(config.providerSettings.slopfab.options.editingModel).toBe(true);
    expect(request.referencePaths).toEqual([]);
    expect(request.prompt).not.toMatch(/Picture|Source scene|Shot|overall_soundscape/);
    const edit = request.imageEdit!.edits[0];
    expect(edit.invertMask).toBe(false);
    expect(edit.outpaintLangevinSteps).toBeUndefined();
    if (crop) expect(edit.strength).toBe(0.65);
    else expect(edit.maskContours).toHaveLength(2);
    await queue.cancel(queue.getSnapshot()[0].id);
  });

  it("routes Fibo source edits once without H3 prompt wrappers or duplicate references", async () => {
    const { queue, first } = setup();
    const fibo = { ...fiboImageTemplate(), sources: {}, paths: { transformer: "fibo", textEncoder: "qwen", videoVae: "flux", tokenizer: "", audioVae: "" } };
    expect(() => queue.enqueue(first, [submission(first)], fibo)).toThrow(/supports video/);
    const session = queue.project(imageProject());
    session.update((current) => {
      const scene = createImageEditScene({ name: "Source", relativePath: "media/source.png", width: 512, height: 512 });
      scene.nodes[0].description = "Make the sky blue";
      scene.steps = 4;
      return { ...current, imageScene: scene };
    });
    expect(() => queue.enqueueImage(session, fiboBaseTemplate())).toThrow(/does not support image editing/);
    queue.enqueueImage(session, fibo);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, steps: 4, referencePaths: [],
      imageEdit: { sourceRelativePath: "media/source.png", edits: [{ prompt: "Make the sky blue.", referencePaths: [], feather: 0 }] } });
    expect(request.guidanceScale).toBeUndefined();
    expect(config.providerSettings.slopfab.options).toMatchObject({ modelType: "fibo2", attention: "flash2" });
    expect(config.providerSettings.slopfab.options).not.toHaveProperty("audioVae");
    expect(config.providerSettings.slopfab.options).not.toHaveProperty("tokenizer");
    await queue.cancel(queue.getSnapshot()[0].id);
  });

  it.each([false, true])("submits Ideogram JSON and image-only weights (editing: %s)", async (editing) => {
    const { queue } = setup();
    const template = createGeneratorTemplate("Ideogram local", "ideogram4.6");
    template.paths = { transformer: "ideogram", textEncoder: "qwen8b", videoVae: "flux2", audioVae: "", tokenizer: "" };
    const session = queue.project(imageProject());
    session.update(current => {
      const scene = editing ? createImageEditScene({ name: "Source", relativePath: "media/source.png", width: 512, height: 512 }) : current.imageScene!;
      scene.nodes[0].description = "A red vase";
      scene.steps = 12;
      return { ...current, imageScene: scene };
    });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, steps: 12, referencePaths: [] });
    expect(JSON.parse(request.prompt).high_level_description).toBe("A red vase");
    if (editing) expect(request.imageEdit?.edits[0].prompt).toBe(request.prompt);
    expect(request.guidanceScale).toBeUndefined();
    expect(request.negativePrompt).toBeUndefined();
    expect(config.providerSettings.slopfab.options).toMatchObject({ modelType: "ideogram4.6", attention: "flash2", textEncoder: "qwen8b" });
    expect(config.providerSettings.slopfab.options).not.toHaveProperty("audioVae");
    await queue.cancel(queue.getSnapshot()[0].id);
  });

  it.each(["ideogram4.6", "fibo2"])("sends each %s edit's pictures in citation order without duplicating the source", async modelType => {
    const { queue } = setup();
    const record = imageProject();
    let scene = createImageEditScene({ name: "Source", relativePath: "source.png", width: 512, height: 512 });
    scene.nodes[0].description = "Match @[ref:Light]";
    scene = addImageNode(scene, "image-root", "object");
    scene.nodes[1].description = "Add @[ref:Vase] lit like @[ref:Light]";
    record.config.imageScene = scene;
    record.config.references = ["Light", "Vase"].map(name => ({ id: name, name, kind: "image", description: "",
      relativePath: `${name}.png`, intendedUse: [], createdAt: record.config.createdAt }));
    queue.enqueueImage(queue.project(record), { ...template, modelType, attention: "flash2" });
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.referencePaths).toEqual(["C:/Image/Light.png"]);
    const [whole, local] = request.imageEdit!.edits;
    expect(whole.referencePaths).toEqual(request.referencePaths);
    expect(local.referencePaths).toEqual(["C:/Image/Vase.png", "C:/Image/Light.png"]);
    if (modelType === "fibo2") expect(local.prompt).toBe("Add Vase (image 2) lit like Light (image 3).");
    else expect(JSON.parse(local.prompt).instruction_caption.high_level_instruction).toBe("Add Vase (image 2) lit like Light (image 3)");
    await queue.cancel(request.jobId);
  });

  it.each([undefined, 18])("defaults new Ideogram image requests to 12 while retaining authored steps (%s)", async (steps) => {
    const { queue } = setup();
    const template = createGeneratorTemplate("Ideogram local", "ideogram4.6");
    template.paths = { transformer: "ideogram", textEncoder: "qwen8b", videoVae: "flux2", audioVae: "", tokenizer: "" };
    const session = queue.project(imageProject());
    session.update(current => ({ ...current, imageScene: steps === undefined ? undefined : { ...current.imageScene!, steps } }));
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].steps).toBe(steps ?? 12);
    expect(session.getSnapshot().config.imageScene?.steps).toBe(steps ?? 12);
    await queue.cancel(queue.getSnapshot()[0].id);
  });

  it.each([mossImageTemplate(), ...kreaImageTemplates()])("routes $name text-to-image requests and refuses video and editing work", async (base) => {
    const { queue, first } = setup();
    const moss = { ...base, sources: {}, paths: { transformer: "moss", textEncoder: "qwen", videoVae: "flux", tokenizer: base.modelType === "moss" ? "tokenizer.json" : "", audioVae: "" } };
    expect(() => queue.enqueue(first, [submission(first)], moss)).toThrow(/supports video/);
    const session = queue.project(imageProject());
    queue.enqueueImage(session, moss);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, referencePaths: [], guidanceScale: base.modelType === "moss" ? 3 : base.kreaVariant === "raw" ? 3.5 : 0 });
    expect(config.imageScene?.cfgScales?.[base.modelType]).toBe(request.guidanceScale);
    expect(request.prompt).toContain("An ocean poster");
    expect(request.prompt).not.toContain("overall_soundscape");
    expect(config.providerSettings.slopfab.options).toMatchObject({ modelType: base.modelType, attention: "flash2" });
    expect(config.providerSettings.slopfab.options).not.toHaveProperty("audioVae");
    await queue.cancel(queue.getSnapshot()[0].id);
    session.update((current) => ({ ...current, imageScene: createImageEditScene({ name: "Source", relativePath: "media/source.png", width: 512, height: 512 }, current.imageScene!) }));
    expect(() => queue.enqueueImage(session, moss)).toThrow(/does not support image editing/);
    expect(() => queue.enqueueExtendImage(session, moss, "source", { bounds: { x: 0, y: 0, width: 512, height: 512 }, prompt: "", steps: 50, seed: 1 })).toThrow(/supports image editing/);
  });
  it("captures the selected model CFG for generation and image history", async () => {
    const { queue } = setup();
    const session = queue.project(imageProject());
    session.update((current) => ({ ...current, imageScene: { ...current.imageScene!, cfgScales: { moss: 4.5, "minimax-h3": 9 }, negativePrompts: { moss: "blurry, watermark", "minimax-h3": "ignored" } } }));
    const moss = { ...mossImageTemplate(), sources: {}, paths: { transformer: "moss", textEncoder: "qwen", videoVae: "flux", tokenizer: "tokenizer.json", audioVae: "" } };
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/moss.jpg", width: 768, height: 768 });
    queue.enqueueImage(session, moss);
    session.update((current) => ({ ...current, imageScene: { ...current.imageScene!, cfgScales: { moss: 7 } } }));
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.guidanceScale).toBe(4.5);
    expect(request.negativePrompt).toBe("blurry, watermark");
    await finish(queue, request.jobId);
    const result = session.getSnapshot().config.assets.find((asset) => asset.relativePath === "media/generated/moss.jpg");
    expect(result?.imageGeneration?.scene.cfgScales?.moss).toBe(4.5);
    expect(result?.imageGeneration?.scene.negativePrompts?.moss).toBe("blurry, watermark");
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0].guidanceScale).toBeUndefined();
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0].negativePrompt).toBeUndefined();
  });
  it("captures image effects, shows calibration progress and refuses active effects on MOSS", async () => {
    const { queue } = setup();
    const session = queue.project(imageProject());
    session.update((config) => ({ ...config, imageScene: { ...config.imageScene!, generationEffects: { sharpness: { strength: 0.5 } } } }));
    expect(() => queue.enqueueImage(session, mossImageTemplate())).toThrow(/generation effects/);
    queue.enqueueImage(session, template);
    session.update((config) => ({ ...config, imageScene: { ...config.imageScene!, generationEffects: { sharpness: { strength: 1.5 } } } }));
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.generationEffects).toEqual({ sharpness: { strength: 0.5 } });
    emit("slopfab-progress", { jobId: request.jobId, stage: "calibrating", step: 3, totalSteps: 80, plannedSteps: 0, elapsedSeconds: 2 });
    expect(queue.getSnapshot()[0]).toMatchObject({ detail: "Preparing generation effects (3/80)", completionAt: null });
    await queue.cancel(request.jobId);
    expect(cancelSlopfabGeneration).toHaveBeenCalled();
  });
  it("generates an image at its own resolution and preserves the video generation canvas after reopening", async () => {
    const { queue, first } = setup();
    const original = first.getSnapshot().config;
    first.update((current) => ({ ...current, imageSettings: { resolution: "768p", aspectRatio: "1:1" } }));
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/poster.jpg", width: 768, height: 768 });
    queue.enqueueImage(first, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, canvasWidth: 768, canvasHeight: 768 });
    await finish(queue, request.jobId);
    const reopened = parseProjectConfig(JSON.parse(JSON.stringify(first.getSnapshot().config)));
    expect(reopened.imageScene?.outputAssetId).toBeTruthy();
    expect(reopened.assets.some((asset) => asset.relativePath === "media/generated/poster.jpg")).toBe(true);
    expect(reopened.generationJobs).toEqual(original.generationJobs);
    expect(reopened.timeline).toEqual(original.timeline);
    expect(reopened.settings).toEqual(original.settings);
    expect(reopened.brief).toEqual(original.brief);
    expect(reopened.assets[0].imageGeneration).toMatchObject({ resolution: "768p", aspectRatio: "1:1" });
    expect(sceneGenerationRequest(reopened.generationJobs[0], reopened, "C:/First", 20))
      .toMatchObject({ canvasWidth: 736, canvasHeight: 416 });
  });
  it.each([-1, 0, Number.MAX_SAFE_INTEGER])("saves the exact submitted image seed without changing the authored seed (%s)", async (seed) => {
    const { queue, saved } = setup();
    const record = imageProject();
    record.config.imageScene!.seed = seed;
    const session = queue.project(record);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/seed.jpg", width: 768, height: 768 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(Number.isSafeInteger(request.seed)).toBe(true);
    expect(request.seed).toBeGreaterThanOrEqual(0);
    if (seed !== -1) expect(request.seed).toBe(seed);
    expect(queue.getSnapshot()[0].settings.seed).toBe(request.seed);
    await finish(queue, request.jobId);
    const reopened = parseProjectConfig(JSON.parse(JSON.stringify(session.getSnapshot().config)));
    expect(reopened.assets[0].imageGeneration).toMatchObject({ usedSeed: request.seed, scene: { seed } });
    expect(reopened.imageScene!.seed).toBe(seed);
    expect(saved.mock.calls.at(-1)![0].config.assets[0].imageGeneration!.usedSeed).toBe(request.seed);
  });
  it.each([false, true])("queues distinct images in order without changing the viewed image (draft: %s)", async (imageDraft) => {
    const { queue } = setup();
    const record = imageProject();
    record.config.assets = ["first", "second", "third"].map((id) => ({ id, kind: "image", name: id, imageDraft,
      relativePath: `media/${id}.jpg`, mimeType: "image/jpeg", createdAt: record.config.createdAt,
      imageGeneration: imageGenerationSnapshot(record.config, "Compiled prompt", template.id) }));
    record.config.imageScene!.outputAssetId = "first";
    const session = queue.project(record);
    vi.mocked(invoke).mockImplementation(async (_command, args) => ({ relativePath: `media/${(args as { jobId: string }).jobId}.jpg`, width: 768, height: 768 }));
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    session.update((current) => restoreGeneratedImage(current, "second"));
    queue.enqueueImage(session, template);
    queue.enqueueImage(session, template);
    const [first, second] = queue.getSnapshot();
    expect(queue.getSnapshot()).toHaveLength(2);
    expect(second).toMatchObject({ imageAssetId: imageDraft ? "second" : second.id, imageDraftId: imageDraft ? "second" : second.id, status: "queued" });
    expect(session.getSnapshot().config.imageScene!.outputAssetId).toBe(second.imageDraftId);
    if (!imageDraft) {
      expect(session.getSnapshot().config.assets.slice(0, 3)).toEqual(record.config.assets);
      expect(session.getSnapshot().config.assets.find((asset) => asset.id === second.imageDraftId)).toMatchObject({ imageDraft: true, parentAssetId: "second" });
      expect(session.getSnapshot().config.assets.find((asset) => asset.id === second.imageDraftId)?.relativePath).toBeUndefined();
    }
    expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
    session.update((current) => restoreGeneratedImage(current, "third"));
    await finish(queue, first.id);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0].jobId).toBe(second.id);
    await finish(queue, second.id);
    const result = session.getSnapshot().config;
    expect(result.imageScene!.outputAssetId).toBe("third");
    expect(result.thumbnail).toBe("media/third.jpg");
    expect(result.assets.filter((asset) => [first, second].some((item) => asset.relativePath === `media/${item.id}.jpg`))).toHaveLength(2);
    // Generating again from a finished image adds to its family; a draft
    // becomes the image itself.
    expect([first, second].map((item) => result.assets.find((asset) => asset.relativePath === `media/${item.id}.jpg`)!.parentAssetId))
      .toEqual(imageDraft ? [undefined, undefined] : ["first", "second"]);
  });
  it("finishes regeneration in the current primary's family after promotion and undo", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config.assets = ["original", "chosen"].map((id) => ({ id, name: id, kind: "image", relativePath: `media/${id}.jpg`, mimeType: "image/jpeg",
      createdAt: record.config.createdAt, ...(id === "chosen" ? { parentAssetId: "original" } : {}) }));
    record.config.imageScene!.outputAssetId = "original";
    const session = queue.project(record);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/result.jpg", width: 768, height: 768 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    session.edit((current) => ({ ...current, assets: makeImagePrimary(current.assets, "chosen") }));
    const work = queue.getSnapshot()[0];
    await finish(queue, work.id);
    expect(session.getSnapshot().config.assets.find((asset) => asset.id === work.id)?.parentAssetId).toBe("chosen");
    session.undo();
    expect(session.getSnapshot().config.assets.find((asset) => asset.id === "chosen")?.parentAssetId).toBe("original");
    expect(session.getSnapshot().config.assets.find((asset) => asset.id === work.id)?.parentAssetId).toBe("original");
    session.redo();
    expect(session.getSnapshot().config.assets.find((asset) => asset.id === work.id)?.parentAssetId).toBe("chosen");
  });

  it("submits H3 Image edits with six steps and leaves the implicit source out of additional references", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene = createImageEditScene({ name: "Source", relativePath: "source.png", width: 128, height: 128 });
    record.config.imageScene.steps = 20;
    record.config.imageScene.nodes[0].description = "Use the glaze from @[ref:glaze]";
    record.config.references = [{ id: "glaze", name: "Glaze", kind: "image", relativePath: "glaze.png", description: "Blue", intendedUse: [], createdAt: record.config.createdAt }];
    const session = queue.project(record);
    queue.enqueueImage(session, { ...template, modelType: "h3_image", attention: "flash2", defaultSteps: 6 });
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.steps).toBe(6);
    expect(request.referencePaths).toEqual(["C:/Image/glaze.png"]);
    expect(request.imageEdit!.edits[0].referencePaths).toEqual(request.referencePaths);
    expect(request.imageEdit!.edits[0].prompt).toContain("Edit <Picture 1>");
    expect(request.imageEdit!.edits[0].prompt).toContain("Glaze (<Picture 2>)");
    await finish(queue, request.jobId);
  });
  it.each([false, true])("submits whole-image and local edits with separate references (compound mask: %s)", async (compound) => {
    const { queue } = setup();
    const record = imageProject();
    let scene = createImageEditScene({ name: "Source", relativePath: "media/generated/source.jpg", width: 101, height: 77 });
    scene.nodes[0].description = "Make the light warmer like @[ref:Lighting]";
    scene = addImageNode(scene, "image-root", "object");
    Object.assign(scene.nodes[1], { name: "Lasso", description: "Add a red @[ref:Balloon]", lasso: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }] });
    if (compound) scene.nodes[1].lassoContours = [[{ x: 250, y: 250 }, { x: 500, y: 250 }, { x: 250, y: 500 }]];
    record.config.imageScene = scene;
    record.config.references = ["Lighting", "Balloon"].map((name) => ({ id: name, name, kind: "image", description: name,
      relativePath: `references/${name}.png`, intendedUse: [], createdAt: record.config.createdAt,
      refmods: [{ id: name, name, relativePath: `references/${name}.safetensors`, strength: 0.75, copies: 2 }] }));
    const session = queue.project(record);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/edited.png", width: 101, height: 77 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    const steps = request.imageEdit!.edits;
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ x: 0, y: 0, width: 101, height: 77, feather: 0 });
    const outer = [{ x: 25.25, y: 19.25 }, { x: 75.75, y: 19.25 }, { x: 25.25, y: 57.75 }];
    expect(steps[1]).toMatchObject({ feather: 0, ...(compound ? { maskContours: [outer, [{ x: 37.875, y: 28.875 }, { x: 50.5, y: 28.875 }, { x: 37.875, y: 38.5 }]] } : { maskPolygon: outer }) });
    for (const [index, name] of ["Lighting", "Balloon"].entries()) {
      expect(steps[index].referencePaths).toEqual(["C:/Image/media/generated/source.jpg", `C:/Image/references/${name}.png`]);
      expect(steps[index].refmods).toEqual([{ path: `C:/Image/references/${name}.safetensors`, strength: 0.75, copies: 2 }]);
      expect(steps[index].prompt).toContain(`<Subject 1> is ${name}, providing appearance from <Picture 2>`);
    }
    expect(request.referencePaths).toEqual(steps[0].referencePaths);
    expect(request.refmods).toEqual(steps[0].refmods);
    expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0].imageEdit).toEqual(request.imageEdit);
    await finish(queue, request.jobId);
    const result = parseProjectConfig(JSON.parse(JSON.stringify(session.getSnapshot().config)));
    expect(result.assets[1].imageGeneration!.references.map((reference) => reference.id)).toEqual(["Lighting", "Balloon"]);
    expect(result.imageScene!.nodes).toHaveLength(1);
    expect(result.imageScene!.nodes[0].description).toBe("");
    expect(result.assets[1].imageGeneration!.scene.nodes).toEqual(scene.nodes);
    expect(restoreGeneratedImage(result, result.assets[0].id).imageScene!.nodes).toMatchObject([{ description: "" }]);
    expect(result.assets[0].imageEditing).toBeUndefined();
  });
  it("submits ordered inpainting as one job, saves a child PNG, and retains its edit recipe", async () => {
    const { queue } = setup();
    const record = imageProject();
    let scene = createImageEditScene({ name: "Source", relativePath: "media/generated/source.jpg", width: 101, height: 77 });
    for (const description of ["A red balloon like @[ref:balloon]", "A blue boat beside @[ref:balloon]"]) {
      scene = addImageNode(scene, "image-root", "object");
      scene.nodes.at(-1)!.description = description;
    }
    record.config.imageScene = scene;
    record.config.references = [{ id: "balloon", kind: "image", name: "Balloon", description: "Red satin", relativePath: "references/balloon.png", intendedUse: [], createdAt: record.config.createdAt }];
    const session = queue.project(record);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/edited.png", width: 101, height: 77 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.referencePaths).toEqual(["C:/Image/media/generated/source.jpg", "C:/Image/references/balloon.png"]);
    expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0].referencePaths).toEqual(request.referencePaths);
    for (const edit of request.imageEdit!.edits) {
      expect(edit.prompt).toContain("<Picture 1> is the original source image");
      expect(edit.prompt).toContain("<Subject 1> is Balloon, providing appearance from <Picture 2>");
    }
    const draftId = session.getSnapshot().config.imageScene!.outputAssetId!;
    expect(session.getSnapshot().config.assets[1]).toMatchObject({ id: draftId, imageDraft: true });
    expect(request).toMatchObject({ stillImage: true, frames: 1, canvasWidth: 101, canvasHeight: 77, imageEdit: { sourceRelativePath: "media/generated/source.jpg", regionSize: { width: 128, height: 96 }, edits: [
      { prompt: expect.stringContaining("A red balloon"), x: 25, y: 19, width: 51, height: 39 },
      { prompt: expect.stringContaining("A blue boat"), x: 25, y: 19, width: 51, height: 39 },
    ] } });
    await finish(queue, request.jobId);
    expect(invoke).toHaveBeenCalledWith("save_generated_image", { folderPath: record.folderPath, jobId: request.jobId, format: "png" });
    const result = session.getSnapshot().config;
    expect(result.imageScene!.nodes).toHaveLength(1);
    expect(result.assets).toHaveLength(2);
    expect(result.assets[0]).toMatchObject({ relativePath: "media/generated/source.jpg" });
    expect(result.assets[1]).toMatchObject({ id: draftId, imageDraft: false, relativePath: "media/generated/edited.png", parentAssetId: result.assets[0].id });
    expect(result.imageScene!.outputAssetId).toBe(draftId);
    expect(result.imageScene).toMatchObject({ rootType: "image", sourceImage: { relativePath: "media/generated/edited.png" } });
    expect(result.assets[1]).toMatchObject({ mimeType: "image/png", imageGeneration: { scene, prompt: expect.stringContaining("Edit 2 (25, 19, 51, 39)") } });
    expect(result.assets[1].imageGeneration!.scene.nodes).toEqual(scene.nodes);
    expect(restoreGeneratedImage(result, result.assets[0].id).imageScene!.nodes).toMatchObject([{ description: "" }]);
    expect(result.assets[0].imageEditing).toBeUndefined();
    expect(releaseRendered).toHaveBeenCalledWith(request.jobId);
  });
  it("submits the selected image edit resolution, steps and seed to planning and generation", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene = createImageEditScene({ name: "Source", relativePath: "media/source.png", width: 1001, height: 809 });
    Object.assign(record.config.imageScene, { steps: 32, seed: 123456, outputSize: { width: 672, height: 544 } });
    record.config.imageScene.nodes[0].description = "Warm up the lighting";
    const session = queue.project(record);
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const expected = { steps: 32, seed: 123456, canvasWidth: 1001, canvasHeight: 809,
      imageEdit: { sourceRelativePath: "media/source.png", regionSize: { width: 672, height: 544 }, edits: [expect.objectContaining({ x: 0, y: 0, width: 1001, height: 809, feather: 0 })] } };
    expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0]).toMatchObject(expected);
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request).toMatchObject(expected);
    await queue.cancel(request.jobId);
  });
  it("reruns an edit with fresh random seeds and changed prompts as children of the original", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene = createImageEditScene({ name: "Original", relativePath: "media/source.png", width: 1001, height: 809 });
    record.config.imageScene.outputSize = { width: 672, height: 544 };
    record.config.imageScene.nodes[0].description = "Warm up the lighting";
    let seed = 100;
    vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => { (array as Uint32Array).set([0, ++seed]); return array; });
    const session = queue.project(record);
    for (let index = 0; index < 3; index++) {
      if (index > 0) session.update((config) => ({ ...config, imageScene: { ...structuredClone(record.config.imageScene!), outputAssetId: config.assets[0].id,
        nodes: record.config.imageScene!.nodes.map((node) => ({ ...node, description: index === 2 ? "Make it moonlit" : "Warm up the lighting" })) } }));
      const previous = structuredClone(session.getSnapshot().config.assets.filter((asset) => !asset.imageDraft));
      queue.enqueueImage(session, template);
      await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(index + 1));
      const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[index][0];
      expect(request).toMatchObject({ seed: 101 + index, canvasWidth: 1001, canvasHeight: 809,
        imageEdit: { sourceRelativePath: "media/source.png", edits: [expect.objectContaining({ prompt: expect.stringContaining(index === 2 ? "Make it moonlit" : "Warm up the lighting") })] } });
      vi.mocked(invoke).mockResolvedValue({ relativePath: `media/edited-${index}.png`, width: 672, height: 544 });
      await finish(queue, request.jobId);
      const config = parseProjectConfig(JSON.parse(JSON.stringify(session.getSnapshot().config)));
      expect(config.assets).toHaveLength(index + 2);
      expect(config.assets.slice(0, previous.length)).toEqual(previous);
      expect(config.assets[0]).toMatchObject({ name: "Original", relativePath: "media/source.png", width: 1001, height: 809 });
      expect(config.assets.slice(1).every((asset) => asset.parentAssetId === config.assets[0].id && !asset.imageDraft)).toBe(true);
      expect(config.imageScene!.nodes[0].description).toBe("");
      expect(config.imageScene!.sourceImage?.relativePath).toBe(`media/edited-${index}.png`);
      session.update(() => restoreGeneratedImage(config, config.assets[0].id));
      expect(session.getSnapshot().config.imageScene).toMatchObject({ seed: -1, sourceImage: { relativePath: "media/source.png" } });
      expect(session.getSnapshot().config.imageScene!.nodes[0].description).toBe("");
      expect(session.getSnapshot().config.assets).toHaveLength(index + 2);
    }
  });
  it.each(["browse", "modify", "cancel"])("keeps editing versions available during generation: %s", async (action) => {
    const { queue } = setup();
    const record = imageProject();
    record.config.imageScene = addImageNode(createImageEditScene({ name: "Source", relativePath: "media/generated/source.jpg", width: 101, height: 77 }), "image-root", "object");
    record.config.imageScene.nodes[1].description = "A red balloon";
    record.config.assets = [{ id: "original", name: "Original", kind: "image", relativePath: "media/generated/source.jpg", width: 101, height: 77, mimeType: "image/jpeg", createdAt: record.config.createdAt }];
    const session = queue.project(record);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/edited.png", width: 101, height: 77 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const id = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].jobId;
    const draftId = session.getSnapshot().config.imageScene!.outputAssetId!;
    if (action === "modify") session.update((config) => ({ ...config, imageScene: { ...config.imageScene!, nodes: config.imageScene!.nodes.map((node) => node.kind === "object" ? { ...node, description: "A blue balloon" } : node) } }));
    else session.update((config) => restoreGeneratedImage(config, "original"));
    if (action === "cancel") {
      await queue.cancel(id);
      emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Cancelled" });
      expect(session.getSnapshot().config.assets.find((asset) => asset.id === draftId)?.imageDraft).toBe(true);
      session.update((config) => restoreGeneratedImage(config, draftId));
      expect(session.getSnapshot().config.imageScene!.nodes[1].description).toBe("A red balloon");
      expect(invoke).not.toHaveBeenCalledWith("save_generated_image", expect.anything());
      return;
    }
    await finish(queue, id);
    const config = session.getSnapshot().config;
    expect(config.assets.find((asset) => asset.id === draftId)).toMatchObject({ imageDraft: false, relativePath: "media/generated/edited.png" });
    if (action === "browse") {
      expect(config.imageScene!.outputAssetId).toBe("original");
      expect(config.assets).toHaveLength(2);
      session.update((current) => restoreGeneratedImage(current, draftId));
      expect(session.getSnapshot().config.imageScene!.nodes[0].description).toBe("");
    } else {
      expect(config.imageScene!.outputAssetId).not.toBe(draftId);
      expect(config.assets.filter((asset) => asset.imageDraft)).toHaveLength(1);
      expect(config.imageScene!.nodes[1].description).toBe("A blue balloon");
    }
    expect(parseProjectConfig(JSON.parse(JSON.stringify(config))).assets).toEqual(config.assets);
  });
  it("replaces an empty-image draft with its generated JPEG", async () => {
    const { queue } = setup();
    const record = imageProject();
    record.config = createEmptyImage(record.config, template.id);
    record.config.imageScene!.nodes[0].description = "A forest";
    const draftId = record.config.imageScene!.outputAssetId;
    const session = queue.project(record);
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/forest.jpg", width: 768, height: 768 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.imageEdit).toBeUndefined();
    await finish(queue, request.jobId);
    const config = session.getSnapshot().config;
    expect(config.assets).toHaveLength(1);
    expect(config.assets[0]).toMatchObject({ id: draftId, imageDraft: false, relativePath: "media/generated/forest.jpg", mimeType: "image/jpeg" });
    expect(config.imageScene!.nodes[0].description).toBe("A forest");
    expect(config.imageScene!.outputAssetId).toBe(draftId);
  });
  it("forwards selected refmods to still-image planning and generation with their strength and copies", async () => {
    const { queue } = setup();
    const project = imageProject();
    project.config.references = [{ id: "person", kind: "text", name: "Person", description: "", intendedUse: [], createdAt: project.config.createdAt, refmods: [
      { id: "identity", name: "Identity", relativePath: "references/person.safetensors", strength: 0.75, copies: 2 },
      { id: "outfit", name: "Outfit", sourcePath: "D:/Refmods/outfit.safetensors", strength: 1, copies: 1 },
      { id: "disabled", name: "Disabled", sourcePath: "D:/Refmods/off.safetensors", strength: 0, copies: 3 },
    ] }];
    project.config.imageScene!.nodes[0].description += " with @[ref:person]";
    queue.enqueueImage(queue.project(project), template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, referencePaths: [], refmods: [
      { path: "C:/Image/references/person.safetensors", strength: 0.75, copies: 2 },
      { path: "D:/Refmods/outfit.safetensors", strength: 1, copies: 1 },
    ] });
    expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0].refmods).toEqual(request.refmods);
    await queue.cancel(request.jobId);
  });
  it("submits the complete debug prompt with project look and ordered reference pictures", async () => {
    const { queue } = setup();
    const project = imageProject();
    project.config.settings.defaultLook = "watercolor";
    project.config.imageScene!.style.mode = "photo";
    project.config.references = [{ id: "ocean", kind: "image", name: "Ocean", description: "Turquoise water", relativePath: "references/ocean.png", intendedUse: [], createdAt: project.config.createdAt }];
    project.config.imageScene!.nodes[0].description += " over @[ref:ocean]";
    const preview = compileImagePrompt(project.config).prompt;
    queue.enqueueImage(queue.project(project), template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const request = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0];
    expect(request.prompt).toBe(preview);
    expect(request.prompt).toContain("Watercolor visual style");
    expect(request.prompt).toContain("<Subject 1> is Ocean, providing appearance from <Picture 1>. Turquoise water.");
    expect(request.prompt).toMatch(/overall_soundscape: N\/A\n\nnon_diegetic_music: N\/A$/);
    expect(request.referencePaths).toEqual(["C:/Image/references/ocean.png"]);
    await queue.cancel(request.jobId);
  });
  it("generates one native still, preserves ongoing edits, saves full-size JPEG, and releases frames", async () => {
    const { queue } = setup(); const session = queue.project(imageProject());
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/still.jpg", width: 768, height: 768 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    const [request, config] = vi.mocked(enqueueSlopfabGeneration).mock.calls[0];
    expect(request).toMatchObject({ stillImage: true, frames: 1, canvasWidth: 768, canvasHeight: 768 });
    expect(config.providerSettings.slopfab.options.transformer).toBe("C:/h3.safetensors");
    session.update((current) => ({ ...current, settings: { ...current.settings, resolution: "1344p", aspectRatio: "1:1" }, imageScene: { ...current.imageScene!, background: "Edited during generation" } }));
    await finish(queue, queue.getSnapshot().find((item) => item.kind === "image")!.id);
    expect(invoke).toHaveBeenCalledWith("save_generated_image", { folderPath: "C:/Image", jobId: request.jobId });
    const saved = session.getSnapshot().config;
    expect(saved.imageScene?.background).toBe("Edited during generation");
    expect(saved.imageScene?.outputAssetId).not.toBe(request.jobId);
    expect(saved.assets.find((asset) => asset.id === saved.imageScene?.outputAssetId)).toMatchObject({ imageDraft: true, imageGeneration: { scene: { background: "Edited during generation" } } });
    expect(saved.assets[0]).toMatchObject({ kind: "image", mimeType: "image/jpeg", relativePath: "media/generated/still.jpg", width: 768, height: 768 });
    expect(saved.assets[0].imageGeneration).toMatchObject({ resolution: "768p", aspectRatio: "1:1", prompt: request.prompt, generatorTemplateId: template.id });
    expect(saved.assets[0].imageGeneration!.scene.background).not.toBe("Edited during generation");
    expect(saved.assets[0].imageGeneration!.scene.outputAssetId).toBeNull();
    expect(saved.settings.resolution).toBe("1344p");
    expect(saved.generationJobs).toHaveLength(0);
    expect(saveGeneratedScene).not.toHaveBeenCalled();
    expect(releaseRendered).toHaveBeenCalledWith(request.jobId);
    expect(parseProjectConfig(JSON.parse(JSON.stringify(saved))).imageScene).toEqual(saved.imageScene);
    expect(parseProjectConfig(JSON.parse(JSON.stringify(saved))).assets[0]).toMatchObject({ width: 768, height: 768 });
    expect(parseProjectConfig(JSON.parse(JSON.stringify(saved))).assets[0].imageGeneration).toEqual(saved.assets[0].imageGeneration);
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    const nextRequest = vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0];
    expect(nextRequest).toMatchObject({ canvasWidth: 1344, canvasHeight: 1344 });
    await queue.cancel(nextRequest.jobId);
  });
  it("serializes image and video work and allows cancellation before native submission", async () => {
    const { queue, first } = setup(); const session = queue.project(imageProject());
    queue.enqueue(first, [submission(first)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    queue.enqueueImage(session, template);
    const image = queue.getSnapshot().find((item) => item.kind === "image")!;
    expect(image.status).toBe("queued");
    await queue.cancel(image.id);
    expect(queue.getSnapshot().find((item) => item.id === image.id)?.status).toBe("cancelled");
    await finish(queue, queue.getSnapshot()[0].id);
    expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
    expect(session.getSnapshot().config.assets).toHaveLength(1);
    expect(session.getSnapshot().config.assets[0]).toMatchObject({ id: image.imageDraftId, imageDraft: true });
    expect(session.getSnapshot().config.assets[0].relativePath).toBeUndefined();
  });
  it("retains the saved image for retry when writing the project fails", async () => {
    const { queue, saved } = setup(); const session = queue.project(imageProject());
    vi.mocked(invoke).mockResolvedValue({ relativePath: "media/generated/still.jpg", width: 768, height: 768 });
    queue.enqueueImage(session, template);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    saved.mockRejectedValueOnce(new Error("Disk unavailable"));
    const id = queue.getSnapshot().find((item) => item.kind === "image")!.id;
    emit("slopfab-job", { jobId: id, state: "framesReady", detail: "Ready" });
    await waitFor(() => expect(queue.getSnapshot().find((item) => item.id === id)?.needsSave).toBe(true));
    expect(session.getSnapshot().config.imageScene?.outputAssetId).toBe(id);
    expect(releaseRendered).toHaveBeenCalledWith(id);
    await queue.retrySave(id);
    expect(queue.getSnapshot().find((item) => item.id === id)).toMatchObject({ status: "completed", needsSave: false });
  });
});

describe("application work queue", () => {
  it("prepares video inputs for both planning and generation and releases them after completion", async () => {
    const { queue, first } = setup();
    const next = submission(first);
    next.request.referenceVideos = [{ name: "Motion", sourcePath: "C:/motion.mp4", startSeconds: 1, durationSeconds: 2, includeAudio: true }];
    queue.enqueue(first, [next]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
    expect(prepareReferenceVideos).toHaveBeenCalledOnce();
    expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0].referenceVideoIds).toEqual(["video-1"]);
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].referenceVideoIds).toEqual(["video-1"]);
    await finish(queue, queue.getSnapshot()[0].id);
    await waitFor(() => expect(releaseReferenceVideos).toHaveBeenCalledWith(["video-1"]));
  });

  it("releases prepared video inputs when planning fails", async () => {
    const { queue, first } = setup();
    const next = submission(first);
    next.request.referenceVideos = [{ name: "Motion", sourcePath: "C:/motion.mp4", startSeconds: 0, durationSeconds: 2, includeAudio: false }];
    vi.mocked(resolveSlopfabPlan).mockRejectedValueOnce(new Error("Reference limit exceeded"));
    queue.enqueue(first, [next]);
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("failed"));
    expect(releaseReferenceVideos).toHaveBeenCalledWith(["video-1"]);
    expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
  });

  it("keeps the captured source, overlap and edge after reordering, and uses freshly saved latents", async () => {
    const { queue, first } = setup();
    first.update((config) => ({ ...config, generationJobs: [config.generationJobs[0], { ...config.generationJobs[0], id: "linked", sceneType: "continue", continuationSceneId: config.generationJobs[0].id }] }));
    const source = submission(first);
    const linked = { ...submission(first), job: first.getSnapshot().config.generationJobs[1], request: { ...source.request, previousSceneId: source.job.id, continuationFrom: "start" as const, continuationOverlapFrames: 39, referencePaths: ["subject.png"] } };
    queue.enqueue(first, [source]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    queue.enqueue(first, [linked]);
    first.update((config) => ({ ...config, generationJobs: [...config.generationJobs].reverse() }));
    expect(saveSceneLastFrame).not.toHaveBeenCalled();
    await finish(queue, queue.getSnapshot()[0].id);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    expect(saveSceneLastFrame).not.toHaveBeenCalled();
    const latentPath = `latents/${queue.getSnapshot()[0].id}.safetensors`;
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0]).toMatchObject({ referencePaths: ["subject.png"], continuationRelativePath: latentPath,
      continuationFrom: "start", continuationOverlapFrames: 39, continuationSourceFrames: 120 });
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[1][2]).toBe("C:/First");
    await finish(queue, queue.getSnapshot()[1].id);
    const snapshot = JSON.parse(first.getSnapshot().config.generationJobs[0].generationSnapshot!);
    expect(snapshot.previousSceneId).toBe(source.job.id);
    expect(snapshot.continuationRelativePath).toBe(latentPath);
    expect(snapshot).toMatchObject({ continuationFrom: "start", continuationOverlapFrames: 39, continuationSourceFrames: 120 });
    expect(parseProjectConfig(JSON.parse(JSON.stringify(first.getSnapshot().config))).generationJobs[0].latentRelativePath)
      .toBe(`latents/${queue.getSnapshot()[1].id}.safetensors`);
  });

  it("asks for regeneration when an older completed scene has no latent archive", async () => {
    const { queue, first } = setup();
    first.update((config) => ({ ...config, generationJobs: [
      { ...config.generationJobs[0], status: "completed", outputRelativePath: "media/generated/old.mp4" },
      { ...config.generationJobs[0], id: "linked", usePreviousSceneLastFrame: true },
    ] }));
    const source = submission(first);
    queue.enqueue(first, [{ ...source, job: first.getSnapshot().config.generationJobs[1], request: { ...source.request, previousSceneId: source.job.id } }]);
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("failed"));
    expect(queue.getSnapshot()[0].error).toContain("save its latents");
    expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
  });

  it("saves the full End continuation and its exact scene ranges without replacing the original source", async () => {
    const { queue, first } = setup();
    first.update((config) => ({ ...config, generationJobs: [config.generationJobs[0], { ...config.generationJobs[0], id: "continued" }] }));
    const source = submission(first);
    vi.mocked(resolveSlopfabPlan).mockResolvedValueOnce({ ...plan, alignedFrames: 124 } as Awaited<ReturnType<typeof resolveSlopfabPlan>>);
    vi.mocked(saveGeneratedScene).mockResolvedValueOnce({ relativePath: "media/source.mp4", durationMs: 5167, bytes: 10, hasAudio: true, note: null })
      .mockResolvedValueOnce({ relativePath: "media/joined.mp4", durationMs: 10125, bytes: 20, hasAudio: true, note: null });
    queue.enqueue(first, [source, { ...source, job: first.getSnapshot().config.generationJobs[1], request: {
      ...source.request, frames: 119, previousSceneId: source.job.id, continuationFrom: "end", continuationOverlapFrames: 39,
    } }]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    await finish(queue, queue.getSnapshot()[0].id);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    const sourceLatents = `latents/${queue.getSnapshot()[0].id}.safetensors`;
    expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[1][0]).toMatchObject({ continuationRelativePath: sourceLatents, continuationFrom: "end", continuationOverlapFrames: 39 });
    await finish(queue, queue.getSnapshot()[1].id);
    const saved = parseProjectConfig(JSON.parse(JSON.stringify(first.getSnapshot().config)));
    expect(saved.assets[0]).toMatchObject({ relativePath: "media/source.mp4", durationMs: 5167 });
    expect(saved.assets[1]).toMatchObject({ relativePath: "media/joined.mp4", durationMs: 10125, hasAudio: true, sceneSegments: [
      { sceneId: source.job.id, latentRelativePath: sourceLatents, startFrame: 0, frameCount: 124 },
      { sceneId: "continued", startFrame: 124, frameCount: 119 },
    ] });
  });

  it("fails a dependent scene if the previous generation fails, even when an older video exists", async () => {
    const { queue, first } = setup();
    first.update((config) => ({ ...config, generationJobs: [{ ...config.generationJobs[0], outputRelativePath: "media/generated/old.mp4" }, { ...config.generationJobs[0], id: "linked", usePreviousSceneLastFrame: true }] }));
    const source = submission(first);
    queue.enqueue(first, [source, { ...source, job: first.getSnapshot().config.generationJobs[1], request: { ...source.request, previousSceneId: source.job.id } }]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    emit("slopfab-job", { jobId: queue.getSnapshot()[0].id, state: "failed", detail: "Render failed" });
    await waitFor(() => expect(queue.getSnapshot()[1].status).toBe("failed"));
    expect(queue.getSnapshot()[1].error).toContain("selected source scene");
    expect(saveSceneLastFrame).not.toHaveBeenCalled();
    expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1);
  });

  it("starts and advances generations while a weight download remains in progress", async () => {
    let finishDownload: () => void = () => undefined;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "weight_download_hardware") return [];
      if (command === "download_weight") return new Promise<string>((resolve) => { finishDownload = () => resolve("C:/weights/model"); });
    });
    const downloading = downloadTemplateWeights("minimax-h3-original");
    try {
      await waitFor(() => expect(invoke).toHaveBeenCalledWith("download_weight", expect.anything()));
      const { queue, first, second } = setup();
      queue.enqueue(first, [submission(first)]);
      queue.enqueue(second, [submission(second)]);
      await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
      expect(getWeightDownloadState()?.active).toBe(true);
      expect(queue.getSnapshot()).toHaveLength(2);
      await finish(queue, queue.getSnapshot()[0].id);
      await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
      expect(getWeightDownloadState()?.active).toBe(true);
    } finally {
      vi.mocked(invoke).mockResolvedValue("C:/weights/model");
      finishDownload();
      await downloading;
    }
  });
  it("blocks app updates for unsaved sessions and allows them after a successful save", async () => {
    const { queue, first } = setup();
    expect(queue.updateBlockReason()).toBeNull();
    first.update((config) => ({ ...config, name: "Unsaved title" }));
    expect(queue.updateBlockReason()).toContain("Save your project");
    await first.save();
    expect(queue.updateBlockReason()).toBeNull();
  });
  it("isolates identical scene IDs across projects and freezes inputs before any asynchronous preparation", async () => {
    const { queue, first, second } = setup();
    saveEngineSettings({ ...EMPTY_ENGINE_SETTINGS, transformer: "C:/original-model" });
    const next = submission(second);
    queue.enqueue(first, [submission(first)]);
    queue.enqueue(second, [next]);
    const [a, b] = queue.getSnapshot();
    expect(a.id).not.toBe(b.id);
    expect(a.sceneId).toBe(b.sceneId);
    expect(b.status).toBe("queued");
    next.request.prompt = "Mutated input";
    next.request.referencePaths.push("C:/other.png");
    second.update((current) => ({ ...current, name: "Edited later", settings: { ...current.settings, resolution: "1344p" }, generationJobs: current.generationJobs.map((job) => ({ ...job, soundscape: "Rain added later", steps: 30 })) }));
    saveEngineSettings({ ...EMPTY_ENGINE_SETTINGS, transformer: "C:/different-model" });
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    await finish(queue, a.id);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    const [request, frozen] = vi.mocked(enqueueSlopfabGeneration).mock.calls[1];
    expect(request).toMatchObject({ jobId: b.id, prompt: "Original prompt", steps: 12, canvasWidth: 736, referencePaths: ["C:/reference.png"] });
    expect(frozen.name).toBe("Second");
    expect(frozen.settings.resolution).toBe("416p");
    expect(JSON.stringify(frozen.providerSettings)).toContain("C:/original-model");
    await finish(queue, b.id);
    expect(saveGeneratedScene).toHaveBeenLastCalledWith(expect.objectContaining({ folderPath: "C:/Second", jobId: b.id, thumbnailJobId: b.sceneId }));
    expect(second.getSnapshot().config.name).toBe("Edited later");
    expect(second.getSnapshot().config.generationJobs[0]).toMatchObject({ status: "completed", steps: 30, soundscape: "Rain added later", generationSnapshot: "submitted settings" });
    expect(second.getSnapshot().config.assets[0]).toMatchObject({ id: `asset-${b.sceneId}`, relativePath: "media/generated/result.mp4", width: 736, height: 416, durationMs: 5000 });
    expect(parseProjectConfig(second.getSnapshot().config)).toBeTruthy();
  });

  it("cancels queued work immediately and never submits it to the engine", async () => {
    const { queue, first, second } = setup();
    queue.enqueue(first, [submission(first)]);
    queue.enqueue(second, [submission(second)]);
    const [a, b] = queue.getSnapshot();
    await queue.cancel(b.id);
    expect(queue.getSnapshot()[1].status).toBe("cancelled");
    expect(second.getSnapshot().config.generationJobs[0].status).toBe("cancelled");
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    await finish(queue, a.id);
    expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1);
    expect(cancelSlopfabGeneration).not.toHaveBeenCalled();
  });

  it("cancels during planning without a late enqueue", async () => {
    let planned!: (value: Awaited<ReturnType<typeof resolveSlopfabPlan>>) => void;
    vi.mocked(resolveSlopfabPlan).mockImplementationOnce(() => new Promise((resolve) => { planned = resolve; }));
    const { queue, first } = setup();
    queue.enqueue(first, [submission(first)]);
    await waitFor(() => expect(resolveSlopfabPlan).toHaveBeenCalled());
    await queue.cancel(queue.getSnapshot()[0].id);
    planned(plan as Awaited<ReturnType<typeof resolveSlopfabPlan>>);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
  });

  it("cancels a render even when cancellation races with the native enqueue acknowledgement", async () => {
    let accepted!: () => void;
    vi.mocked(enqueueSlopfabGeneration).mockImplementationOnce(() => new Promise((resolve) => { accepted = resolve; }));
    const { queue, first } = setup();
    queue.enqueue(first, [submission(first)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalled());
    const id = queue.getSnapshot()[0].id;
    await queue.cancel(id);
    accepted();
    await waitFor(() => expect(cancelSlopfabGeneration).toHaveBeenCalledWith(id));
    emit("slopfab-job", { jobId: id, state: "cancelled", detail: "Stopped" });
    expect(queue.getSnapshot()[0].status).toBe("cancelled");
  });

  it("waits for encoding and project persistence, and encodes duplicate completion events only once", async () => {
    let encoded!: (value: Awaited<ReturnType<typeof saveGeneratedScene>>) => void;
    vi.mocked(saveGeneratedScene).mockImplementationOnce(() => new Promise((resolve) => { encoded = resolve; }));
    const { queue, first, second, saved } = setup();
    queue.enqueue(first, [submission(first)]);
    queue.enqueue(second, [submission(second)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    const id = queue.getSnapshot()[0].id;
    emit("slopfab-job", { jobId: id, state: "framesReady" });
    emit("slopfab-job", { jobId: id, state: "framesReady" });
    expect(saveGeneratedScene).toHaveBeenCalledTimes(1);
    expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot()[0].status).toBe("encoding");
    let persisted!: (record: ProjectRecord) => void;
    saved.mockImplementationOnce(() => new Promise((resolve) => { persisted = resolve; }));
    encoded({ relativePath: "media/generated/finished.mp4", bytes: 100, note: "Saved without sound" });
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
    expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1);
    persisted({ ...first.record, config: first.getSnapshot().config });
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    expect(first.getSnapshot().config.generationJobs[0].error).toBe("Saved without sound");
  });

  it("moves on after a failure, ignores stale events, and can retry a failed project save without rerendering", async () => {
    const { queue, first, second, saved } = setup();
    queue.enqueue(first, [submission(first)]);
    queue.enqueue(second, [submission(second)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    const [a, b] = queue.getSnapshot();
    emit("slopfab-job", { jobId: a.id, state: "failed", detail: "Missing weights" });
    emit("slopfab-progress", { jobId: a.id, step: 5, totalSteps: 10 });
    expect(first.getSnapshot().config.generationJobs[0].status).toBe("failed");
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(2));
    saved.mockRejectedValueOnce(new Error("Project file locked"));
    emit("slopfab-job", { jobId: b.id, state: "framesReady" });
    await waitFor(() => expect(queue.getSnapshot()[1].needsSave).toBe(true));
    queue.clearFinished();
    expect(queue.getSnapshot()).toHaveLength(1);
    await queue.retrySave(b.id);
    expect(queue.getSnapshot()[0]).toMatchObject({ status: "completed", needsSave: false });
    expect(saveGeneratedScene).toHaveBeenCalledTimes(1);
  });

  it("fills the first 8% over ten seconds even with repeated or silent loading updates", async () => {
    const { queue, first } = setup();
    vi.useFakeTimers();
    const [jobId] = queue.enqueue(first, [submission(first)]);
    const loading = { jobId, stage: "starting", step: 0, totalSteps: 0 };
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce();
      expect(queue.getSnapshot()[0].progress).toBe(0);
      vi.advanceTimersByTime(2_000);
      expect(queue.getSnapshot()[0].progress).toBeCloseTo(0.016);
      emit("slopfab-progress", { ...loading, stage: "transformerLoad", totalSteps: 12, step: -1 });
      vi.advanceTimersByTime(3_000);
      expect(queue.getSnapshot()[0].progress).toBeCloseTo(0.04, 5);
      expect(first.getSnapshot().config.generationJobs[0].progress).toBeCloseTo(0.04, 5);
      vi.advanceTimersByTime(5_000);
      expect(queue.getSnapshot()[0].progress).toBe(0.08);
      emit("slopfab-progress", loading);
      vi.advanceTimersByTime(10_000);
      expect(first.getSnapshot().config.generationJobs[0].progress).toBe(0.08);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
    await finish(queue, jobId);
  });

  it("immediately hands off startup progress to counted steps and never rewinds", async () => {
    const { queue, first } = setup();
    vi.useFakeTimers();
    const [jobId] = queue.enqueue(first, [submission(first)]);
    try {
      await vi.advanceTimersByTimeAsync(0);
      emit("slopfab-progress", { jobId, stage: "starting", step: 0, totalSteps: 0 });
      vi.advanceTimersByTime(1_000);
      emit("slopfab-progress", { jobId, stage: "denoising", step: 1, totalSteps: 10 });
      expect(queue.getSnapshot()[0].progress).toBeCloseTo(0.196, 5);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(10_000);
      expect(first.getSnapshot().config.generationJobs[0].progress).toBeCloseTo(0.196, 5);
    } finally { vi.useRealTimers(); }
    await finish(queue, jobId);
  });

  it("stops the startup clock when a generation is cancelled", async () => {
    const { queue, first } = setup();
    vi.useFakeTimers();
    const [jobId] = queue.enqueue(first, [submission(first)]);
    try {
      await vi.advanceTimersByTimeAsync(0);
      emit("slopfab-progress", { jobId, stage: "starting", step: 0, totalSteps: 0 });
      vi.advanceTimersByTime(1_000);
      await queue.cancel(jobId);
      emit("slopfab-job", { jobId, state: "cancelled", detail: "Stopped" });
      vi.advanceTimersByTime(10_000);
      expect(queue.getSnapshot()[0]).toMatchObject({ status: "cancelled", progress: 0.008 });
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("preserves monotonic progress and clears the estimate when encoding begins", async () => {
    const { queue, first } = setup();
    queue.enqueue(first, [submission(first)]);
    await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
    const id = queue.getSnapshot()[0].id;
    emit("slopfab-progress", { jobId: id, stage: "denoising", step: 40, totalSteps: 50 });
    const progress = queue.getSnapshot()[0].progress;
    emit("slopfab-progress", { jobId: id, stage: "audioDecode", step: 0, totalSteps: 0 });
    emit("slopfab-job", { jobId: id, state: "queued" });
    expect(queue.getSnapshot()[0]).toMatchObject({ progress, status: "generating" });
    expect(progress).toBeGreaterThan(0.7);
    await finish(queue, id);
    expect(queue.getSnapshot()[0].completionAt).toBeNull();
  });

  it("rejects duplicate submissions and prevents deletion of a project with unfinished work", () => {
    const { queue, first } = setup();
    queue.enqueue(first, [submission(first), submission(first)]);
    expect(queue.getSnapshot()).toHaveLength(1);
    expect(() => queue.forgetProject(first.record)).toThrow(/Cancel or finish/);
    expect(queue.project(first.record)).toBe(first);
  });

  it("does not revive cancelled work when a late rendered event arrives", async () => {
    const { queue, first, second } = setup();
    queue.enqueue(first, [submission(first)]);
    queue.enqueue(second, [submission(second)]);
    const id = queue.getSnapshot()[1].id;
    await queue.cancel(id);
    emit("slopfab-job", { jobId: id, state: "framesReady" });
    expect(releaseRendered).toHaveBeenCalledWith(id);
    expect(saveGeneratedScene).not.toHaveBeenCalled();
  });
  it("exports a reference as a refmod after preparing its clip, without planning a generation", async () => {
    const { queue, first } = setup();
    first.update((config) => ({ ...config, references: [{
      id: "ref-walk", kind: "video", name: "Walk", description: "A brisk walk", intendedUse: [], createdAt: config.createdAt,
      sourcePath: "D:/clips/walk.mp4", video: { startSeconds: 1, durationSeconds: 4, includeAudio: true },
      images: [{ id: "front", name: "front", relativePath: "references/front.png" }],
    }] }));
    let exported: Record<string, unknown> | undefined;
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "export_reference_refmod") exported = structuredClone(payload as Record<string, unknown>);
    });
    queue.exportReferenceRefmod(first, "ref-walk", "D:/out/walk.safetensors");
    const item = () => queue.getSnapshot().find((candidate) => candidate.kind === "refmod")!;
    expect(item()).toMatchObject({ title: "Refmod · Walk", sceneId: "ref-walk" });
    await waitFor(() => expect(item()).toMatchObject({ status: "completed", detail: "Refmod saved" }));
    expect(exported).toMatchObject({
      outputPath: "D:/out/walk.safetensors", name: "Walk", description: "A brisk walk",
      request: { jobId: item().id, referencePaths: ["C:/First/references/front.png"], referenceVideoIds: ["video-1"] },
    });
    expect(resolveSlopfabPlan).not.toHaveBeenCalled();
    expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
    await waitFor(() => expect(releaseReferenceVideos).toHaveBeenCalledWith(["video-1"]));
  });
  it("refuses refmod exports without media and reports a failed export", async () => {
    const { queue, first } = setup();
    first.update((config) => ({ ...config, references: [
      { id: "ref-text", kind: "text", name: "Mood", description: "Warm light", intendedUse: [], createdAt: config.createdAt },
      { id: "ref-face", kind: "text", name: "Face", description: "", intendedUse: [], createdAt: config.createdAt, images: [{ id: "front", name: "front", relativePath: "references/front.png" }] },
    ] }));
    expect(() => queue.exportReferenceRefmod(first, "ref-gone", "D:/out/gone.safetensors")).toThrow("no longer exists");
    expect(() => queue.exportReferenceRefmod(first, "ref-text", "D:/out/mood.safetensors")).toThrow("Add an image, video or sound");
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "export_reference_refmod") throw new Error("refmod export: required video/audio VAE path is missing");
    });
    queue.exportReferenceRefmod(first, "ref-face", "D:/out/face.safetensors");
    expect(() => queue.exportReferenceRefmod(first, "ref-face", "D:/out/again.safetensors")).toThrow("already being exported");
    const item = () => queue.getSnapshot().find((candidate) => candidate.kind === "refmod")!;
    await waitFor(() => expect(item()).toMatchObject({ status: "failed", detail: "Refmod export failed" }));
    expect(item().error).toContain("VAE path is missing");
    expect(prepareReferenceVideos).not.toHaveBeenCalled();
  });
  it("makes interrupted scenes restartable after the application has closed", () => {
    const record = project("Interrupted");
    record.config.generationJobs[0].status = "generating";
    const queue = new WorkQueue(async () => undefined);
    const job = queue.project(record).getSnapshot().config.generationJobs[0];
    expect(job.status).toBe("failed");
    expect(job.error).toContain("interrupted");
    expect(queue.getSnapshot()).toEqual([]);
  });
});

describe("project sessions", () => {
  it("orders saves and keeps edits made during a save dirty", async () => {
    let finish!: () => void;
    const writer = vi.fn((_record: ProjectRecord) => new Promise<void>((resolve) => { finish = resolve; }));
    const session = new ProjectSession(project("First"), writer);
    session.update((config) => ({ ...config, name: "Before save" }));
    const saving = session.save();
    await waitFor(() => expect(writer).toHaveBeenCalledTimes(1));
    session.update((config) => ({ ...config, name: "After save" }));
    finish(); await saving;
    expect(session.getSnapshot().dirty).toBe(true);
    expect(session.getSnapshot().config.name).toBe("After save");
    expect(writer.mock.calls[0][0].config.name).toBe("Before save");
    await session.discard();
    expect(session.getSnapshot().config.name).toBe("Before save");
    expect(session.getSnapshot().dirty).toBe(false);
  });
});

it.each([false, true])("freezes latent upscale %s and saves the selected output size", async (latentUpscale) => {
  const { queue, first } = setup();
  const item = submission(first);
  item.request.latentUpscale = latentUpscale;
  saveLocalOtherWeightPaths({ [LATENT_UPSCALER_URL]: "C:/weights/upscaler.safetensors" });
  queue.enqueue(first, [item]);
  item.request.latentUpscale = !latentUpscale;
  saveLocalOtherWeightPaths({ [LATENT_UPSCALER_URL]: "C:/changed.safetensors" });
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  expect(vi.mocked(resolveSlopfabPlan).mock.calls[0][0]).toMatchObject({ latentUpscale, canvasWidth: 736, canvasHeight: 416 });
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0]).toMatchObject({ latentUpscale, canvasWidth: 736, canvasHeight: 416 });
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][1].providerSettings.slopfab.options.latentUpscaler).toBe("C:/weights/upscaler.safetensors");
  const work = queue.getSnapshot()[0];
  expect(work.settings.latentUpscale).toBe(latentUpscale);
  emit("slopfab-progress", { jobId: work.id, stage: "upscaling", step: 1, totalSteps: 2 });
  expect(queue.getSnapshot()[0].detail).toBe("Upscaling video latents");
  await finish(queue, work.id);
  expect(vi.mocked(saveGeneratedScene).mock.calls[0][0].outputSize).toEqual(latentUpscale ? { width: 736, height: 416 } : undefined);
});


it("archives the submitted scene, retains edits made in flight, and preserves history through undo", async () => {
  const { queue, first } = setup();
  const run = submission(first);
  run.job = { ...run.job, shots: run.job.shots!.map(shot => ({ ...shot, action: "Submitted" })), music: "Original music" };
  first.edit(c => ({ ...c, generationJobs: [run.job] }));
  const [id] = queue.enqueue(first, [run]);
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledOnce());
  first.edit(c => ({ ...c, generationJobs: c.generationJobs.map(job => ({ ...job, music: "Draft music", shots: job.shots!.map(shot => ({ ...shot, action: "Edited while generating" })) })) }));
  await finish(queue, id);
  const job = first.getSnapshot().config.generationJobs[0];
  expect(job.generationHistory).toMatchObject({ primaryId: id, selectedId: null, draft: { music: "Draft music" } });
  expect(job.generationHistory!.versions[0].scene).toMatchObject({ music: "Original music", shots: [expect.objectContaining({ action: "Submitted" })] });
  first.undo();
  expect(first.getSnapshot().config.generationJobs[0].generationHistory!.versions.map(v => v.id)).toEqual([id]);
  expect(first.getSnapshot().config.assets[0].relativePath).toBe("media/generated/result.mp4");
});

describe("speech generation", () => {
  const local = () => ({ ...drama3Template(), paths: { ...EMPTY_ENGINE_SETTINGS,
    transformer: "D:/model.safetensors", audioVae: "D:/codec.safetensors", tokenizer: "D:/tokenizer.json" } });
  afterEach(() => vi.unstubAllGlobals());

  it("queues H3 dialogue with local voice conditioning and saves the real generator and duration", async () => {
    const { queue, first } = setup();
    const template = { ...createGeneratorTemplate("References"), id: "minimax-h3-references",
      paths: { ...EMPTY_ENGINE_SETTINGS, transformer: "D:/ref2va.safetensors", audioVae: "D:/audio.safetensors",
        videoVae: "D:/video.safetensors", textEncoder: "D:/encoder.safetensors" } };
    const draft = newSpeech(template.id);
    draft.seed = 123;
    draft.style = "Whisper softly.";
    Object.assign(draft.speech!, { text: "<|speaker:0|>[happy] Hello! [laughs] <|speaker:1|>Good morning.", duration: 5, steps: 17,
      voices: [{ referenceId: "a", transcript: "" }, { referenceId: "b", transcript: "" }] });
    first.update(current => ({ ...current, musicSongs: [draft], references: ["a", "b"].map(id => ({
      id, kind: "audio" as const, sourcePath: `D:/${id}.wav`, name: id, description: "", intendedUse: [],
      createdAt: current.createdAt, audio: { startSeconds: 1, durationSeconds: 2 } })) }));
    vi.stubGlobal("OfflineAudioContext", class {
      async decodeAudioData() {
        return { sampleRate: 32000, length: 32000 * 4, numberOfChannels: 1,
          getChannelData: () => new Float32Array(32000 * 4).fill(0.25, 32000) };
      }
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "read_external_media_file") return new ArrayBuffer(16);
      if (command !== "generate_speech") return;
      const bytes = args as Uint8Array;
      const offset = new DataView(bytes.buffer).getUint32(0, true) + 4;
      const input = JSON.parse(new TextDecoder().decode(bytes.slice(4, offset)));
      expect(input).toMatchObject({ engine: "h3", seed: 123, steps: 17, duration: 5, voices: [64000, 64000],
        provider: { options: { transformer: template.paths.transformer, videoVae: template.paths.videoVae, textEncoder: template.paths.textEncoder } } });
      expect(input.prompt).toContain("Whisper softly.");
      expect(input.prompt).toContain("<Audio 2>");
      expect(input.prompt).toContain("(S1) says with a happy tone <d>[English] Hello!</d> (S1) laughs.");
      expect(input.prompt).toContain("(S2) says <d>[English] Good morning.</d>");
      expect(bytes.length - offset).toBe(128000 * 4);
      expect(new DataView(bytes.buffer).getFloat32(offset, true)).toBe(0.25);
      return { relativePath: "media/generated/speech.wav", durationMs: 5167, truncated: false };
    });
    expect(queue.enqueueSpeech(first, draft.id, template)).toBe(draft.id);
    await waitFor(() => expect(queue.getSnapshot()[0]).toMatchObject({ kind: "speech", status: "completed", settings: { steps: 17 } }));
    const config = first.getSnapshot().config;
    expect(config.musicSongs![0].speech?.steps).toBe(17);
    expect(config.musicSongs![0].speech?.result).toEqual({ generatorName: "MiniMax H3 · References", seed: 123, truncated: false });
    expect(config.assets.find(asset => asset.id === config.musicSongs![0].assetId)?.durationMs).toBe(5167);
  });

  it.each(["vulkan", "cuda"] as const)("sends Drama 3 the queued %s backend, trimmed reference and transcript", async backend => {
    const { queue, first } = setup();
    saveInferenceBackend(backend);
    const draft = newSpeech("drama3");
    draft.seed = 44;
    draft.speech!.text = "[happy] Hello! [long pause] [sighs]";
    draft.speech!.voices = [{ referenceId: "voice", transcript: "Say hello." }];
    first.update(current => ({ ...current, musicSongs: [draft], references: [{ id: "voice", kind: "audio", sourcePath: "D:/example.wav",
      name: "Voice", description: "", intendedUse: [], createdAt: current.createdAt, audio: { startSeconds: 1, durationSeconds: 2 } }] }));
    vi.stubGlobal("OfflineAudioContext", class {
      async decodeAudioData() {
        return { sampleRate: 44100, length: 44100 * 4, numberOfChannels: 2,
          getChannelData: (i: number) => new Float32Array(44100 * 4).fill(i, 44100) };
      }
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "read_external_media_file") return new ArrayBuffer(16);
      if (command !== "generate_speech") return;
      const bytes = args as Uint8Array;
      const offset = new DataView(bytes.buffer).getUint32(0, true) + 4;
      expect(JSON.parse(new TextDecoder().decode(bytes.slice(4, offset)))).toMatchObject({
        engine: "drama3", vulkan: backend === "vulkan",
        model: "D:/model.safetensors", codec: "D:/codec.safetensors", seed: 44, text: "[happy] Hello! [long-break] [sighs]",
        voices: [{ count: 88200, transcript: "Say hello." }],
      });
      const samples = new Float32Array(bytes.slice(offset).buffer);
      expect(samples.length).toBe(88200);
      expect(samples[0]).toBe(0.5);
      return { relativePath: "media/generated/speech.wav", durationMs: 1200, truncated: false };
    });
    expect(queue.enqueueSpeech(first, draft.id, local())).toBe(draft.id);
    await waitFor(() => expect(queue.getSnapshot()[0]).toMatchObject({ kind: "speech", status: "completed" }));
    const saved = parseProjectConfig(first.getSnapshot().config);
    expect(saved.assets[0]).toMatchObject({ kind: "audio", durationMs: 1200, mimeType: "audio/wav" });
    expect(saved.musicSongs![0]).toMatchObject({ status: "completed", assetId: saved.assets[0].id,
      speech: { text: "[happy] Hello! [long pause] [sighs]", result: { generatorName: "Drama 3", seed: 44, truncated: false } } });
    expect(queue.enqueueSpeech(first, draft.id, local())).not.toBe(draft.id);
    await waitFor(() => expect(queue.getSnapshot()[1].status).toBe("completed"));
    expect(first.getSnapshot().config.musicSongs).toHaveLength(2);
  });

  it("keeps Drama 3 references assigned to the named speaker across unreferenced turns", async () => {
    const { queue, first } = setup();
    const draft = newSpeech("drama3");
    const text = "<|speaker:0|> Hello.\n<|speaker:1|> Good morning!\n<|speaker:0|> Welcome.";
    Object.assign(draft.speech!, { speakerNames: ["Host", "Guest"], text,
      voices: [{ speaker: 1, referenceId: "guest", transcript: "Good evening." }] });
    first.update(current => ({ ...current, musicSongs: [draft], references: [{ id: "guest", kind: "audio",
      sourcePath: "D:/guest.wav", name: "Guest", description: "", intendedUse: [], createdAt: current.createdAt }] }));
    vi.stubGlobal("OfflineAudioContext", class {
      async decodeAudioData() {
        return { sampleRate: 44100, length: 88200, numberOfChannels: 1, getChannelData: () => new Float32Array(88200).fill(0.5) };
      }
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "read_external_media_file") return new ArrayBuffer(16);
      if (command !== "generate_speech") return;
      const bytes = args as Uint8Array;
      const length = new DataView(bytes.buffer).getUint32(0, true);
      expect(JSON.parse(new TextDecoder().decode(bytes.slice(4, length + 4)))).toMatchObject({
        engine: "drama3", text, voices: [{ transcript: "<|speaker:1|> Good evening.", count: 88200 }],
      });
      return { relativePath: "media/generated/speech.wav", durationMs: 3000, truncated: false };
    });
    queue.enqueueSpeech(first, draft.id, local());
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("completed"));
    expect(parseProjectConfig(first.getSnapshot().config).musicSongs![0].speech).toMatchObject({
      text, speakerNames: ["Host", "Guest"], voices: [{ speaker: 1, transcript: "Good evening." }],
    });
  });

  it("keeps speech progress moving through silent startup and delayed audio callbacks", async () => {
    const { queue, first } = setup();
    const draft = newSpeech("drama3");
    draft.speech!.text = "Hello.";
    first.update(current => ({ ...current, musicSongs: [draft] }));
    let finish!: () => void;
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "generate_speech") return new Promise(resolve => {
        finish = () => resolve({ relativePath: "media/speech.wav", durationMs: 1200, truncated: false });
      });
    });
    vi.useFakeTimers();
    try {
      queue.enqueueSpeech(first, draft.id, local());
      await vi.advanceTimersByTimeAsync(5_000);
      const item = queue.getSnapshot()[0];
      expect(item.progress).toBe(0.04);
      emit("progress-" + item.id, 0);
      expect(queue.getSnapshot()[0].progress).toBe(0.04);
      emit("progress-" + item.id, 0.5);
      vi.advanceTimersByTime(6_000);
      expect(queue.getSnapshot()[0].progress).toBe(0.49);
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(queue.getSnapshot()[0].progress).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("cancels a take without losing the script", async () => {
    const { queue, first } = setup();
    const draft = newSpeech("drama3");
    draft.speech!.text = "Keep this script.";
    first.update(current => ({ ...current, musicSongs: [draft] }));
    let reject!: (e: Error) => void;
    vi.mocked(invoke).mockImplementation(async command => {
      if (command === "generate_speech") return new Promise((_, no) => { reject = no; });
    });
    queue.enqueueSpeech(first, draft.id, local());
    await waitFor(() => expect(reject).toBeDefined());
    const id = queue.getSnapshot()[0].id;
    await queue.cancel(id);
    expect((await import("@tauri-apps/api/event")).emit).toHaveBeenCalledWith("cancel-" + id);
    reject(new Error("Speech cancelled"));
    await waitFor(() => expect(queue.getSnapshot()[0].status).toBe("cancelled"));
    expect(first.getSnapshot().config.musicSongs![0]).toMatchObject({ status: "cancelled", speech: { text: "Keep this script." } });
    expect(first.getSnapshot().config.assets).toHaveLength(0);
  });
});
