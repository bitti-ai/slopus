// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { fileQuantization, matchingSources, sourceQuantization } from "./quantization";
import { chooseWeightSource, engineProviderSetting, loadGeneratorTemplateSettings, minimaxOriginalTemplate, musicProviderSetting, musicTemplates, saveGeneratorTemplateSettings } from "./settings";
import { selectQuantization, updateWeightPath } from "./weightDownloads";

beforeEach(() => localStorage.clear());

it("identifies file precision independently of repository names and query strings", () => {
  expect(fileQuantization("https://example.com/int4/model-pruned_W4A8_mixed.safetensors?file=fp16")).toBe("W4A8");
  expect(fileQuantization("D:\\weights\\drama3_fp8experts_bf16.safetensors")).toBe("FP8");
  expect(fileQuantization("model_nvfp4_awq.safetensors")).toBe("NVFP4");
  expect(fileQuantization("model_int4_convrot.safetensors")).toBe("INT4");
  expect(fileQuantization("https://example.com/bf16/tokenizer.json")).toBeUndefined();
  expect(sourceQuantization({ url: "model_fp32", gpuModel: "", minVramGb: 0, quantization: "BF16" })).toBe("BF16");
});

it("groups FP8, scaled FP8 and MXFP8 for hardware selection", () => {
  const sources = ["fp8", "fp8_scaled", "mxFP8", "w4a8"].map((format, i) => ({
    url: `https://example.com/model_${format}.safetensors`, minVramGb: i + 1, gpuModel: "",
  }));
  const fp8 = matchingSources(sources, "FP8");
  expect(fp8).toEqual(sources.slice(0, 3));
  expect(chooseWeightSource(fp8, [{ name: "GPU", memoryBytes: 3 * 1024 ** 3 }])).toEqual(sources[2]);
});

it("adds manual formats only once on upgrade and preserves custom files, URLs and Auto tiers", () => {
  const original = minimaxOriginalTemplate();
  const [int8, w4, w6, bf16, fp8] = original.sources!.transformer!;
  const local = "D:/weights/current.safetensors";
  original.paths.transformer = local;
  const custom = { ...bf16, url: bf16.url.replace("/resolve/", "/blob/"), minVramGb: 50, manualOnly: false };
  original.sources!.transformer = [{ ...int8, downloadedPath: local }, w4, w6, custom];
  const altered = { ...original, id: "minimax-h3-fast", sources: { transformer: [{ ...int8, url: "https://example.com/mine" }] } };
  saveGeneratorTemplateSettings({ templates: [original, altered], defaultTemplateId: "", catalogVersion: 31 });
  const upgraded = loadGeneratorTemplateSettings();
  const [first, second] = upgraded.templates;
  expect(first.paths.transformer).toBe(local);
  expect(first.sources!.transformer!.map(s => s.url)).toEqual([int8.url, w4.url, w6.url, custom.url, fp8.url]);
  expect(first.sources!.transformer![3].minVramGb).toBe(50);
  expect(second.sources!.transformer).toEqual(altered.sources.transformer);
  first.sources!.transformer!.pop();
  saveGeneratorTemplateSettings(upgraded);
  expect(loadGeneratorTemplateSettings().templates[0].sources!.transformer).toHaveLength(4);
});

it("keeps all 15 new downloads opt-in for local and worker GPUs, including both pi-H3 templates", () => {
  const devices = [{ name: "GPU", memoryBytes: 80 * 1024 ** 3 }];
  const catalog = loadGeneratorTemplateSettings();
  const added = catalog.templates.flatMap(t => Object.values(t.sources ?? {}).flat().filter(s => s.manualOnly));
  expect(added).toHaveLength(22);
  expect(new Set(added.map(s => s.url)).size).toBe(15);
  for (const t of catalog.templates) for (const field of ["transformer", "textEncoder"] as const) {
    const sources = t.sources?.[field] ?? [];
    for (const source of sources.filter(s => s.manualOnly)) {
      expect(selectQuantization(t, field, sourceQuantization(source), devices).paths[field]).toBe(source.url);
      expect(chooseWeightSource(sources, devices)?.manualOnly).toBeFalsy();
    }
  }
  localStorage.setItem("slopus.generation-worker.v1", JSON.stringify({ id: "worker", name: "Worker", gpus: devices }));
  const t = minimaxOriginalTemplate();
  const provider = (template: typeof t) => engineProviderSetting(template.paths, undefined, template.attention, [], "prompt", [], false, template.sources, template).options;
  expect(provider(t).transformer).toBe(t.paths.transformer);
  expect(JSON.parse(String(provider(t).workerWeightSources)).transformer).toHaveLength(3);
  const fp8 = selectQuantization(t, "transformer", "FP8", devices);
  expect(provider(fp8).transformer).toMatch(/_fp8_scaled\./);
  expect(JSON.parse(String(provider(fp8).workerWeightSources)).transformer).toHaveLength(1);
});

it("persists only available choices and releases a pin when browsing for a local file", () => {
  const settings = loadGeneratorTemplateSettings();
  const template = settings.templates.find(({ id }) => id === "minimax_music3")!;
  template.quantization = { transformer: "FP16", textEncoder: "INT4" };
  saveGeneratorTemplateSettings(settings);
  const restored = loadGeneratorTemplateSettings().templates.find(({ id }) => id === template.id)!;
  expect(restored.quantization).toEqual({ transformer: "FP16" });
  expect(restored.paths.transformer).toMatch(/_fp16\./);
  const local = updateWeightPath(restored, "transformer", "D:/my-model.safetensors");
  expect(local.quantization?.transformer).toBeUndefined();
  expect(local.paths.transformer).toBe("D:/my-model.safetensors");
});

it("limits LAN downloads to the selected precision even when the worker would choose another tier", () => {
  localStorage.setItem("slopus.generation-worker.v1", JSON.stringify({ id: "worker", name: "Worker", gpus: [{ name: "GPU", memoryBytes: 48 * 1024 ** 3 }] }));
  const job = selectQuantization(minimaxOriginalTemplate(), "transformer", "W6A8", []);
  const { options } = engineProviderSetting(job.paths, undefined, job.attention, [], "prompt", [], false, job.sources, job);
  expect(options.transformer).toMatch(/_w6a8\./);
  expect(JSON.parse(String(options.workerWeightSources)).transformer).toEqual([expect.objectContaining({ url: job.paths.transformer })]);
  const music = selectQuantization(musicTemplates().find(({ id }) => id === "minimax_music3")!, "transformer", "INT8", []);
  expect(musicProviderSetting(music).options.transformer).toMatch(/_int8_/);
});
