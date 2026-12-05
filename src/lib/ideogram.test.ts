// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { compileImagePrompt } from "./imagePrompt";
import { compileImageEdits } from "./imageEditing";
import { addImageNode, createImageEditScene } from "./imageScene";
import { createProjectConfig } from "./project";
import { createGeneratorTemplate, engineProviderSetting, generatorPathFields, loadGeneratorTemplateSettings, saveGeneratorTemplateSettings, templateSamplingOptions, templateSupportsEditing, templateSupportsOutpainting } from "./settings";
import { imageGenerationSizeError } from "./imageSettings";

const modelType = "ideogram4.6";
const project = () => createProjectConfig({ name: "Poster", generationType: "image", prompt: "A blue vase", aspectRatio: "1:1", resolution: "1088p", targetDurationSeconds: 15 });
beforeEach(() => localStorage.clear());

it("keeps Ideogram's recipe and separate image-only weight paths through persistence and submission", () => {
  const template = createGeneratorTemplate("Ideogram local", modelType);
  expect(template).toMatchObject({ defaultSteps: 12, attention: "flash2", editingModel: true });
  template.paths = { transformer: "D:/ideogram.safetensors", textEncoder: "D:/qwen8b.safetensors", videoVae: "D:/flux2.safetensors", audioVae: "", tokenizer: "" };
  template.defaultSteps = 16;
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id, catalogVersion: 24 });
  expect(loadGeneratorTemplateSettings().templates[0]).toMatchObject(template);
  expect(templateSupportsEditing(template)).toBe(true);
  expect(templateSupportsOutpainting(template)).toBe(false);
  expect(generatorPathFields(template).filter(field => field.required).map(field => field.id)).toEqual(["transformer", "textEncoder", "videoVae"]);
  expect(templateSamplingOptions(template)).toMatchObject({ samplers: ["default", "euler"], schedulers: ["default"] });
  const options = engineProviderSetting(template.paths, { enabled: true, model: null, options: { audioVae: "stale", tokenizer: "stale", previewVae: "stale", latentUpscaler: "stale" } }, template.attention, [], "prompt", [], false, {}, template).options;
  expect(options).toMatchObject({ modelType, transformer: template.paths.transformer, textEncoder: template.paths.textEncoder, videoVae: template.paths.videoVae });
  for (const key of ["audioVae", "tokenizer", "previewVae", "latentUpscaler"]) expect(options).not.toHaveProperty(key);
});

it("compiles ordered JSON with y/x boxes, photo styling, Unicode lettering and uppercase palettes", () => {
  const config = project();
  let scene = config.imageScene!;
  scene.style = { mode: "photo", aesthetics: "quiet", lighting: "soft", medium: "", detail: "85mm" };
  scene.nodes[0].colors = ["#aabbcc"];
  scene.background = "A wooden table";
  scene = addImageNode(scene, scene.nodes[0].id, "text", { x: 100, y: 200, width: 300, height: 400 });
  Object.assign(scene.nodes[1], { text: 'Café "青"\nVase', description: "An engraved label", colors: ["#abcdef"] });
  config.imageScene = scene;
  const prompt = compileImagePrompt(config, { modelType }).prompt;
  const caption = JSON.parse(prompt);
  expect(Object.keys(caption)).toEqual(["high_level_description", "style_description", "compositional_deconstruction"]);
  expect(Object.keys(caption.style_description)).toEqual(["aesthetics", "lighting", "photo", "medium", "color_palette"]);
  expect(caption.style_description.color_palette).toEqual(["#AABBCC"]);
  const element = caption.compositional_deconstruction.elements[0];
  expect(Object.keys(element)).toEqual(["type", "bbox", "text", "desc", "color_palette"]);
  expect(element).toEqual({ type: "text", bbox: [200, 100, 600, 400], text: 'Café "青"\nVase', desc: "An engraved label", color_palette: ["#ABCDEF"] });
  expect(prompt).not.toMatch(/overall_soundscape|Shot 1|\\u00e9/);
  scene.style.mode = "art";
  expect(Object.keys(JSON.parse(compileImagePrompt(config, { modelType }).prompt).style_description)).toEqual(["aesthetics", "lighting", "medium", "art_style", "color_palette"]);
});

it("preserves pasted JSON and safely expands numbered references inside JSON strings", () => {
  const config = project();
  const raw = '{\n "high_level_description": "A vase", "compositional_deconstruction": {"background":"", "elements":[]}\n}';
  config.imageScene!.nodes[0].description = raw;
  expect(compileImagePrompt(config, { modelType }).prompt).toBe(raw);
  config.references = [{ id: "vase", kind: "image", name: 'Blue "vase"', description: "glazed\nceramic", relativePath: "references/vase.png", intendedUse: [], createdAt: config.createdAt }];
  config.imageScene!.nodes[0].description = raw.replace("A vase", "Use @[ref:vase]");
  const compiled = compileImagePrompt(config, { modelType });
  expect(JSON.parse(compiled.prompt).high_level_description).toContain('Blue "vase" (image 1): glazed\nceramic');
  expect(compiled.references.map(ref => ref.id)).toEqual(["vase"]);
  config.imageScene!.nodes[0].description = "{invalid}";
  expect(() => compileImagePrompt(config, { modelType })).toThrow("not valid JSON");
  config.imageScene!.nodes[0].description = raw;
  config.imageScene!.background = "Additional backdrop";
  expect(() => compileImagePrompt(config, { modelType })).toThrow("either a complete");
});

it("uses JSON for masked edits and rejects additional images without H3 picture syntax", () => {
  const config = project();
  config.imageScene = createImageEditScene({ name: "Vase", relativePath: "vase.png", width: 512, height: 512 });
  config.imageScene.nodes[0].description = "Make the vase red";
  const edit = compileImageEdits(config, { modelType }).edits[0];
  expect(JSON.parse(edit.prompt).high_level_description).toBe("Make the vase red");
  expect(edit.prompt).not.toContain("Picture");
  expect(edit).toMatchObject({ x: 0, y: 0, width: 512, height: 512, feather: 0 });
  config.imageScene.nodes[0].description = '{"high_level_description":"Red vase","compositional_deconstruction":{"background":"","elements":[]}}';
  expect(compileImageEdits(config, { modelType }).edits[0].prompt).toBe(config.imageScene.nodes[0].description);
  config.references = [{ id: "ref", kind: "image", name: "Ref", description: "", relativePath: "ref.png", intendedUse: [], createdAt: config.createdAt }];
  config.imageScene.nodes[0].description = "Use @[ref:ref]";
  expect(() => compileImageEdits(config, { modelType })).toThrow("source image only");
});

it("validates Ideogram's lattice, side lengths, area and aspect ratio", () => {
  for (const [width, height] of [[256, 256], [528, 512], [4096, 4096], [8192, 2048]]) expect(imageGenerationSizeError({ width, height }, modelType)).toBeNull();
  for (const [width, height] of [[240, 512], [513, 512], [4112, 4096], [8192, 512]]) expect(imageGenerationSizeError({ width, height }, modelType)).toContain("Ideogram");
});
