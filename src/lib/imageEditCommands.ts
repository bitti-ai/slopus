import { z } from "zod";
import { createImageScene } from "./imageScene";
import { editGeneratedImage } from "./imageEditing";
import { imageFamilyRoot, imageGenerationSnapshot, restoreGeneratedImage, saveImageDraft } from "./imageHistory";
import { characterSheetViewDimensions, characterSheetViewIndices } from "./characterSheet";
import { extendRegions, extendSourceDimensions, EXTEND_MAX_EDGE, EXTEND_MAX_PIXELS } from "./extendImage";
import { actionReferenceIds, type ProjectConfig } from "./project";

const id = z.string().min(1).refine((value) => value.trim().length > 0);
const common = { prompt: z.string().default(""), steps: z.number().int().min(2).max(1000), seed: z.number().int().min(-1).max(Number.MAX_SAFE_INTEGER).default(-1) };
export const imageTemplateOptionsSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("extend"), bounds: z.object({
    x: z.number().int().min(-8192).max(8192), y: z.number().int().min(-8192).max(8192),
    width: z.number().int().min(32).max(8192).multipleOf(32), height: z.number().int().min(32).max(8192).multipleOf(32),
  }).strict() }).strict(),
  z.object({ ...common, kind: z.literal("character-sheet"), height: z.union([z.literal(512), z.literal(1024), z.literal(1536), z.literal(2048)]).default(1024),
    views: z.object({ closeUp: z.boolean(), front: z.boolean(), side: z.boolean(), back: z.boolean() }).strict()
      .refine((views) => Object.values(views).some(Boolean), "Enable at least one character sheet view.")
      .default({ closeUp: true, front: true, side: false, back: true }),
  }).strict(),
]);
export type ImageTemplateOptions = z.infer<typeof imageTemplateOptionsSchema>;
export const imageEditCommandSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("image.edit.add"), id, name: id, source: id, prompt: z.string().default("") }).strict(),
  z.object({ op: z.literal("image.template.add"), id, name: id, source: id, options: imageTemplateOptionsSchema }).strict(),
  z.object({ op: z.literal("image.template.set"), id, options: imageTemplateOptionsSchema }).strict(),
]);
export type ImageEditCommand = z.infer<typeof imageEditCommandSchema>;

/** Prepare app-owned drafts from existing media; commands never author file paths. */
export function applyImageEditCommand(config: ProjectConfig, input: ImageEditCommand, now: string): ProjectConfig {
  const command = imageEditCommandSchema.parse(input);
  config = saveImageDraft(config);
  const existing = config.assets.find((asset) => asset.id === command.id);
  if (command.op === "image.template.set") {
    if (!existing?.imageDraft || !existing.imageGeneration?.template) throw new Error("Choose an ungenerated image template draft.");
  } else if (existing) throw new Error(`Asset '${command.id}' already exists.`);
  const sourceId = command.op === "image.template.set" ? existing!.imageGeneration!.template!.sourceId : command.source;
  const source = config.assets.find((asset) => asset.id === sourceId && asset.kind === "image" && !asset.imageDraft);
  if (!source || (!source.relativePath && !source.sourcePath) || !source.width || !source.height) throw new Error("Choose a saved image with dimensions as the source.");
  const prompt = command.op === "image.edit.add" ? command.prompt : command.options.prompt;
  for (const reference of actionReferenceIds(prompt)) {
    if (!config.references.some((item) => item.id === reference && ["image", "text"].includes(item.kind))) throw new Error(`Image reference '${reference}' must name an existing image or text reference.`);
  }
  let scene = command.op === "image.edit.add" ? editGeneratedImage(config, source.id).imageScene! : createImageScene(prompt);
  scene = { ...scene, outputAssetId: command.id, nodes: scene.nodes.map((node) => node.kind === "root" ? { ...node, description: prompt } : node) };
  const options = command.op === "image.edit.add" ? undefined : command.options;
  if (options) scene = { ...scene, steps: options.steps, seed: options.seed };
  const generation = imageGenerationSnapshot({ ...config, imageScene: scene }, "", options ? "image-template" : "image-draft");
  let width = source.width, height = source.height;
  if (options) {
    generation.template = { ...options, sourceId, sourceName: source.name, generatorName: "Default generator" };
    if (options.kind === "extend") {
      extendRegions(extendSourceDimensions(width, height), options.bounds);
      if (options.bounds.width > EXTEND_MAX_EDGE || options.bounds.height > EXTEND_MAX_EDGE || options.bounds.width * options.bounds.height > EXTEND_MAX_PIXELS)
        throw new Error("Zoom bounds exceed the maximum generation resolution.");
      ({ width, height } = options.bounds);
    } else {
      height = options.height;
      const sizes = characterSheetViewDimensions(height);
      width = characterSheetViewIndices(options).reduce((total, index) => total + sizes[index].width, 0);
    }
  }
  const asset = { ...existing, id: command.id, name: command.op === "image.template.set" ? existing!.name : command.name,
    kind: "image" as const, mimeType: "image/png", width, height, imageDraft: true,
    parentAssetId: imageFamilyRoot(config.assets, source.id), imageGeneration: generation, createdAt: existing?.createdAt ?? now };
  const next = { ...config, assets: existing ? config.assets.map((item) => item.id === asset.id ? asset : item) : [...config.assets, asset] };
  return command.op !== "image.template.set" || config.imageScene?.outputAssetId === asset.id ? restoreGeneratedImage(next, asset.id) : next;
}
