// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { MusicExportView } from "./MusicExportView";
import { createProjectConfig } from "../../lib/project";
import { newSong, newSpeech } from "../../lib/music";
import { masterSong } from "../../lib/mastering";
import { musicExportSupport } from "../../lib/musicExport";
import { startMusicExportJob } from "../../lib/exportJob";
import { readMediaFileUrl } from "../../lib/persistence";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../lib/persistence", () => ({ isTauri: () => true, readMediaFileUrl: vi.fn(async () => "blob:music") }));
vi.mock("../../lib/mastering", () => ({
  masterSong: vi.fn(),
  masteringTemplates: async () => [
    { name: "universal", description: "Gentle balance" },
    { name: "tape", description: "Warm saturation" },
  ],
}));
vi.mock("../../lib/musicExport", async (original) => ({ ...await original<typeof import("../../lib/musicExport")>(), musicExportSupport: vi.fn(async () => true) }));
vi.mock("../../lib/exportJob", () => ({ startMusicExportJob: vi.fn(), useExportJob: () => ({ status: "completed", progress: null, outcome: null }), isExportActive: () => false,
  dismissExportOutcome: vi.fn(), exportFraction: () => 0, cancelExportJob: vi.fn() }));
beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks();
  vi.mocked(readMediaFileUrl).mockResolvedValue("blob:music");
  vi.mocked(masterSong).mockResolvedValue(new Blob(["master"]));
  vi.mocked(musicExportSupport).mockResolvedValue(true);
  vi.mocked(invoke).mockResolvedValue("D:/song.m4a");
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:master"), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function config() {
  const config = createProjectConfig({ name: "Music", prompt: "", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 });
  config.musicFolders = [{ id: "jazz", name: "Jazz" }];
  config.musicSongs = [{ ...newSong(), title: "Draft" }, { ...newSong("yue2", 32, "jazz"), title: "Evening", assetId: "audio" }, { ...newSong(), title: "Morning", assetId: "second" }];
  config.assets = ["audio", "second"].map((id) => ({ id, kind: "audio", name: id, mimeType: "audio/wav", relativePath: `media/${id}.wav`, createdAt: config.createdAt, durationMs: 30000 }));
  return config;
}

it("exports the selected generated song and format, remembering preferences", async () => {
  const project = config();
  render(<MusicExportView config={project} folderPath="D:/Music" />);
  expect(screen.queryByRole("button", { name: /Export song Draft/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Export song Jazz / Evening" })).toHaveAttribute("aria-pressed", "true");
  await waitFor(() => expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Export song Morning" }));
  expect(screen.getAllByRole("combobox")[0]).toHaveAccessibleName("Mastering");
  fireEvent.click(screen.getByRole("combobox", { name: "Format" }));
  fireEvent.click(screen.getByRole("option", { name: "M4A · AAC" }));
  expect(screen.getAllByRole("combobox")[0]).toHaveAccessibleName("Mastering");
  fireEvent.click(screen.getByRole("combobox", { name: "Bitrate" }));
  fireEvent.click(screen.getByRole("option", { name: "256 kbps" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Export…" }));
  await waitFor(() => expect(startMusicExportJob).toHaveBeenCalledWith(expect.objectContaining({ title: "Morning", asset: project.assets[1], settings: { format: "m4a", bitrate: 256000 }, destination: "D:/song.m4a" })));
  expect(invoke).toHaveBeenCalledWith("choose_music_export_destination", { suggestedName: "Morning", format: "m4a" });
  expect(JSON.parse(localStorage.getItem("slopus.music-export.v1")!)).toEqual({ format: "m4a", bitrate: 256000 });
  expect(readMediaFileUrl).toHaveBeenCalledWith("D:/Music", project.assets[1], "audio/wav");
});

it("filters mixed audio, previews a finished dialogue and exports the selected speech file", async () => {
  const project = config();
  const speech = newSpeech("drama3");
  speech.speech!.text = "<|speaker:0|> Welcome!\n<|speaker:1|> Thanks.";
  speech.speech!.speakerNames = ["Ana", "Lee"];
  project.musicSongs!.push(newSpeech("drama3"), { ...speech, title: "Interview", status: "completed", assetId: "take" });
  const take = { ...project.assets[0], id: "take", relativePath: "media/generated/interview.wav" };
  project.assets.push(take);
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => `blob:${asset.relativePath}`);
  vi.mocked(invoke).mockResolvedValue("D:/Interview.wav");
  render(<MusicExportView config={project} folderPath="D:/Music" />);
  expect(screen.getByRole("heading", { name: "Export audio" })).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.click(screen.getByRole("tab", { name: "Speech" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  const row = screen.getByRole("button", { name: "Export speech Interview" });
  expect(row).toHaveAttribute("aria-pressed", "true");
  expect(row).toHaveTextContent("Welcome! Thanks.");
  expect(screen.getByRole("button", { name: "Next track" })).toBeDisabled();
  await waitFor(() => expect(screen.getByLabelText("Audio export playback")).toHaveAttribute("src", `blob:${take.relativePath}`));
  fireEvent.click(screen.getByRole("tab", { name: "All" }));
  expect(row).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Export…" }));
  await waitFor(() => expect(startMusicExportJob).toHaveBeenCalledWith(expect.objectContaining({
    title: "Interview", asset: take, destination: "D:/Interview.wav", settings: { format: "wav", bitrate: 192000 },
  })));
  expect(invoke).toHaveBeenCalledWith("choose_music_export_destination", { suggestedName: "Interview", format: "wav" });
});

it("disables unsupported encoders and does not queue when the save dialog is cancelled", async () => {
  vi.mocked(musicExportSupport).mockImplementation(async (format) => format === "wav");
  vi.mocked(invoke).mockResolvedValue(null);
  render(<MusicExportView config={config()} folderPath="D:/Music" />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled());
  fireEvent.click(screen.getByRole("combobox", { name: "Format" }));
  expect(screen.getByRole("option", { name: /M4A/ })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("option", { name: /WebM/ })).toHaveAttribute("aria-disabled", "true");
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Format" }), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Export…" }));
  await waitFor(() => expect(invoke).toHaveBeenCalled());
  expect(startMusicExportJob).not.toHaveBeenCalled();
});

it.each(["mp3", "flac"] as const)("exports %s with the correct destination and bitrate controls", async (format) => {
  vi.mocked(invoke).mockResolvedValue(`D:/song.${format}`);
  render(<MusicExportView config={config()} folderPath="D:/Music" />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled());
  fireEvent.click(screen.getByRole("combobox", { name: "Format" }));
  fireEvent.click(screen.getByRole("option", { name: format === "mp3" ? "MP3" : "FLAC · Lossless" }));
  if (format === "mp3") expect(screen.getByRole("combobox", { name: "Bitrate" })).toBeInTheDocument();
  else expect(screen.queryByRole("combobox", { name: "Bitrate" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Export…" }));
  await waitFor(() => expect(startMusicExportJob).toHaveBeenCalledWith(expect.objectContaining({ settings: { format, bitrate: 192000 }, destination: `D:/song.${format}` })));
  expect(invoke).toHaveBeenCalledWith("choose_music_export_destination", { suggestedName: "Evening", format });
});

it("has an empty state for drafts and stops preview playback on unmount", async () => {
  const draft = config(); draft.assets = [];
  const empty = render(<MusicExportView config={draft} folderPath="D:/Music" />);
  expect(screen.getByText("No audio to export yet")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Export…" })).toBeDisabled();
  empty.unmount();
  const view = render(<MusicExportView config={config()} folderPath="D:/Music" />);
  await waitFor(() => expect(screen.getByLabelText("Audio export playback")).toHaveAttribute("src", "blob:music"));
  const audio = screen.getByLabelText("Audio export playback") as HTMLAudioElement;
  vi.mocked(audio.pause).mockClear(); view.unmount();
  expect(audio.pause).toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:music");
});

it("plays, seeks, adjusts volume and advances songs with the shared music controls", async () => {
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => `blob:${asset.relativePath}`);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event("play")); return Promise.resolve(); });
  vi.mocked(HTMLMediaElement.prototype.pause).mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event("pause")); });
  render(<MusicExportView config={config()} folderPath="D:/Music" />);
  const audio = screen.getByLabelText("Audio export playback") as HTMLAudioElement;
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/audio.wav"));
  expect(audio).not.toHaveAttribute("controls");
  Object.defineProperty(audio, "duration", { configurable: true, value: 30 });
  fireEvent.loadedMetadata(audio);
  fireEvent.click(screen.getByRole("button", { name: "Play audio" }));
  expect(screen.getByRole("button", { name: "Pause audio" })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("slider", { name: "Audio playback position" }), { target: { value: "12" } });
  expect(audio.currentTime).toBe(12);
  fireEvent.change(screen.getByRole("slider", { name: "Audio volume" }), { target: { value: "0.4" } });
  expect(audio.volume).toBe(0.4);
  fireEvent.click(screen.getByRole("button", { name: "Pause audio" }));
  expect(screen.getByRole("button", { name: "Play audio" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next track" }));
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/second.wav"));
  fireEvent.canPlay(audio);
  expect(screen.getByRole("button", { name: "Export song Morning" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Pause audio" })).toBeInTheDocument();
  expect(audio.volume).toBe(0.4);
  fireEvent.click(screen.getByRole("button", { name: "Previous track" }));
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/audio.wav"));
  fireEvent.canPlay(audio);
  fireEvent.ended(audio);
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/second.wav"));
  fireEvent.canPlay(audio);
  vi.mocked(audio.play).mockClear();
  fireEvent.ended(audio);
  expect(audio.play).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Play audio" })).toBeInTheDocument();
});

it("previews the selected master, preserves position and exports the version heard", async () => {
  const blob = new Blob(["tape"]);
  vi.mocked(masterSong).mockResolvedValue(blob);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const view = render(<MusicExportView config={config()} folderPath="D:/Music" />);
  const audio = screen.getByLabelText("Audio export playback") as HTMLAudioElement;
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:music"));
  Object.defineProperty(audio, "duration", { configurable: true, value: 30 });
  fireEvent.loadedMetadata(audio);
  fireEvent.play(audio);
  audio.currentTime = 12.5;
  fireEvent.click(screen.getByRole("combobox", { name: "Mastering" }));
  fireEvent.click(screen.getByRole("option", { name: /Tape/ }));
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:master"));
  expect(masterSong).toHaveBeenCalledWith("blob:music", "D:/Music", "tape", expect.any(AbortSignal));
  expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
  audio.currentTime = 0;
  fireEvent.loadedMetadata(audio);
  fireEvent.canPlay(audio);
  expect(audio.currentTime).toBe(12.5);
  expect(audio.play).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Export…" }));
  await waitFor(() => expect(startMusicExportJob).toHaveBeenCalledTimes(1));
  expect(vi.mocked(startMusicExportJob).mock.calls[0][0].mastered).toBe(blob);
  fireEvent.click(screen.getByRole("button", { name: "Disable mastering", pressed: true }));
  expect(audio).toHaveAttribute("src", "blob:music");
  fireEvent.click(screen.getByRole("button", { name: "Export…" }));
  await waitFor(() => expect(startMusicExportJob).toHaveBeenCalledTimes(2));
  expect(vi.mocked(startMusicExportJob).mock.calls[1][0].mastered).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Enable mastering", pressed: false }));
  expect(audio).toHaveAttribute("src", "blob:master");
  expect(masterSong).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:master");
});

it("cancels a pending master on song change and never exports a stale result or a failed master", async () => {
  let finish!: (blob: Blob) => void;
  vi.mocked(masterSong).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("Cannot process this recording"));
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => "blob:" + asset.relativePath);
  render(<MusicExportView config={config()} folderPath="D:/Music" />);
  const audio = screen.getByLabelText("Audio export playback");
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/audio.wav"));
  fireEvent.click(screen.getByRole("button", { name: "Enable mastering" }));
  expect(masterSong).toHaveBeenCalledWith("blob:media/audio.wav", "D:/Music", "universal", expect.any(AbortSignal));
  expect(screen.getByRole("button", { name: "Export…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Play audio" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Export song Morning" }));
  await screen.findByText(/Cannot process this recording/);
  expect(vi.mocked(masterSong).mock.calls[0][3].aborted).toBe(true);
  await act(async () => finish(new Blob(["stale"])));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(audio).not.toHaveAttribute("src");
  expect(screen.getByRole("button", { name: "Export…" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Disable mastering" }));
  expect(audio).toHaveAttribute("src", "blob:media/second.wav");
  expect(screen.getByRole("button", { name: "Export…" })).toBeEnabled();
});
