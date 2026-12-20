// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { OtherWeightsSettings } from "./OtherWeightsSettings";
import { OTHER_WEIGHT_TEMPLATES, localOtherWeightPaths, otherWeightPaths, refreshOtherWeights, resolveUpscaleConfig, upscaleConfig, latentUpscalerPath, lipsyncPaths, sheetSagePaths } from "../lib/upscalers";
import { chooseEnginePath } from "../lib/runtime";
import { SHEETSAGE, TAEH3_URL } from "../lib/upscalers";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("../lib/persistence", () => ({ isTauri: () => true }));
vi.mock("../lib/runtime", () => ({ chooseEnginePath: vi.fn() }));
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

it("downloads both Lipsync models independently and reports missing weights", async () => {
  const downloaded: Record<string, string> = {};
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "find_downloaded_weights") return downloaded as never;
    if (name === "download_weight") {
      const { url } = args as { url: string };
      return (downloaded[url] = "C:/weights/" + url.split("/").pop()) as never;
    }
    return undefined as never;
  });
  render(<OtherWeightsSettings desktop />);
  for (const [name, url] of [
    ["HTDemucs", "https://huggingface.co/adefossez/HTDemucs/resolve/main/955717e8.safetensors"],
    ["Whisper Small", "https://huggingface.co/openai/whisper-small/resolve/main/model.safetensors"],
  ]) {
    expect(lipsyncPaths).toThrow(name);
    const card = screen.getByText(name).closest(".ui-settings-card") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Download" }));
    await waitFor(() => expect(within(card).getByRole("button", { name: "Downloaded" })).toBeDisabled());
    expect(invoke).toHaveBeenCalledWith("download_weight", expect.objectContaining({ url }));
  }
  expect(lipsyncPaths()).toEqual({ demucs: "C:/weights/955717e8.safetensors", whisper: "C:/weights/model.safetensors" });
});

it("downloads the SheetSage2 encoder and all four Refined heads together", async () => {
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "find_downloaded_weights") return {} as never;
    if (name === "download_weight") return ("C:/weights/" + (args as { url: string }).url.split("/").pop()) as never;
    return undefined as never;
  });
  expect(sheetSagePaths).toThrow(/Other weights/);
  render(<OtherWeightsSettings desktop />);
  const card = screen.getByText("SheetSage2").closest(".ui-settings-card") as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "Download" }));
  await waitFor(() => expect(within(card).getByRole("button", { name: "Downloaded" })).toBeDisabled());
  expect(SHEETSAGE.files[0].url).toBe("https://huggingface.co/Comfy-Org/YuE2/resolve/main/audio_encoders/sheetsage2_bf16.safetensors");
  expect(sheetSagePaths()).toEqual({ model: "C:/weights/sheetsage2_bf16.safetensors", beat: "C:/weights/beat-v7u.safetensors",
    melody: "C:/weights/melody-m4.safetensors", multi: "C:/weights/multi-v2.safetensors", chord: "C:/weights/chord-detail-c3.safetensors" });
});

it("downloads the pinned TAEH3 checkpoint as a separate optional weight", async () => {
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "find_downloaded_weights") return {} as never;
    if (name === "download_weight") return "C:/weights/taeh3.safetensors" as never;
    return undefined as never;
  });
  render(<OtherWeightsSettings desktop />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("find_downloaded_weights", expect.anything()));
  const card = screen.getByText("TAEH3 generation previews").closest(".ui-settings-card") as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "Download" }));
  await waitFor(() => expect(within(card).getByRole("button", { name: "Downloaded" })).toBeDisabled());
  expect(invoke).toHaveBeenCalledWith("download_weight", expect.objectContaining({ url: TAEH3_URL }));
  expect(otherWeightPaths()[TAEH3_URL]).toBe("C:/weights/taeh3.safetensors");
  expect(within(card).getByText("Preview VAE available")).toBeInTheDocument();
});

it("downloads the SeedVR2 model and VAE as one template and remembers both paths", async () => {
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "find_downloaded_weights") return {} as never;
    if (name === "download_weight") return `C:/weights/${(args as { url: string }).url.split("/").at(-1)}` as never;
    return undefined as never;
  });
  expect(() => upscaleConfig("seedvr2")).toThrow("Download SeedVR2");
  render(<OtherWeightsSettings desktop />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("find_downloaded_weights", expect.anything()));
  fireEvent.click(within(screen.getByText("SeedVR2").closest(".ui-settings-card") as HTMLElement).getByRole("button", { name: "Download" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Downloaded" })).toBeDisabled());
  for (const file of OTHER_WEIGHT_TEMPLATES[1].files) expect(invoke).toHaveBeenCalledWith("download_weight", expect.objectContaining({ url: file.url }));
  expect(otherWeightPaths()).toEqual({
    [OTHER_WEIGHT_TEMPLATES[1].files[0].url]: "C:/weights/seedvr2_3b_fp16.safetensors",
    [OTHER_WEIGHT_TEMPLATES[1].files[1].url]: "C:/weights/seedvr2_ema_vae_fp16.safetensors",
  });
  expect(upscaleConfig("none")).toBeUndefined();
  expect(upscaleConfig("seedvr2")).toEqual({ method: "seedvr2", modelPath: "C:/weights/seedvr2_3b_fp16.safetensors", vaePath: "C:/weights/seedvr2_ema_vae_fp16.safetensors" });
});

it.each(OTHER_WEIGHT_TEMPLATES.flatMap((template) => [false, true].map((remote) => ({ template, remote }))))("uses local $template.name files after refreshing downloads (worker: $remote)", async ({ template, remote }) => {
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "find_downloaded_weights") return Object.fromEntries(template.files.map((file) => [file.url, `C:/cache/${file.id}.safetensors`])) as never;
    if (name === "check_weight_files") return Object.fromEntries((args as { paths: string[] }).paths.map((path) => [path, true])) as never;
    return undefined as never;
  });
  if (remote) localStorage.setItem("slopus.generation-worker.v1", JSON.stringify({ id: "worker" }));
  render(<OtherWeightsSettings desktop />);
  fireEvent.click(screen.getByRole("button", { name: `Edit ${template.name} weights` }));
  for (const file of template.files) {
    if (file.id === "model") {
      vi.mocked(chooseEnginePath).mockResolvedValueOnce(`D:/custom/${file.id}.safetensors`);
      fireEvent.click(screen.getByRole("button", { name: `Browse for ${file.name}` }));
      await waitFor(() => expect(screen.getByRole("textbox", { name: `${file.name} path` })).toHaveValue(`D:/custom/${file.id}.safetensors`));
    } else fireEvent.change(screen.getByRole("textbox", { name: `${file.name} path` }), { target: { value: `D:/custom/${file.id}.safetensors` } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await refreshOtherWeights();
  if (template.id === "latent-upscale") expect(latentUpscalerPath()).toBe("D:/custom/model.safetensors");
  else if (template.id === "taeh3" || template.id === "htdemucs" || template.id === "whisper") expect(otherWeightPaths()[template.files[0].url]).toBe("D:/custom/model.safetensors");
  else if (template.id === "sheetsage2") expect(sheetSagePaths()).toEqual(Object.fromEntries(template.files.map(file => [file.id, `D:/custom/${file.id}.safetensors`])));
  else expect(upscaleConfig(template.id)).toEqual({ method: template.id, modelPath: "D:/custom/model.safetensors",
    ...(template.id !== "realesrgan" ? { vaePath: "D:/custom/vae.safetensors" } : {}),
    ...(template.id === "imagesr" ? { creativity: 4 } : {}) });
  fireEvent.click(screen.getByRole("button", { name: `Edit ${template.name} weights` }));
  for (const file of template.files) {
    expect(screen.getByRole("textbox", { name: `${file.name} path` })).toHaveValue(`D:/custom/${file.id}.safetensors`);
    fireEvent.change(screen.getByRole("textbox", { name: `${file.name} path` }), { target: { value: "" } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(localOtherWeightPaths()).toEqual({});
  expect(otherWeightPaths()[template.files[0].url]).toBe("C:/cache/model.safetensors");
  if (template.id === "seedvr2" || template.id === "imagesr") expect(upscaleConfig(template.id)).toMatchObject(remote
    ? { modelPath: "", vaePath: undefined } : { modelPath: "C:/cache/model.safetensors", vaePath: "C:/cache/vae.safetensors" });
});

it("finds cached ImageSR weights on first export without opening Settings", async () => {
  const [model, vae] = OTHER_WEIGHT_TEMPLATES.find(t => t.id === "imagesr")!.files;
  vi.mocked(invoke).mockResolvedValueOnce({ [model.url]: "D:/model.safetensors", [vae.url]: "D:/flux1-ae.safetensors" });
  expect(await resolveUpscaleConfig("imagesr", 0)).toEqual({
    method: "imagesr", creativity: 0, modelPath: "D:/model.safetensors", vaePath: "D:/flux1-ae.safetensors",
  });
});

it("allows worker SeedVR2 downloads without local weights but requires both weights locally", () => {
  localStorage.setItem("slopus.generation-worker.v1", JSON.stringify({ id: "worker" }));
  expect(upscaleConfig("seedvr2")).toEqual({ method: "seedvr2", modelPath: "", vaePath: undefined });
  localStorage.removeItem("slopus.generation-worker.v1");
  const [model, vae] = OTHER_WEIGHT_TEMPLATES[1].files;
  localStorage.setItem("slopus.other-weights.v1", JSON.stringify({ [model.url]: "C:/model.safetensors" }));
  expect(() => upscaleConfig("seedvr2")).toThrow("Download SeedVR2");
  localStorage.setItem("slopus.other-weights.v1", JSON.stringify({ [vae.url]: "C:/vae.safetensors" }));
  expect(() => upscaleConfig("seedvr2")).toThrow("Download SeedVR2");
});

it("rejects relative paths and missing files without saving them", async () => {
  vi.mocked(invoke).mockResolvedValue({});
  render(<OtherWeightsSettings desktop />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Real-ESRGAN weights" }));
  const path = screen.getByRole("textbox", { name: "RealESRGAN x4plus path" });
  fireEvent.change(path, { target: { value: "relative.safetensors" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText("Choose local weight files using their absolute paths.")).toBeInTheDocument();
  fireEvent.change(path, { target: { value: "C:/missing.safetensors" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.getByText(/Weight file not found/)).toBeInTheDocument());
  expect(localOtherWeightPaths()).toEqual({});
});

it("resolves latent upscaling weights locally or as a worker download", () => {
  const url = OTHER_WEIGHT_TEMPLATES[2].files[0].url;
  expect(latentUpscalerPath()).toBeUndefined();
  localStorage.setItem("slopus.other-weights.v1", JSON.stringify({ [url]: "C:/cache/upscaler.safetensors" }));
  expect(latentUpscalerPath()).toBe("C:/cache/upscaler.safetensors");
  localStorage.setItem("slopus.generation-worker.v1", JSON.stringify({ id: "worker" }));
  expect(latentUpscalerPath()).toBe(url);
});

it("downloads the latent upscale checkpoint into Other weights", async () => {
  const url = "https://huggingface.co/LBH-123-AI/Minimax_h3_latent_Upscaler/resolve/main/minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors";
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "find_downloaded_weights") return {} as never;
    if (name === "download_weight") return "C:/weights/latent-upscaler.safetensors" as never;
    return undefined as never;
  });
  render(<OtherWeightsSettings desktop />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("find_downloaded_weights", expect.anything()));
  const card = screen.getByText("Latent upscale").closest(".ui-settings-card") as HTMLElement;
  const action = within(card).getByRole("button", { name: "Download" });
  expect(action).toHaveClass("settings-weight-action");
  fireEvent.click(action);
  expect(within(card).getByRole("button", { name: "Cancel" })).toBe(action);
  await waitFor(() => expect(within(card).getByRole("button", { name: "Downloaded" })).toBeDisabled());
  expect(within(card).getByRole("button", { name: "Downloaded" })).toBe(action);
  expect(invoke).toHaveBeenCalledWith("download_weight", expect.objectContaining({ url }));
  expect(latentUpscalerPath()).toBe("C:/weights/latent-upscaler.safetensors");
  expect(within(card).getByText("Ready for scene generation")).toBeInTheDocument();
});
