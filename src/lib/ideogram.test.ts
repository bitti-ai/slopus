// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { compileImagePrompt } from "./imagePrompt";
import { compileImageEdits } from "./imageEditing";
import { addImageNode, createImageEditScene } from "./imageScene";
import { createProjectConfig } from "./project";
import { chooseWeightSource, createGeneratorTemplate, engineProviderSetting, generatorPathFields, ideogramImageTemplate, loadGeneratorTemplateSettings, saveGeneratorTemplateSettings, templateSamplingOptions, templateSupportsEditing, templateSupportsOutpainting } from "./settings";
import { imageGenerationSizeError } from "./imageSettings";

const modelType = "ideogram4.6";
const project = () => createProjectConfig({ name: "Poster", generationType: "image", prompt: "A blue vase", aspectRatio: "1:1", resolution: "1088p", targetDurationSeconds: 15 });
beforeEach(() => localStorage.clear());

it("selects the highest fitting Ideogram transformer and keeps the INT8 encoder", () => {
  const template = ideogramImageTemplate();
  const root = "https://huggingface.co/AI-Joe-git/Ideogram-4.6-dev-ComfyUI-INT8/resolve/main/";
  const academia = "https://huggingface.co/AcademiaSD/Ideogram4.6_weights/resolve/main/";
  const bf16 = `${academia}Ideogram-4.6-dev_transformer_bf16.safetensors`;
  const w6a8 = `${academia}Ideogram-4.6-dev_transformer_w6a8.safetensors`;
  const w4a8 = `${academia}Ideogram-4.6-dev_transformer_w4a8.safetensors`;
  expect(template).toMatchObject({ name: "Ideogram 4.6", modelType, defaultSteps: 12, attention: "flash2", editingModel: true });
  expect(template.paths).toEqual({ transformer: `${root}ideogram46_dev_int8_convrot.safetensors`,
    textEncoder: `${root}qwen3vl_8b_ideogram46_int8_convrot.safetensors`, videoVae: `${root}ideogram46_vae_bf16.safetensors`, tokenizer: "", audioVae: "" });
  expect(template.sources).toEqual({
    transformer: [
      { url: bf16, gpuModel: "", minVramGb: 19 }, { url: template.paths.transformer, gpuModel: "", minVramGb: 10 },
      { url: w6a8, gpuModel: "", minVramGb: 8 }, { url: w4a8, gpuModel: "", minVramGb: 6 },
    ],
    textEncoder: [{ url: template.paths.textEncoder, gpuModel: "", minVramGb: 10 }],
    videoVae: [{ url: template.paths.videoVae, gpuModel: "", minVramGb: 0 }],
  });
  for (const [gb, expected] of [[6, w4a8], [7, w4a8], [8, w6a8], [9, w6a8],
    [10, template.paths.transformer], [18, template.paths.transformer], [19, bf16], [32, bf16]] as const) {
    const devices = [{ name: "GPU", memoryBytes: gb * 1024 ** 3 }];
    expect(chooseWeightSource(template.sources!.transformer!, devices)?.url).toBe(expected);
    expect(chooseWeightSource(template.sources!.textEncoder!, devices)).toEqual(gb >= 10 ? template.sources!.textEncoder![0] : null);
  }
  expect(chooseWeightSource(template.sources!.transformer!, [{ name: "GPU", memoryBytes: 5 * 1024 ** 3 }])).toBeNull();
  expect(loadGeneratorTemplateSettings().templates.find(({ id }) => id === template.id)).toMatchObject(template);
});

it("adds the Ideogram catalog entry once, preserving custom templates, selection and later removal", () => {
  const custom = { ...ideogramImageTemplate(), id: "custom-ideogram", name: "My Ideogram", defaultSteps: 18,
    paths: { transformer: "D:/my-model.safetensors", textEncoder: "D:/my-encoder.safetensors", videoVae: "D:/my-vae.safetensors", audioVae: "", tokenizer: "" } };
  saveGeneratorTemplateSettings({ templates: [custom], defaultTemplateId: custom.id, catalogVersion: 24 });
  const migrated = loadGeneratorTemplateSettings();
  expect(migrated.catalogVersion).toBe(32);
  expect(migrated.templates.filter(template => template.modelType === modelType)).toEqual([custom, ideogramImageTemplate()]);
  expect(migrated.defaultTemplateId).toBe(custom.id);
  expect(loadGeneratorTemplateSettings()).toEqual(migrated);
  saveGeneratorTemplateSettings({ ...migrated, templates: [custom] });
  expect(loadGeneratorTemplateSettings().templates.filter(template => template.modelType === modelType)).toEqual([custom]);
});

it("does not replace an existing customized Ideogram catalog entry", () => {
  const custom = { ...ideogramImageTemplate(), name: "Local Ideogram", defaultSteps: 16 };
  saveGeneratorTemplateSettings({ templates: [custom], defaultTemplateId: custom.id, catalogVersion: 24 });
  expect(loadGeneratorTemplateSettings().templates.filter(template => template.modelType === modelType)).toEqual([custom]);
});

it.each(["int8_convrot", "bf16", "fp8_e4m3fn"])("migrates old Ideogram %s downloads once and preserves custom sources", (variant) => {
  const root = "https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-Comfy/blob/main/";
  const template = { ...ideogramImageTemplate(), name: "My Ideogram", defaultSteps: 18 };
  const custom = { url: "https://example.com/custom.safetensors", gpuModel: "Custom GPU", minVramGb: 12 };
  template.paths.transformer = `${root}diffusion_models/ideogram_4.6_${variant}.safetensors`;
  template.paths.textEncoder = `${root}text_encoders/qwen3vl_8b_${variant}.safetensors`;
  template.paths.videoVae = `${root}vae/flux2-vae.safetensors`;
  template.sources = {
    transformer: [custom, { url: template.paths.transformer, gpuModel: "", minVramGb: 19 }],
    textEncoder: [{ url: template.paths.textEncoder, gpuModel: "", minVramGb: 18 }],
    videoVae: [{ url: template.paths.videoVae, gpuModel: "", minVramGb: 0 }],
  };
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id, catalogVersion: 25 });
  const migrated = loadGeneratorTemplateSettings();
  const bundled = ideogramImageTemplate();
  expect(migrated.catalogVersion).toBe(32);
  expect(migrated.templates.filter(template => template.modelType === modelType)).toEqual([{ ...template, paths: bundled.paths,
    sources: { ...bundled.sources, transformer: [custom, ...bundled.sources!.transformer!] } }]);
  expect(migrated.defaultTemplateId).toBe(""); // Downloads are not usable local weights yet.
  expect(loadGeneratorTemplateSettings()).toEqual(migrated);
  saveGeneratorTemplateSettings({ ...migrated, templates: [createGeneratorTemplate("Other generator")] });
  expect(loadGeneratorTemplateSettings().templates.some(({ id }) => id === template.id)).toBe(false);
});

it.each([26, 27])("adds missing Ideogram variants once to catalog %i while keeping local and custom sources", (catalogVersion) => {
  const template = ideogramImageTemplate();
  const [bf16, int8, w6a8, w4a8] = template.sources!.transformer!;
  const custom = { url: "https://example.com/custom.safetensors", gpuModel: "Custom GPU", minVramGb: 12 };
  const local = { ...int8, downloadedPath: "D:/weights/ideogram46_dev_int8_convrot.safetensors" };
  template.paths.transformer = local.downloadedPath;
  template.sources!.transformer = catalogVersion === 26 ? [custom, local] : [custom, bf16, local];
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id, catalogVersion });
  const migrated = loadGeneratorTemplateSettings();
  expect(migrated.catalogVersion).toBe(32);
  expect(migrated.templates.filter(template => template.modelType === modelType)).toEqual([{ ...template, sources: { ...template.sources, transformer: [custom, bf16, local, w6a8, w4a8] } }]);
  saveGeneratorTemplateSettings({ ...migrated, templates: [template] });
  expect(loadGeneratorTemplateSettings().templates).toEqual([template]);
});

it("keeps local Ideogram weights without assigning old BF16 download records to new sources", () => {
  const template = ideogramImageTemplate();
  const local = "D:/weights/ideogram_4.6_bf16.safetensors";
  template.paths.transformer = local;
  template.sources!.transformer = [{
    url: "https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-Comfy/resolve/main/diffusion_models/ideogram_4.6_bf16.safetensors",
    gpuModel: "", minVramGb: 19, downloadedPath: local,
  }];
  template.paths.textEncoder = "https://example.com/custom-encoder.safetensors";
  template.sources!.textEncoder = [{ url: template.paths.textEncoder, gpuModel: "", minVramGb: 8 }];
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id, catalogVersion: 25 });
  expect(loadGeneratorTemplateSettings().templates.filter(template => template.modelType === modelType)).toEqual([{ ...template,
    sources: { ...template.sources, transformer: ideogramImageTemplate().sources!.transformer } }]);
});

it("keeps Ideogram's recipe and separate image-only weight paths through persistence and submission", () => {
  const template = createGeneratorTemplate("Ideogram local", modelType);
  expect(template).toMatchObject({ defaultSteps: 12, attention: "flash2", editingModel: true });
  template.paths = { transformer: "D:/ideogram.safetensors", textEncoder: "D:/qwen8b.safetensors", videoVae: "D:/flux2.safetensors", audioVae: "", tokenizer: "" };
  template.defaultSteps = 16;
  saveGeneratorTemplateSettings({ templates: [template], defaultTemplateId: template.id, catalogVersion: 24 });
  expect(loadGeneratorTemplateSettings().templates[0]).toMatchObject(template);
  expect(templateSupportsEditing(template)).toBe(true);
  expect(templateSupportsOutpainting(template)).toBe(true);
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

it("uses JSON for edits and numbers cited pictures after the implicit source", () => {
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
  config.references[0].images = [{ id: "side", name: "Side", relativePath: "side.png" }];
  config.imageScene.nodes[0].description = "Use @[ref:ref] and match @[ref:ref]";
  const referenced = compileImageEdits(config, { modelType }).edits[0];
  const caption = JSON.parse(referenced.prompt).instruction_caption;
  expect(caption.high_level_instruction).toBe("Use Ref (image 2, image 3) and match Ref (image 2, image 3)");
  expect(caption.content_change_instructions[0].desc).toBe(caption.high_level_instruction);
  expect(caption.content_that_stay_the_same[0].desc).toContain("image 1");
  expect(referenced.references).toEqual(config.references);
  config.imageScene.nodes[0].description = '{"high_level_description":"Match @[ref:ref]"}';
  expect(JSON.parse(compileImageEdits(config, { modelType }).edits[0].prompt).high_level_description).toBe("Match Ref (image 2, image 3)");
  config.references[0].images = Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: "Extra", relativePath: `${i}.png` }));
  expect(() => compileImageEdits(config, { modelType })).toThrow("at most 9");
});

it("keeps literal lettering, style and palettes in a local edit with a picture", () => {
  const config = project();
  const scene = createImageEditScene({ name: "Poster", relativePath: "poster.png", width: 512, height: 512 });
  scene.style = { mode: "art", medium: "ink", aesthetics: "", lighting: "", detail: "" };
  config.imageScene = addImageNode(scene, "image-root", "text");
  Object.assign(config.imageScene.nodes[1], { description: "Match @[ref:label]", text: 'Café "A"', colors: ["#aabbcc"] });
  config.references = [{ id: "label", kind: "image", name: "Label", description: "", relativePath: "label.png", intendedUse: [], createdAt: config.createdAt }];
  const { instruction_caption: caption } = JSON.parse(compileImageEdits(config, { modelType }).edits[0].prompt);
  expect(caption.content_change_instructions).toEqual([
    { type: "general_edits", desc: "Match Label (image 2)" },
    { type: "text_add", desc: 'Render the exact text "Café "A"".' },
  ]);
  expect(caption.style_change_instructions).toEqual([
    { type: "style_transfer", desc: expect.stringContaining("ink") },
    { type: "color_palette", desc: "#AABBCC" },
  ]);
});

it("validates Ideogram's lattice, side lengths, area and aspect ratio", () => {
  for (const [width, height] of [[256, 256], [528, 512], [4096, 4096], [8192, 2048]]) expect(imageGenerationSizeError({ width, height }, modelType)).toBeNull();
  for (const [width, height] of [[240, 512], [513, 512], [4112, 4096], [8192, 512]]) expect(imageGenerationSizeError({ width, height }, modelType)).toContain("Ideogram");
});
