// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { fileQuantization, sourceQuantization } from "./quantization";
import { engineProviderSetting, loadGeneratorTemplateSettings, minimaxOriginalTemplate, musicProviderSetting, musicTemplates, saveGeneratorTemplateSettings } from "./settings";
import { selectQuantization, updateWeightPath } from "./weightDownloads";

beforeEach(() => localStorage.clear());

it("identifies file precision independently of repository names and query strings", () => {
  expect(fileQuantization("https://example.com/int4/model-pruned_W4A8_mixed.safetensors?file=fp16")).toBe("W4A8");
  expect(fileQuantization("D:\\weights\\drama3_fp8experts_bf16.safetensors")).toBe("FP8");
  expect(fileQuantization("model_nvfp4_awq.safetensors")).toBe("NVFP4");
  expect(fileQuantization("https://example.com/bf16/tokenizer.json")).toBeUndefined();
  expect(sourceQuantization({ url: "model_fp32", gpuModel: "", minVramGb: 0, quantization: "BF16" })).toBe("BF16");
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
