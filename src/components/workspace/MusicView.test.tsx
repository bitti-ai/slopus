// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MusicView } from "./MusicView";
import { SongWaveform } from "./SongWaveform";
import { choose, comboValue } from "./comboTestUtils";
import { placePromptCaret, promptChips, typePrompt } from "./promptTestUtils";
import { createProjectConfig, type ProjectConfig } from "../../lib/project";
import { newMusicFolder, newSong, newSongVariation, newSpeech } from "../../lib/music";
import { readMediaFileUrl } from "../../lib/persistence";
import { parseMusicScore } from "../../lib/musicScore";
import { SHEETSAGE, saveLocalOtherWeightPaths } from "../../lib/upscalers";
import { loadAudioWaveform } from "../../lib/audioWaveform";
import { installH3TestDependencies } from "../../lib/h3TestUtils";
import { loadGeneratorTemplateSettings, musicTemplates, saveDebugOptionsEnabled, saveGeneratorTemplateSettings } from "../../lib/settings";
import { prepareSpeech } from "../../lib/speech";
import type { WorkItem } from "../../lib/workQueue";

vi.mock("../../lib/persistence", async (original) => ({ ...await original<typeof import("../../lib/persistence")>(), isTauri: () => true, readMediaFileUrl: vi.fn(async () => "blob:song") }));
vi.mock("../../lib/audioWaveform", async original => ({ ...await original<typeof import("../../lib/audioWaveform")>(),
  loadAudioWaveform: vi.fn(async () => ({ durationSeconds: 30, levels: new Float32Array([0.3, 0.6]) })) }));
let latest: ProjectConfig;
const generate = vi.fn();
const generateSpeech = vi.fn((id: string) => id);
const generateAbc = vi.fn((id: string) => id);
const generateCover = vi.fn();
const importSong = vi.fn();
const createConfig = () => createProjectConfig({ name: "Music", prompt: "", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 });
function Harness({ initial = createConfig(), workItems = [] }: { initial?: ProjectConfig; workItems?: WorkItem[] }) {
  const [config, setConfig] = useState(initial); latest = config;
  return <MusicView config={config} folderPath="C:/Music" onChange={setConfig} onGenerate={generate} onGenerateSpeech={generateSpeech} onGenerateAbc={generateAbc} onGenerateCover={generateCover} onImportSong={importSong} onCancel={() => {}} workItems={workItems} />;
}
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  vi.mocked(readMediaFileUrl).mockResolvedValue("blob:song");
  const settings = loadGeneratorTemplateSettings();
  saveGeneratorTemplateSettings({ ...settings, templates: settings.templates.map((template) => template.id === "yue2" ? { ...template, paths: { ...template.paths, transformer: "C:/weights/yue2.safetensors" }, sources: {} } : template) });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: vi.fn() }));
});

it.each(["yue2", "ace_music_v1_flash"])("extends %s only after choosing a fixed point in the song timeline", async generatorId => {
  const settings = loadGeneratorTemplateSettings();
  saveGeneratorTemplateSettings({ ...settings, templates: settings.templates.map(template => template.id === generatorId
    ? { ...template, paths: { ...template.paths, transformer: "C:/weights/music.safetensors" }, sources: {} } : template) });
  const song = { ...newSong(generatorId), title: "First", style: "Folk", assetId: "music-original", status: "completed" as const };
  const generation = { generatorId, style: song.style, settings: song.settings, steps: song.steps, seed: 33 };
  const asset = { id: song.assetId, kind: "audio" as const, name: song.title, relativePath: "media/generated/music-original.wav",
    durationMs: 30000, mimeType: "audio/wav", createdAt: song.createdAt };
  const { container } = render(<Harness initial={{ ...createConfig(), musicSongs: [{ ...song, generation }], assets: [asset] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Select First" }));
  await waitFor(() => expect(readMediaFileUrl).toHaveBeenCalled());
  const audio = container.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { value: 30 });
  fireEvent.loadedMetadata(audio);
  fireEvent.change(screen.getByLabelText("Audio playback position"), { target: { value: 7 } });
  expect(screen.getByRole("button", { name: "Generate" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Seek waveform"), { target: { value: 12.25 } });
  audio.currentTime = 19;
  fireEvent.timeUpdate(audio);
  expect(screen.getByText("0:12.25")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Extend" }));
  expect(generate).toHaveBeenCalledWith(song.id, expect.objectContaining({ id: generatorId }), 1, 12.25);
  fireEvent.click(screen.getByLabelText("Clear extension point"));
  expect(screen.getByRole("button", { name: "Generate" })).toBeVisible();
  fireEvent.pointerDown(screen.getByLabelText("Seek waveform"));
  fireEvent.click(screen.getByLabelText("Seek waveform"));
  expect(screen.getByRole("button", { name: "Extend" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Seek waveform"), { target: { value: 4 } });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "Extend" })).toBeNull();
});

it.each(["Grid", "List"])("clears song selection on empty %s space and allows selecting again", (mode) => {
  const songs = [{ ...newSong(), title: "First" }, { ...newSong(), title: "Second" }];
  render(<Harness initial={{ ...createConfig(), musicSongs: songs }} />);
  fireEvent.click(screen.getByRole("button", { name: `${mode} view` }));
  const first = screen.getByRole("button", { name: "Select First" });
  const second = screen.getByRole("button", { name: "Select Second" });
  for (const surface of [screen.getByLabelText("Audio library"), screen.getByRole("list", { name: "Audio contents" }), within(screen.getByLabelText("Audio library")).getByText("2 songs")]) {
    fireEvent.click(second.querySelector("strong")!);
    fireEvent.click(screen.getByLabelText("Song title"));
    expect(second).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    fireEvent.click(surface);
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(second).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByLabelText("Song title")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `${mode} view` }));
    expect(screen.getByText("Select a song or speech clip to edit its settings.")).toBeInTheDocument();
  }
  fireEvent.click(first);
  fireEvent.click(screen.getByRole("button", { name: "Audio" }));
  fireEvent.click(screen.getByRole("button", { name: "New folder" }));
  fireEvent.click(screen.getByLabelText("Folder name"));
  expect(first).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByLabelText("Song title")).toHaveValue("First");
});

it("offers song import in the toolbar and folder menu and explains missing SheetSage2 weights", () => {
  const folder = { id: "folder", name: "Jazz", parentId: null };
  render(<Harness initial={{ ...createConfig(), musicFolders: [folder] }} />);
  const toolbar = within(screen.getByRole("toolbar", { name: "Audio tools" }));
  const button = toolbar.getByRole("button", { name: "Import song" });
  const picker = screen.getByLabelText("Choose song file") as HTMLInputElement;
  const open = vi.spyOn(picker, "click");
  fireEvent.click(button);
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText(/Download SheetSage2.*Other weights/)).toBeVisible();
  saveLocalOtherWeightPaths(Object.fromEntries(SHEETSAGE.files.map(file => [file.url, "D:/weights/" + file.id])));
  fireEvent.click(button);
  expect(open).toHaveBeenCalledOnce();
  expect(picker.accept.split(",")).toEqual(expect.arrayContaining([".wav", ".mp3", ".flac", ".m4a"]));
  fireEvent.change(picker, { target: { files: [] } });
  expect(importSong).not.toHaveBeenCalled();
  fireEvent.contextMenu(screen.getByRole("button", { name: "Open Jazz" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Import song" }));
  const file = new File(["audio"], "Rain.Live.MP3");
  fireEvent.change(picker, { target: { files: [file] } });
  expect(open).toHaveBeenCalledTimes(2);
  expect(importSong).toHaveBeenCalledWith(expect.objectContaining({ title: "Rain.Live", folderId: folder.id }), file);
});

it("starts YuE2 at six steps and lets the song select the Midpoint baseline", () => {
  render(<Harness />);
  fireEvent.click(within(screen.getByRole("toolbar", { name: "Audio tools" })).getByRole("button", { name: "New song" }));
  expect(latest.musicSongs![0]).toMatchObject({ steps: 6, settings: { flow_sampler: "dpmpp_2m" } });
  expect(screen.queryByLabelText("Music renderer")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect(comboValue(screen.getByRole("combobox", { name: "Music flow sampler" }))).toBe("dpmpp_2m");
  choose("Music flow sampler", "Midpoint");
  expect(latest.musicSongs![0].settings.flow_sampler).toBe("midpoint");
  const saved = latest;
  cleanup(); render(<Harness initial={saved} />);
  expect(latest.musicSongs![0].settings.flow_sampler).toBe("midpoint");
});

it("selects either ACE or YuE2 for rendering while keeping the composer's planning controls", () => {
  const settings = loadGeneratorTemplateSettings();
  saveGeneratorTemplateSettings({ ...settings, templates: settings.templates.map(template => template.id === "ace_music_v1_flash"
    ? { ...template, id: "studio-ace", paths: { ...template.paths, transformer: "C:/weights/ace.safetensors" }, sources: {} } : template) });
  const song = newSong();
  song.settings.planning = "melody";
  song.style = "Acoustic folk";
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  choose("Music renderer", /ACE Music Flash/);
  expect(latest.musicSongs![0]).toMatchObject({ generatorId: "yue2", rendererId: "studio-ace", steps: 16,
    settings: { planning: "melody", flow_sampler: "midpoint" } });
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect(screen.queryByLabelText("Music flow sampler")).toBeNull();
  choose("Composer", /ACE Music Flash/);
  expect(latest.musicSongs![0].rendererId).toBeUndefined();
  choose("Music renderer", /YuE2/);
  expect(latest.musicSongs![0]).toMatchObject({ generatorId: "studio-ace", rendererId: "yue2", steps: 6,
    settings: { planning: "full", flow_sampler: "dpmpp_2m" } });
  choose("Music flow sampler", "Midpoint");
  const saved = latest;
  cleanup(); render(<Harness initial={saved} />);
  expect(comboValue(screen.getByLabelText("Music renderer"))).toBe("yue2");
  choose("Music renderer", /Same as composer/);
  expect(latest.musicSongs![0].rendererId).toBeUndefined();
  expect(latest.musicSongs![0].steps).toBe(16);
});

it("requires a replacement when the selected renderer is unavailable", () => {
  const song = { ...newSong(), style: "Folk", rendererId: "missing" };
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
  choose("Music renderer", /Same as composer/);
  expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
});

it("offers ACE score planning and keeps compatible song settings when switching generators", () => {
  const settings = loadGeneratorTemplateSettings();
  saveGeneratorTemplateSettings({ ...settings, templates: settings.templates.map(template => template.id === "ace_music_v1_flash"
    ? { ...template, paths: { ...template.paths, transformer: "C:/weights/ace.safetensors" }, sources: {} } : template) });
  const song = newSong();
  Object.assign(song.settings, { lyrics: "Sunrise", planning: "melody", abc: "K:C", temperature: 0.7, semantic_guidance: 2 });
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  fireEvent.click(screen.getByRole("combobox", { name: "Composer" }));
  fireEvent.click(screen.getByRole("option", { name: /ACE Music Flash/ }));
  expect(latest.musicSongs![0]).toMatchObject({ generatorId: "ace_music_v1_flash", steps: 16,
    settings: { lyrics: "Sunrise", planning: "full", abc: "K:C", temperature: 0.7, semantic_guidance: 0, flow_sampler: "midpoint" } });
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect(screen.queryByLabelText("Music ABC")).toBeNull();
  for (const label of ["Guidance", "Flow guidance", "Music flow sampler"]) expect(screen.queryByLabelText(label)).toBeNull();
  fireEvent.click(screen.getByRole("combobox", { name: "Music planning" }));
  expect(screen.queryByRole("option", { name: "Melody" })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "Off" }));
  expect(screen.queryByLabelText("Music ABC")).toBeNull();
  expect(latest.musicSongs![0].settings).toMatchObject({ planning: "off", abc: "" });
});

it("generates artwork for the context-menu song and displays saved covers in both views", async () => {
  const songs = [{ ...newSong(), title: "First" }, { ...newSong(), title: "Second", coverRelativePath: "media/generated/cover.jpg" }];
  render(<Harness initial={{ ...createConfig(), musicSongs: songs }} />);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Select Second" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Regenerate album cover" }));
  expect(generateCover).toHaveBeenCalledWith(songs[1].id);
  expect(generate).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Select Second" }).querySelector("img")).toHaveAttribute("src", "blob:song"));
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(screen.getByRole("button", { name: "Select Second" }).querySelector("img")).toBeInTheDocument();
  fireEvent.contextMenu(screen.getByRole("button", { name: "Select First" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Generate album cover" }));
  expect(generateCover).toHaveBeenLastCalledWith(songs[0].id);
});

it.each(["Grid", "List"])("duplicates the context-menu song as a selected draft in %s view", (mode) => {
  const folder = newMusicFolder("Jazz", null);
  const original = { ...newSong("yue2", 24, folder.id), title: "Evening", style: "Soft jazz", seed: 42,
    status: "completed" as const, assetId: "audio", error: "Old error", coverRelativePath: "media/cover.jpg" };
  original.settings.lyrics = "[Verse]\nGood evening";
  original.generation = { generatorId: original.generatorId, style: original.style, settings: { ...original.settings }, steps: original.steps, seed: 42 };
  const other = { ...newSong("yue2", 6, folder.id), title: "Other" };
  render(<Harness initial={{ ...createConfig(), musicFolders: [folder], musicSongs: [other, original] }} />);
  fireEvent.click(screen.getByRole("button", { name: `Open Jazz` }));
  fireEvent.click(screen.getByRole("button", { name: `${mode} view` }));
  fireEvent.contextMenu(screen.getByRole("button", { name: "Select Evening" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(latest.musicSongs).toHaveLength(3);
  expect(latest.musicSongs!.slice(0, 2)).toEqual([other, original]);
  const draft = latest.musicSongs![2];
  expect(draft).toEqual({ ...original, id: expect.any(String), createdAt: expect.any(String), status: "draft", assetId: null, error: null, generation: null });
  expect(draft.id).not.toBe(original.id);
  expect(draft.settings).not.toBe(original.settings);
  expect(screen.getAllByRole("button", { name: "Select Evening" })[1]).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByLabelText("Music lyrics")).toHaveValue(original.settings.lyrics);
  expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
  expect(generate).not.toHaveBeenCalled();
});

it("selects a song variation count, validates it and resets after generating", () => {
  const song = { ...newSong(), style: "Jazz" };
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  const options = screen.getByRole("button", { name: "Generation options" });
  fireEvent.click(options);
  const input = screen.getByRole("spinbutton", { name: "Count" });
  expect(input).toHaveFocus();
  for (const value of ["", "0", "1.5", "101"]) {
    fireEvent.change(input, { target: { value } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
    expect(options).toBeEnabled();
  }
  fireEvent.change(input, { target: { value: "3" } });
  fireEvent.click(options);
  fireEvent.click(screen.getByRole("button", { name: "Generate (3)" }));
  expect(generate).toHaveBeenCalledWith(song.id, expect.objectContaining({ id: "yue2" }), 3);
  expect(screen.queryByRole("dialog", { name: "Generation options" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
  fireEvent.click(options);
  expect(screen.getByRole("spinbutton", { name: "Count" })).toHaveValue(1);
});

it("keeps the variation count when generation cannot be queued", () => {
  generate.mockImplementationOnce(() => { throw new Error("Cannot queue music"); });
  render(<Harness initial={{ ...createConfig(), musicSongs: [{ ...newSong(), style: "Jazz" }] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Generation options" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Count" }), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "Generate (4)" }));
  expect(screen.getByText("Error: Cannot queue music")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Generate (4)" })).toBeEnabled();
});

it("reports missing cover generators without changing the song", () => {
  const song = newSong();
  generateCover.mockImplementationOnce(() => { throw new Error("Choose an album cover generator in Settings."); });
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Select New song" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Generate album cover" }));
  expect(screen.getByText("Error: Choose an album cover generator in Settings.")).toBeInTheDocument();
  expect(latest.musicSongs).toEqual([song]);
});

it("creates songs in the browsed folder and moves them between folders by drag and drop", () => {
  render(<Harness />);
  const createFolder = (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
  };
  createFolder("Jazz");
  fireEvent.click(screen.getAllByRole("button", { name: "New song" })[0]);
  const jazz = latest.musicFolders![0];
  expect(latest.musicSongs![0].folderId).toBe(jazz.id);
  fireEvent.click(screen.getByRole("button", { name: "Jazz" }));
  createFolder("Piano");
  fireEvent.click(screen.getAllByRole("button", { name: "New song" })[0]);
  const piano = latest.musicFolders![1], song = latest.musicSongs![1];
  expect(piano.parentId).toBe(jazz.id);
  expect(song.folderId).toBe(piano.id);
  fireEvent.click(screen.getByRole("button", { name: "Piano" }));
  const data = new Map<string, string>();
  const dataTransfer = { effectAllowed: "", dropEffect: "", types: ["application/x-slopus-music-song"],
    setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? "" };
  fireEvent.dragStart(screen.getByRole("listitem"), { dataTransfer });
  const destination = within(screen.getByRole("navigation", { name: "Audio path" })).getByRole("button", { name: "Jazz" });
  fireEvent.dragOver(destination, { dataTransfer });
  expect(destination).toHaveAttribute("data-drop-target", "true");
  fireEvent.drop(destination, { dataTransfer });
  expect(latest.musicSongs![1].folderId).toBe(jazz.id);
  expect(screen.getByText("This folder is empty")).toBeInTheDocument();
  fireEvent.click(destination);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.dragStart(screen.getAllByRole("button", { name: "Select New song" })[1].closest('[role="listitem"]')!, { dataTransfer });
  const root = within(screen.getByRole("navigation", { name: "Audio path" })).getByRole("button", { name: "Audio" });
  fireEvent.drop(root, { dataTransfer });
  expect(latest.musicSongs![1].folderId).toBeNull();
  fireEvent.click(root);
  fireEvent.dragStart(screen.getByRole("button", { name: "Select New song" }).closest('[role="listitem"]')!, { dataTransfer });
  const folderCard = screen.getByRole("button", { name: "Open Jazz" }).closest('[role="listitem"]')!;
  fireEvent.dragOver(folderCard, { dataTransfer });
  expect(folderCard).toHaveAttribute("data-drop-target", "true");
  fireEvent.drop(folderCard, { dataTransfer });
  expect(latest.musicSongs![1].folderId).toBe(jazz.id);
});

it.each(["Grid", "List"])("browses folders as %s items with a Audio path header and only the current contents", (view) => {
  const parent = newMusicFolder("Jazz", null), child = newMusicFolder("Piano", parent.id);
  const rootSong = { ...newSong(), title: "Root song" }, nestedSong = { ...newSong("yue2", 32, child.id), title: "Piano song" };
  render(<Harness initial={{ ...createConfig(), musicFolders: [parent, child], musicSongs: [rootSong, nestedSong] }} />);
  fireEvent.click(screen.getByRole("button", { name: `${view} view` }));
  expect(screen.getByRole("heading", { name: "Audio", level: 2 })).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Audio contents" })).toHaveClass(`music-songs--${view.toLowerCase()}`);
  const folder = screen.getByRole("button", { name: "Open Jazz" });
  expect(folder).toHaveClass("music-song__select");
  expect(folder.querySelector(".music-song__art svg")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Open Piano" })).not.toBeInTheDocument();
  fireEvent.click(folder);
  expect(screen.getByRole("heading", { name: "Audio > Jazz", level: 2 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Select Root song" })).not.toBeInTheDocument();
  expect(screen.queryByText("This folder is empty")).not.toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Open Piano" }));
  expect(screen.getByRole("heading", { name: "Audio > Jazz > Piano", level: 2 })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Piano song" })).toBeInTheDocument();
  const path = within(screen.getByRole("navigation", { name: "Audio path" }));
  fireEvent.click(path.getByRole("button", { name: "Audio" }));
  expect(screen.getByRole("button", { name: "Select Root song" })).toBeInTheDocument();
  expect(screen.queryByRole("navigation", { name: "Audio folders" })).not.toBeInTheDocument();
});

it("returns from the song breadcrumb to the selected song or an ancestor folder", () => {
  const jazz = newMusicFolder("Jazz", null), piano = newMusicFolder("Piano", jazz.id);
  const draft = newSong("yue2", 6, piano.id);
  const song = { ...newSong("yue2", 6, piano.id), title: "Evening", status: "completed" as const, assetId: "song-a" };
  const asset = { id: song.assetId, kind: "audio" as const, name: song.title, relativePath: "media/song.wav",
    durationMs: 30000, mimeType: "audio/wav", createdAt: song.createdAt };
  render(<Harness initial={{ ...createConfig(), musicFolders: [jazz, piano], musicSongs: [draft, song], assets: [asset] }} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Open Jazz");
  click("Open Piano");
  click("Select Evening");
  expect(screen.queryByRole("toolbar", { name: "Audio tools" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Composer" })).toBeVisible();
  const path = within(screen.getByRole("navigation", { name: "Audio path" }));
  expect(path.getByRole("heading", { name: "Audio > Jazz > Piano > Evening" })).toBeVisible();
  expect(path.getByText("Evening")).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("button", { name: "Back to music library" })).toBeNull();
  click("Piano");
  expect(screen.getByRole("toolbar", { name: "Audio tools" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Select Evening" })).toHaveAttribute("aria-pressed", "true");
  click("Select Evening");
  click("Jazz");
  expect(screen.getByRole("heading", { name: "Audio > Jazz" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open Piano" })).toBeVisible();
});

it("creates songs and folders from the library and song context menus in the current folder", () => {
  render(<Harness />);
  fireEvent.contextMenu(screen.getByLabelText("Audio library"));
  fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }));
  fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Jazz" } });
  fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
  fireEvent.keyDown(screen.getByLabelText("Audio library"), { key: "F10", shiftKey: true });
  fireEvent.click(screen.getByRole("menuitem", { name: "New song" }));
  expect(latest.musicSongs![0].folderId).toBe(latest.musicFolders![0].id);
  fireEvent.click(screen.getByRole("button", { name: "Jazz" }));
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  fireEvent.contextMenu(screen.getByRole("listitem"));
  expect(screen.getByRole("menuitem", { name: "New folder" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("menuitem", { name: "New song" }));
  expect(latest.musicSongs).toHaveLength(2);
  expect(latest.musicSongs![1].folderId).toBe(latest.musicFolders![0].id);
});

it("removes the context-clicked folder and moves its contents to the parent", () => {
  const parent = newMusicFolder("Jazz", null), folder = newMusicFolder("Piano", parent.id), child = newMusicFolder("Solo", folder.id);
  const song = newSong("yue2", 32, folder.id), nested = newSong("yue2", 32, child.id);
  render(<Harness initial={{ ...createConfig(), musicFolders: [parent, folder, child], musicSongs: [song, nested] }} />);
  const navigation = within(screen.getByRole("navigation", { name: "Audio path" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Jazz" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Piano" }));
  fireEvent.keyDown(navigation.getByRole("button", { name: "Piano" }), { key: "ContextMenu" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove folder" }));
  expect(latest.musicFolders).toEqual([parent, { ...child, parentId: parent.id }]);
  expect(latest.musicSongs).toEqual([{ ...song, folderId: parent.id }, nested]);
  expect(navigation.getByRole("button", { name: "Jazz" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("button", { name: "Open Solo" })).toBeInTheDocument();
  fireEvent.contextMenu(navigation.getByRole("button", { name: "Audio" }));
  expect(screen.queryByRole("menuitem", { name: "Remove folder" })).not.toBeInTheDocument();
});

it("removes the context-clicked playing song, stops playback and preserves timeline media", async () => {
  const first = { ...newSong(), title: "First", assetId: "audio" }, second = { ...newSong(), title: "Second" };
  const asset = { id: "audio", kind: "audio" as const, mimeType: "audio/wav", name: "First", relativePath: "media/first.wav", durationMs: 30000, createdAt: first.createdAt };
  const config = { ...createConfig(), musicSongs: [first, second], assets: [asset] };
  const { container } = render(<Harness initial={config} />);
  fireEvent.click(screen.getByRole("button", { name: "Play First" }));
  await waitFor(() => expect(container.querySelector("audio")).toHaveAttribute("src", "blob:song"));
  fireEvent.click(screen.getByRole("button", { name: "Select Second" }));
  fireEvent.click(screen.getByRole("button", { name: "Audio" }));
  fireEvent.contextMenu(screen.getByRole("button", { name: "Select First" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove song" }));
  expect(latest.musicSongs).toEqual([second]);
  expect(latest.assets).toEqual(config.assets);
  expect(latest.timeline).toEqual(config.timeline);
  expect(screen.getByLabelText("Song title")).toHaveValue("Second");
  await waitFor(() => expect(container.querySelector("audio")).not.toHaveAttribute("src"));
  expect(screen.getByRole("button", { name: "Next track" })).toBeDisabled();
});

it("disables removal for a song with active generation", () => {
  const song = newSong();
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} workItems={[{ sceneId: song.id, status: "queued", detail: "Waiting", progress: 0 } as WorkItem]} />);
  fireEvent.contextMenu(screen.getByRole("listitem"));
  expect(screen.getByRole("menuitem", { name: "Remove song" })).toBeDisabled();
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove song" }));
  expect(latest.musicSongs).toEqual([song]);
});

it("autoplays only music in the starting folder even after browsing elsewhere", async () => {
  const jazz = newMusicFolder("Jazz", null), other = newMusicFolder("Other", null);
  const songs = [
    { ...newSong("yue2", 32, jazz.id), title: "First", assetId: "first" },
    { ...newSong("yue2", 32, jazz.id), title: "Draft" },
    { ...newSpeech("drama3", jazz.id), title: "Intro", assetId: "intro" },
    { ...newSpeech("minimax-h3-references", jazz.id), title: "Interview", assetId: "interview" },
    { ...newSong("yue2", 32, jazz.id), title: "Second", assetId: "second" },
    { ...newSpeech("drama3", jazz.id), title: "Outro", assetId: "outro" },
    { ...newSong("yue2", 32, other.id), title: "Elsewhere", assetId: "other" },
  ];
  const assets = songs.flatMap((song) => song.assetId ? [{ id: song.assetId, kind: "audio" as const, name: song.title,
    relativePath: `media/${song.assetId}.wav`, durationMs: 30000, mimeType: "audio/wav", createdAt: song.createdAt }] : []);
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => `blob:${asset.relativePath}`);
  const { container } = render(<Harness initial={{ ...createConfig(), musicFolders: [jazz, other], musicSongs: songs, assets }} />);
  const path = within(screen.getByRole("navigation", { name: "Audio path" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Jazz" }));
  fireEvent.click(screen.getByRole("button", { name: "Play First" }));
  const audio = container.querySelector("audio")!;
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/first.wav"));
  fireEvent.canPlay(audio);
  fireEvent.click(path.getByRole("button", { name: "Audio" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Other" }));
  fireEvent.ended(audio);
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/second.wav"));
  fireEvent.canPlay(audio);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
  fireEvent.ended(audio);
  expect(readMediaFileUrl).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Select Elsewhere" })).toBeInTheDocument();
});

it("stops after speech while keeping speech and music reachable with manual Next", async () => {
  const songs = [
    { ...newSpeech("drama3"), title: "Narration", assetId: "narration" },
    { ...newSpeech("drama3"), title: "Dialogue", assetId: "dialogue" },
    { ...newSong(), title: "Music", assetId: "music" },
  ];
  const assets = songs.map(song => ({ id: song.assetId, kind: "audio" as const, name: song.title,
    relativePath: `media/${song.assetId}.wav`, durationMs: 30000, mimeType: "audio/wav", createdAt: song.createdAt }));
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => `blob:${asset.relativePath}`);
  const { container } = render(<Harness initial={{ ...createConfig(), musicSongs: songs, assets }} />);
  const audio = container.querySelector("audio")!;
  fireEvent.click(screen.getByRole("button", { name: "Play Narration" }));
  for (const id of ["narration", "dialogue"]) {
    await waitFor(() => expect(audio).toHaveAttribute("src", `blob:media/${id}.wav`));
    fireEvent.canPlay(audio);
    fireEvent.play(audio);
    fireEvent.ended(audio);
    expect(screen.getByRole("button", { name: "Play audio" })).toBeEnabled();
    expect(audio).toHaveAttribute("src", `blob:media/${id}.wav`);
    fireEvent.click(screen.getByRole("button", { name: "Next track" }));
  }
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/music.wav"));
  expect(readMediaFileUrl).toHaveBeenCalledTimes(3);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("adds songs, edits lyrics and style, switches layout and queues the selected song", () => {
  render(<Harness />);
  fireEvent.click(screen.getAllByRole("button", { name: "New song" })[0]);
  expect(screen.queryByRole("toolbar", { name: "Audio tools" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Composer" })).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Song title"), { target: { value: "Night drive" } });
  fireEvent.change(screen.getByLabelText("Music style"), { target: { value: "Synth pop" } });
  fireEvent.change(screen.getByLabelText("Music lyrics"), { target: { value: "[Verse]\nCity lights" } });
  expect(latest.musicSongs![0]).toMatchObject({ title: "Night drive", style: "Synth pop", settings: { lyrics: "[Verse]\nCity lights" } });
  fireEvent.click(screen.getByRole("button", { name: "Audio" }));
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(screen.getByRole("list", { name: "Audio contents" })).toHaveClass("music-songs--list");
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(generate).toHaveBeenCalledWith(latest.musicSongs![0].id, expect.objectContaining({ modelType: "yue2" }), 1);
});

it("shows the composer first under Generation and keeps its model status in the inspector and status bar", () => {
  saveGeneratorTemplateSettings({ ...loadGeneratorTemplateSettings(), templates: musicTemplates() });
  render(<Harness initial={{ ...createConfig(), musicSongs: [{ ...newSong(), style: "Jazz" }] }} />);
  const toolbar = screen.getByRole("toolbar", { name: "Audio tools" });
  expect(within(toolbar).queryByRole("combobox")).toBeNull();
  const inspector = screen.getByRole("complementary", { name: "Song settings" });
  expect(within(inspector).getByRole("img", { name: "Model weights missing" })).toHaveAttribute("data-tooltip", expect.stringContaining("Settings"));
  expect(screen.getByLabelText("Audio status")).toHaveTextContent("Download or select music model weights");
  expect(within(inspector).queryByText(/Download or select/)).not.toBeInTheDocument();
  expect(within(inspector).getByRole("button", { name: "Generate" })).toBeDisabled();
  expect(within(inspector).getByRole("button", { name: "Generate" })).toHaveClass("primary-button");
  const generation = within(inspector).getByRole("button", { name: "Generation" });
  const firstRow = document.getElementById(generation.getAttribute("aria-controls")!)!.firstElementChild!;
  const selector = within(inspector).getByRole("combobox", { name: "Composer" });
  expect(firstRow).toContainElement(selector);
  expect(firstRow).toHaveTextContent("Composer");
  expect(screen.queryByText("Generator:")).toBeNull();
  expect(selector).toHaveClass("generator-template");
  fireEvent.click(selector);
  expect(screen.getAllByRole("option").every((option) => option.getAttribute("aria-disabled") === "true")).toBe(true);
  expect(screen.getAllByText("Download in Settings")).toHaveLength(musicTemplates().length);
});

it("selects the new song returned by generation while keeping the original visible", () => {
  const original = { ...newSong(), title: "Evening", style: "Jazz", status: "completed" as const, assetId: "original" };
  const variation = newSongVariation(original, [original]);
  function VariationHarness() {
    const [config, setConfig] = useState<ProjectConfig>({ ...createConfig(), musicSongs: [original] });
    return <MusicView config={config} folderPath="C:/Music" onChange={setConfig} workItems={[]} onCancel={() => {}}
      onGenerate={() => { setConfig((current) => ({ ...current, musicSongs: [...current.musicSongs!, variation] })); return variation.id; }} />;
  }
  render(<VariationHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(screen.getByRole("button", { name: "Select Evening (2)" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Select Evening" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByLabelText("Song title")).toHaveValue("Evening (2)");
});

it.each([
  ["Music style", "Acoustic folk"], ["Music lyrics", "[Verse]\nA new day"], ["Music seed", "12"],
  ["Music steps", "16"], ["Song duration", "45"], ["Song title", "Morning"],
])("creates one selected draft when editing %s on generated music", (label, value) => {
  const folder = newMusicFolder("Jazz", null);
  const original = { ...newSong("yue2", 32, folder.id), title: "Evening", style: "Jazz", status: "completed" as const, assetId: "original" };
  original.generation = { generatorId: original.generatorId, style: original.style, settings: { ...original.settings }, steps: original.steps, seed: 42 };
  const asset = { id: "original", kind: "audio" as const, name: "Evening", relativePath: "media/evening.wav", durationMs: 30000, mimeType: "audio/wav", createdAt: original.createdAt };
  render(<Harness initial={{ ...createConfig(), musicFolders: [folder], musicSongs: [original], assets: [asset] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Open Jazz" }));
  // Focusing and committing an unchanged number must not create a copy.
  fireEvent.blur(screen.getByLabelText("Music steps"));
  expect(latest.musicSongs).toEqual([original]);
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(latest.musicSongs).toHaveLength(2);
  expect(latest.musicSongs![0]).toEqual(original);
  const draft = latest.musicSongs![1];
  expect(draft.id).not.toBe(original.id);
  expect(draft).toMatchObject({ folderId: folder.id, status: "draft", assetId: null, generation: null, error: null });
  expect(screen.getByRole("button", { name: `Select ${draft.title}` })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByLabelText(label)).toHaveValue(["Music seed", "Music steps", "Song duration"].includes(label) ? Number(value) : value);
  fireEvent.change(screen.getByLabelText("Music style"), { target: { value: "Acoustic folk with strings" } });
  fireEvent.change(screen.getByLabelText("Music lyrics"), { target: { value: "Keep writing" } });
  expect(latest.musicSongs).toHaveLength(2);
  expect(latest.musicSongs![0]).toEqual(original);
  expect(latest.musicSongs![1]).toMatchObject({ id: draft.id, style: "Acoustic folk with strings", settings: { lyrics: "Keep writing" } });
  expect(latest.assets).toEqual([asset]);
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(generate).toHaveBeenCalledWith(draft.id, expect.objectContaining({ id: "yue2" }), 1);
});

it("shows the recorded composer and renderer and copies the exact used seed", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  const song = newSong();
  song.status = "completed";
  song.generation = { generatorId: "yue2", composerName: "Original YuE2", rendererId: "deleted", rendererName: "Original ACE",
    style: "Jazz", settings: song.settings, steps: 16, seed: Number.MAX_SAFE_INTEGER };
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  expect(screen.getByLabelText("Music seed")).toHaveValue(-1);
  expect(screen.getByLabelText("Used seed")).toHaveValue(String(Number.MAX_SAFE_INTEGER));
  expect(screen.getByLabelText("Used composer")).toHaveValue("Original YuE2");
  expect(screen.getByLabelText("Used renderer")).toHaveValue("Original ACE");
  for (const label of ["Used seed", "Used composer", "Used renderer"]) expect(screen.getByLabelText(label)).toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Use this renderer" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Copy used seed" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(String(Number.MAX_SAFE_INTEGER)));
  expect(latest.musicSongs).toEqual([song]);
});

it("resolves legacy template IDs and reuses a saved renderer without altering the song", () => {
  const settings = loadGeneratorTemplateSettings();
  saveGeneratorTemplateSettings({ ...settings, templates: settings.templates.map(item => item.id === "ace_music_v1_flash"
    ? { ...item, paths: { ...item.paths, transformer: "C:/weights/ace.safetensors" }, sources: {} } : item) });
  const song = newSong();
  song.status = "completed";
  song.generation = { generatorId: "yue2", rendererId: "ace_music_v1_flash", style: "Jazz", settings: song.settings, steps: 16, seed: 0 };
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  expect(screen.getByLabelText("Used seed")).toHaveValue("0");
  expect(screen.getByLabelText("Used composer")).toHaveValue("YuE2");
  expect(screen.getByLabelText("Used renderer")).toHaveValue("ACE Music Flash");
  fireEvent.click(screen.getByRole("button", { name: "Use this renderer" }));
  expect(latest.musicSongs![0]).toEqual(song);
  expect(latest.musicSongs![1]).toMatchObject({ status: "draft", rendererId: "ace_music_v1_flash" });
  expect(screen.queryByLabelText("Used seed")).toBeNull();
  expect(screen.queryByLabelText("Used composer")).toBeNull();
  expect(screen.queryByLabelText("Used renderer")).toBeNull();
});

it("copies generated music to a draft when changing its generator", () => {
  const settings = loadGeneratorTemplateSettings(), source = settings.templates.find((template) => template.id === "yue2")!;
  saveGeneratorTemplateSettings({ ...settings, templates: [...settings.templates, { ...source, id: "other-music", name: "Other music generator", defaultSteps: 16 }] });
  const original = { ...newSong(), title: "Evening", style: "Jazz", status: "completed" as const, assetId: "original" };
  render(<Harness initial={{ ...createConfig(), musicSongs: [original] }} />);
  fireEvent.click(screen.getByRole("combobox", { name: "Composer" }));
  fireEvent.click(screen.getByRole("option", { name: /Other music generator/ }));
  expect(latest.musicSongs).toHaveLength(2);
  expect(latest.musicSongs![0]).toEqual(original);
  expect(latest.musicSongs![1]).toMatchObject({ generatorId: "other-music", steps: 16, status: "draft", assetId: null });
  fireEvent.click(screen.getByRole("button", { name: "Select Evening" }));
  expect(screen.getByRole("combobox", { name: "Composer" })).toHaveAttribute("data-value", "other-music");
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(generate).toHaveBeenCalledWith(original.id, expect.objectContaining({ id: "other-music" }), 1);
  expect(screen.getByLabelText("Used seed")).toHaveValue("Not recorded");
  expect(screen.getByRole("button", { name: "Copy used seed" })).toBeDisabled();
  expect(screen.getByLabelText("Used composer")).toHaveValue(source.name);
  expect(screen.getByLabelText("Used renderer")).toHaveValue(source.name);
  const saved = latest;
  cleanup(); render(<Harness initial={saved} />);
  expect(screen.getByRole("combobox", { name: "Composer" })).toHaveAttribute("data-value", "other-music");
  fireEvent.click(screen.getByRole("button", { name: "Use this composer" }));
  expect(screen.getByRole("combobox", { name: "Composer" })).toHaveAttribute("data-value", "yue2");
  expect(latest.musicSongs).toEqual(saved.musicSongs);
});

it.each(["Grid", "List"])("distinguishes playable songs from drafts and missing audio in %s view", (view) => {
  const original = { ...newSong(), title: "Evening", status: "completed" as const, assetId: "original" };
  const draft = newSongVariation(original, [original]);
  const missing = { ...newSong(), title: "Missing", status: "completed" as const, assetId: "missing" };
  const asset = { id: "original", kind: "audio" as const, name: "Evening", relativePath: "media/evening.wav", durationMs: 30000, mimeType: "audio/wav", createdAt: original.createdAt };
  render(<Harness initial={{ ...createConfig(), musicSongs: [original, draft, missing], assets: [asset] }} />);
  fireEvent.click(screen.getByRole("button", { name: `${view} view` }));
  const readyCard = screen.getByRole("button", { name: "Select Evening" }).closest('[role="listitem"]')!;
  const draftCard = screen.getByRole("button", { name: "Select Evening (2)" }).closest('[role="listitem"]')!;
  expect(readyCard).toHaveClass("music-song--playable");
  expect(within(readyCard as HTMLElement).getByText("Ready · 0:30")).toBeInTheDocument();
  expect(within(readyCard as HTMLElement).getByRole("button", { name: "Play Evening" })).toBeEnabled();
  expect(draftCard).toHaveClass("music-song--draft");
  expect(within(draftCard as HTMLElement).getByText("Draft · Not generated")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Play Evening (2)" })).not.toBeInTheDocument();
  expect(screen.getByText("Audio unavailable")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Play Missing" })).not.toBeInTheDocument();
});

it("keeps the original audio playing when editing creates a draft", async () => {
  const original = { ...newSong(), title: "Evening", style: "Jazz", status: "completed" as const, assetId: "original" };
  const asset = { id: "original", kind: "audio" as const, name: "Evening", relativePath: "media/evening.wav", durationMs: 30000, mimeType: "audio/wav", createdAt: original.createdAt };
  const { container } = render(<Harness initial={{ ...createConfig(), musicSongs: [original], assets: [asset] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Play Evening" }));
  await waitFor(() => expect(container.querySelector("audio")).toHaveAttribute("src", "blob:song"));
  fireEvent.canPlay(container.querySelector("audio")!);
  fireEvent.play(container.querySelector("audio")!);
  const pauses = vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length;
  fireEvent.change(screen.getByLabelText("Music lyrics"), { target: { value: "New lyrics" } });
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(pauses);
  expect(readMediaFileUrl).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Pause audio" })).toBeEnabled();
  expect(latest.musicSongs![0]).toEqual(original);
});

it("resizes both waveform layers and previews seek times without reloading audio", async () => {
  let resize: (width: number) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(update: ResizeObserverCallback) {
      resize = width => update([{ contentRect: { width } } as ResizeObserverEntry], this as ResizeObserver);
    }
    observe() { resize(480); }
    unobserve() {}
    disconnect() {}
  });
  const asset = { id: "song", kind: "audio" as const, name: "Song", relativePath: "media/song.wav",
    durationMs: 30000, mimeType: "audio/wav", createdAt: newSong().createdAt };
  const onSeek = vi.fn();
  const { container } = render(<SongWaveform asset={asset} folderPath="C:/Music" duration={30}
    audio={{ current: document.createElement("audio") }} playing={false} onSeek={onSeek} />);
  const bars = () => container.querySelector(".score-wave__upcoming path")?.getAttribute("d");
  await waitFor(() => expect(bars()?.match(/M/g)).toHaveLength(120));
  act(() => resize(960));
  expect(bars()?.match(/M/g)).toHaveLength(240);
  expect(container.querySelector(".score-wave__played path")).toHaveAttribute("d", bars());
  const slider = screen.getByRole("slider", { name: "Seek waveform" });
  vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 0, 960, 80));
  fireEvent(slider, new MouseEvent("pointermove", { bubbles: true, clientX: 500 }));
  expect(container.querySelector(".score-wave__hover")).toHaveTextContent("0:15");
  expect(onSeek).not.toHaveBeenCalled();
  fireEvent.pointerLeave(slider);
  expect(container.querySelector(".score-wave__hover")).toBeNull();
  expect(loadAudioWaveform).toHaveBeenCalledOnce();
});

it.each([
  ["Transcribing with SheetSage2", "completed"],
  ["Generating ABC", "cancelled"],
  ["Generating ABC", "failed"],
] as const)("locks ABC source during %s and restores editing when %s", (detail, outcome) => {
  const song = { ...newSong(), title: "Rain" };
  const initial = { ...createConfig(), musicSongs: [song] };
  const work = { kind: "music", sceneId: song.id, detail, progress: 0.4 } as WorkItem;
  const view = (status: WorkItem["status"]) => <Harness initial={initial} workItems={[{ ...work, status }]} />;
  const { rerender } = render(view("queued"));
  fireEvent.click(screen.getByRole("button", { name: "Select Rain" }));
  const editor = screen.getByRole("textbox", { name: "Source" });
  expect(editor).toBeDisabled();
  rerender(view("generating"));
  expect(editor).toBeDisabled();
  fireEvent.change(editor, { target: { value: "ignored" } });
  expect(latest.musicSongs).toEqual([song]);
  rerender(view("encoding"));
  expect(editor).toBeDisabled();
  rerender(view(outcome));
  expect(editor).toBeEnabled();
  fireEvent.change(editor, { target: { value: "X:1\nK:C\nCDEF|" } });
  expect(latest.musicSongs![0].settings.abc).toBe("X:1\nK:C\nCDEF|");
});

it("edits draft ABC in the song view and offers score-only generation independently of batch size", () => {
  render(<Harness />);
  fireEvent.click(within(screen.getByRole("toolbar", { name: "Audio tools" })).getByRole("button", { name: "New song" }));
  const abc = "X:1\nK:C\nCDEF|\n";
  const editor = screen.getByRole("textbox", { name: "Source" });
  expect(screen.queryByRole("slider", { name: "Seek waveform" })).toBeNull();
  fireEvent.change(editor, { target: { value: abc } });
  fireEvent.change(screen.getByLabelText("Music style"), { target: { value: "Folk" } });
  const song = latest.musicSongs![0];
  expect(song.settings.abc).toBe(abc);
  fireEvent.click(screen.getByRole("button", { name: "Audio" }));
  fireEvent.click(screen.getByRole("button", { name: "Select New song" }));
  expect(screen.getByRole("textbox", { name: "Source" })).toHaveValue(abc);
  fireEvent.click(screen.getByRole("button", { name: "Generation options" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "Count" }), { target: { value: "3" } });
  const abcButton = screen.getByRole("button", { name: "Generate ABC" });
  expect(screen.getByRole("spinbutton", { name: "Count" }).compareDocumentPosition(abcButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(abcButton);
  expect(generateAbc).toHaveBeenCalledWith(song.id, expect.objectContaining({ id: "yue2" }));
  expect(generate).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Generation options" })).toBeNull();
});

it("keeps the editor mounted when changing a rendered score and leaves the original intact", () => {
  const song = { ...newSong(), title: "Rain", status: "completed" as const, assetId: "original" };
  const abc = "X:1\nK:C\nCDEF|";
  song.generation = { generatorId: song.generatorId, style: "Folk", settings: song.settings, steps: 6, seed: 1, abc };
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Select Rain" }));
  const editor = screen.getByRole("textbox", { name: "Source" });
  expect(editor).toHaveValue(abc);
  editor.focus();
  fireEvent.change(editor, { target: { value: abc + "G" } });
  expect(editor).toHaveFocus();
  fireEvent.change(editor, { target: { value: abc + "GA" } });
  expect(latest.musicSongs).toHaveLength(2);
  expect(latest.musicSongs![0]).toEqual(song);
  expect(latest.musicSongs![1]).toMatchObject({ status: "draft", assetId: null, generation: null, settings: { abc: abc + "GA" } });
});

function stubScorePreview() {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("Worker", class {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(abc: string) { this.onmessage?.({ data: parseMusicScore(abc) }); }
    terminate() {}
  });
}

it("selects the first bar of each section when the audio clock truncates fractional seeks", async () => {
  stubScorePreview();
  const song = { ...newSong(), title: "Sections", status: "completed" as const, assetId: "song" };
  song.settings.abc = "X:1\nM:4/4\nL:1/4\nK:C\n% Intro\nC4|D4|E4|F4|\n% Verse\nG4|A4|B4|c4|\n% Chorus\nd4|";
  const { container } = render(<Harness initial={{ ...createConfig(), musicSongs: [song], assets: [
    { id: song.assetId, kind: "audio", name: song.title, relativePath: "media/song.wav", durationMs: 20000,
      mimeType: "audio/wav", createdAt: song.createdAt },
  ] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Select Sections" }));
  const audio = container.querySelector("audio")!;
  let time = 0;
  Object.defineProperties(audio, {
    duration: { value: 20 },
    currentTime: { get: () => time, set: (value: number) => { time = Math.trunc(value * 1e6) / 1e6; } },
  });
  fireEvent.loadedMetadata(audio);
  const sections = await screen.findByRole("navigation", { name: "Song sections" });
  for (const [name, bar] of [["Verse", 5], ["Chorus", 9], ["Verse", 5], ["Intro", 1]] as const) {
    const button = within(sections).getByRole("button", { name: new RegExp(name) });
    fireEvent.click(button);
    fireEvent.seeked(audio);
    expect(audio.currentTime).toBeCloseTo((bar - 1) * 20 / 9, 5);
    expect(button).toHaveAttribute("aria-current", "true");
    expect(screen.getByText(name + " · Bar " + bar + " of 9")).toBeVisible();
    expect(container.querySelector(".score-grid .score-cursor")).toBeVisible();
  }
});

it.each(["Grid", "List"])("opens a generated score from %s and follows playback and waveform seeks", async view => {
  stubScorePreview();
  const song = { ...newSong(), title: "First", status: "completed" as const, assetId: "song-a" };
  const abc = "X:1\nM:4/4\nQ:1/4=120\nL:1/4\nK:C\nC4|D4|E4|F4|G4|A4|";
  song.generation = { generatorId: song.generatorId, style: "Jazz", settings: song.settings, steps: 10, seed: 1, abc };
  const second = { ...newSong(), status: "completed" as const, title: "Second", assetId: "song-b" };
  second.settings.abc = `X:1
M:4/4
L:1/4
Q:1/4=60
V: Vocal
V: Ins
K:C
% intro
V: Vocal
z4|z4|z4|z4|
V: Ins
C4|D4|E4|F4|
% verse
V: Vocal
"G"G4|"Am"A4|
V: Ins
G4|Z|`;
  const config = { ...createConfig(), musicSongs: [song, second], assets: [song, second].map(item => ({ id: item.assetId, kind: "audio" as const, name: item.title,
    relativePath: "media/" + item.assetId + ".wav", durationMs: 30000, mimeType: "audio/wav", createdAt: item.createdAt })) };
  const { container } = render(<Harness initial={config} />);
  fireEvent.click(screen.getByRole("button", { name: view + " view" }));
  fireEvent.click(screen.getByRole("button", { name: "Select First" }));
  expect(await screen.findByRole("img", { name: "ABC melody" })).toBeVisible();
  expect(loadAudioWaveform).toHaveBeenCalledWith("C:/Music", config.assets[0], song.assetId);
  const audio = container.querySelector("audio")!;
  // The six written bars take 12 seconds at 120 BPM, but the audio lasts 30.
  Object.defineProperty(audio, "duration", { value: 30, configurable: true });
  fireEvent.loadedMetadata(audio);
  audio.currentTime = 6.25;
  fireEvent.timeUpdate(audio);
  expect(screen.getByText("Bar 4 of 6")).toBeVisible();
  expect(screen.getByRole("slider", { name: "Audio playback position" })).toHaveValue("6.25");
  expect(screen.getByRole("slider", { name: "Seek waveform" })).toHaveValue("6.25");
  expect(screen.getByRole("slider", { name: "Seek waveform" })).toHaveAttribute("aria-valuetext", "0:06 of 0:30");
  fireEvent.change(screen.getByRole("slider", { name: "Seek waveform" }), { target: { value: 22.5 } });
  expect(audio.currentTime).toBe(22.5);
  expect(screen.getByText("Score ended")).toBeVisible();
  expect(container.querySelector(".score-active-note")).toBeNull();
  fireEvent.change(screen.getByRole("slider", { name: "Seek waveform" }), { target: { value: 8.5 } });
  expect(screen.getByText("Bar 5 of 6")).toBeVisible();
  expect(container.querySelector(".score-active-note")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  expect(container.querySelector("mark")).toHaveTextContent("G4");
  audio.currentTime = 0;
  fireEvent.ended(audio);
  expect(await screen.findByRole("heading", { name: "Audio > Second" })).toBeVisible();
  expect(screen.getByRole("img", { name: "ABC melody" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Next bars" }));
  const notes = [...container.querySelectorAll(".score-grid title")];
  const block = (voice: string) => notes.find(title => title.textContent?.startsWith(voice))!.nextElementSibling!;
  expect(block("Vocal")).toHaveAttribute("x", block("Instrument").getAttribute("x"));
  expect(block("Vocal").getAttribute("y")).not.toBe(block("Instrument").getAttribute("y"));
  expect(container.querySelectorAll(".score-guide")).toHaveLength(3);
  // The second song ends early relative to the written 24 seconds, on a
  // partial page with a vocal and three sustained chord tones.
  Object.defineProperty(audio, "duration", { value: 21 });
  fireEvent.loadedMetadata(audio);
  // Four bars of introduction at 60 BPM still take 16 seconds. Shortening
  // the last bar must not bring the vocal or its chord guide in early.
  fireEvent.change(screen.getByRole("slider", { name: "Seek waveform" }), { target: { value: 15.9 } });
  expect(screen.getByText("intro · Bar 4 of 6")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /verse/i }));
  expect(audio.currentTime).toBe(16);
  expect(screen.getByText("verse · Bar 5 of 6")).toBeVisible();
  audio.currentTime = 19.9;
  fireEvent.timeUpdate(audio);
  fireEvent.click(screen.getByRole("button", { name: "Source" }));
  expect(container.querySelector("mark")).toHaveTextContent("G4");
  fireEvent.click(screen.getByRole("button", { name: "Melody" }));
  audio.currentTime = 20.9;
  fireEvent.timeUpdate(audio);
  expect(container.querySelectorAll(".score-active-note")).toHaveLength(4);
  audio.currentTime = 21;
  fireEvent.ended(audio);
  expect(screen.getByText("Score ended")).toBeVisible();
  expect(container.querySelector(".score-grid .score-cursor")).toBeVisible();
  expect(container.querySelector(".score-active-note")).toBeNull();
  audio.currentTime = 0;
  fireEvent.seeking(audio);
  expect(screen.getByText(/Bar 1 of 6/)).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Select Second" })).toHaveAttribute("aria-pressed", "true");
});

it("ends the playhead on a cut vocal page and keeps later bars available for browsing", async () => {
  stubScorePreview();
  const song = { ...newSong(), title: "Short render", assetId: "short" };
  song.settings.abc = "X:1\nM:4/4\nL:1/4\nQ:1/4=120\nV: Vocal\nK:C\n% Verse\nC4|D4|E4|F4|G4|A4|\n% Chorus\nB4|c4|B4|A4|";
  const { container } = render(<Harness initial={{ ...createConfig(), musicSongs: [song], assets: [
    { id: song.assetId, name: song.title, kind: "audio", mimeType: "audio/wav", relativePath: "media/short.wav",
      durationMs: 11000, createdAt: song.createdAt },
  ] }} />);
  const audio = container.querySelector("audio")!;
  fireEvent.click(screen.getByRole("button", { name: "Select Short render" }));
  Object.defineProperty(audio, "duration", { value: 11 });
  fireEvent.loadedMetadata(audio);
  const grid = await screen.findByRole("img", { name: "ABC melody" });
  audio.currentTime = 10.9;
  fireEvent.timeUpdate(audio);
  expect(screen.getByText("Verse · Bar 6 of 10")).toBeVisible();
  expect(screen.getByRole("button", { name: /Chorus/ })).toBeDisabled();
  expect(within(grid).queryByText("7")).toBeNull();
  // The last page spans 8–11 seconds, including only the audible half of bar 6.
  fireEvent.click(grid, { clientX: 400 });
  expect(audio.currentTime).toBe(9.5);
  audio.currentTime = 11;
  fireEvent.ended(audio);
  expect(screen.getByText("Score ended")).toBeVisible();
  expect(container.querySelector(".score-grid .score-cursor")).toBeVisible();
  expect(container.querySelector(".score-active-note")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next bars" }));
  expect(container.querySelector(".score-position")).toHaveTextContent("Bars 7–10");
  expect(container.querySelector(".score-grid .score-cursor")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Previous bars" }));
  expect(screen.getByText("Score ended")).toBeVisible();
});

function renderAudioGeneration(kind: "music" | "speech") {
  const project = createConfig();
  const older = { ...newSong(), title: "Older", status: "completed" as const, assetId: "older" };
  const draft = { ...(kind === "speech" ? newSpeech("drama3") : newSong()), title: "Fresh", status: "generating" as const };
  const asset = (id: string, name: string) => ({ id, kind: "audio" as const, name, relativePath: `media/${id}.wav`,
    durationMs: 30000, mimeType: "audio/wav", createdAt: project.createdAt });
  const olderAsset = asset("older", older.title);
  const result = asset("result", draft.title);
  const view = (complete: boolean, active = true) => <MusicView active={active} folderPath="C:/Music" onChange={vi.fn()}
    onGenerate={generate} onCancel={vi.fn()} workItems={[]} config={{ ...project,
      musicSongs: [complete ? { ...draft, status: "completed", assetId: result.id } : draft, older],
      assets: complete ? [olderAsset, result] : [olderAsset],
    }} />;
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => `blob:${asset.relativePath}`);
  const { container, rerender } = render(view(false));
  const audio = container.querySelector("audio")!;
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const loadOlder = async () => {
    click("Play Older");
    await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/older.wav"));
  };
  return { audio, click, loadOlder, finish: (active = true) => rerender(view(true, active)) };
}

it("loads a selected speech result into an empty player and honors Play while it loads", async () => {
  const { audio, click, finish } = renderAudioGeneration("speech");
  expect(audio).not.toHaveAttribute("src");
  finish();
  expect(screen.getByLabelText("Audio player")).toHaveTextContent("Fresh");
  expect(audio.play).not.toHaveBeenCalled();
  click("Play audio");
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/result.wav"));
  fireEvent.canPlay(audio);
  expect(audio.play).toHaveBeenCalledOnce();
});

it.each(["music", "speech"] as const)("cues selected %s when generation finishes with the player paused", async kind => {
  const { audio, click, loadOlder, finish } = renderAudioGeneration(kind);
  await loadOlder();
  fireEvent.canPlay(audio);
  fireEvent.play(audio);
  fireEvent.pause(audio);
  vi.mocked(audio.play).mockClear();
  finish();
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/result.wav"));
  expect(screen.getByLabelText("Audio player")).toHaveTextContent("Fresh");
  fireEvent.canPlay(audio);
  expect(audio.play).not.toHaveBeenCalled();
  click("Play audio");
  expect(audio.play).toHaveBeenCalledOnce();
  expect(audio).toHaveAttribute("src", "blob:media/result.wav");
});

it.each(["playing", "loading", "unselected", "hidden"] as const)("leaves the player alone on completion when %s", async state => {
  const { audio, click, loadOlder, finish } = renderAudioGeneration("music");
  await loadOlder();
  if (state !== "loading") {
    fireEvent.canPlay(audio);
    fireEvent.play(audio);
    if (state !== "playing") fireEvent.pause(audio);
  }
  if (state === "unselected") click("Select Older");
  if (state === "playing") click("Select Fresh"); // A score preview must not override playback either.
  finish(state !== "hidden");
  if (state === "hidden") finish();
  if (state === "loading") fireEvent.canPlay(audio);
  fireEvent.pause(audio);
  expect(audio).toHaveAttribute("src", "blob:media/older.wav");
  expect(screen.getByLabelText("Audio player")).toHaveTextContent("Older");
  expect(audio.play).toHaveBeenCalledOnce();
  expect(readMediaFileUrl).toHaveBeenCalledOnce();
});

it("keeps the active song's card in sync with pause, resume and track changes", async () => {
  const songs = ["First", "Second"].map(title => ({ ...newSong(), title, assetId: title }));
  const assets = songs.map(song => ({ id: song.assetId, kind: "audio" as const, name: song.title,
    relativePath: `media/${song.title}.wav`, durationMs: 30000, mimeType: "audio/wav", createdAt: song.createdAt }));
  vi.mocked(readMediaFileUrl).mockImplementation(async (_, asset) => `blob:${asset.relativePath}`);
  const { container } = render(<Harness initial={{ ...createConfig(), musicSongs: songs, assets }} />);
  const audio = container.querySelector("audio")!;
  const button = (name: string) => screen.getByRole("button", { name });
  fireEvent.click(button("Play First"));
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/First.wav"));
  fireEvent.canPlay(audio);
  fireEvent.play(audio);
  expect(button("Play Second")).toBeEnabled();
  audio.currentTime = 12;
  vi.mocked(audio.pause).mockClear();
  fireEvent.click(button("Pause First"));
  expect(audio.pause).toHaveBeenCalledOnce();
  fireEvent.pause(audio);
  expect(button("Play audio")).toBeEnabled();
  fireEvent.click(button("List view"));
  fireEvent.click(button("Play First"));
  expect(audio.play).toHaveBeenCalledTimes(2);
  expect(audio.currentTime).toBe(12);
  expect(readMediaFileUrl).toHaveBeenCalledOnce();
  fireEvent.play(audio);
  expect(button("Pause First")).toBeEnabled();
  fireEvent.click(button("Next track"));
  await waitFor(() => expect(audio).toHaveAttribute("src", "blob:media/Second.wav"));
  fireEvent.canPlay(audio);
  fireEvent.play(audio);
  expect(button("Play First")).toBeEnabled();
  expect(button("Pause Second")).toBeEnabled();
  fireEvent.click(button("Pause audio"));
  fireEvent.pause(audio);
  expect(button("Play Second")).toBeEnabled();
});

it("plays generated audio and creates a reference for the context-clicked song", async () => {
  const first = { ...newSong(), title: "First", status: "completed" as const, assetId: "song-a" };
  const second = { ...newSong(), title: "Second", status: "completed" as const, assetId: "song-b" };
  const config = { ...createConfig(), musicSongs: [first, second], assets: [first, second].map((song) => ({ id: song.assetId, kind: "audio" as const, name: song.title, relativePath: `media/${song.assetId}.wav`, durationMs: 30000, mimeType: "audio/wav", createdAt: song.createdAt })) };
  const { container } = render(<Harness initial={config} />);
  fireEvent.click(screen.getByRole("button", { name: "Play First" }));
  await waitFor(() => expect(container.querySelector("audio")).toHaveAttribute("src", "blob:song"));
  fireEvent.canPlay(container.querySelector("audio")!);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  fireEvent.play(container.querySelector("audio")!);
  expect(screen.getByRole("button", { name: "Pause audio" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Select Second" }));
  expect(readMediaFileUrl).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("textbox", { name: "Source" })).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Audio" }));
  fireEvent.contextMenu(screen.getByRole("button", { name: "Select First" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Create Reference" }));
  expect(latest.references.at(-1)).toMatchObject({ kind: "audio", name: "First", relativePath: "media/song-a.wav", audio: { startSeconds: 0, durationSeconds: 15 } });
});

it("shows exact music inputs separately for generation, ABC and the recorded request", () => {
  const song = newSong();
  song.style = "  Jazz, muted trumpet\nWarm bass  ";
  song.settings.lyrics = "[Verse]\nLate again\n";
  song.status = "completed";
  song.generation = { generatorId: song.generatorId, style: song.style, settings: { ...song.settings },
    abc: "X:1\nK:C\nCDEF|", steps: song.steps, seed: 1 };
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  expect(screen.queryByRole("button", { name: "Debug prompt" })).toBeNull();
  act(() => saveDebugOptionsEnabled(true));
  fireEvent.click(screen.getByRole("button", { name: "Debug prompt" }));
  const dialog = within(screen.getByRole("dialog", { name: "Debug prompt" }));
  expect(dialog.getByLabelText("Style prompt").textContent).toBe(song.style);
  const lyrics = dialog.getByLabelText("Lyrics");
  expect(lyrics.textContent).toBe(song.settings.lyrics);
  fireEvent.keyDown(lyrics, { key: "a", ctrlKey: true });
  expect(window.getSelection()?.toString()).toBe(song.settings.lyrics);
  expect(dialog.getByLabelText("ABC score").textContent).toBe(song.generation.abc);
  fireEvent.click(dialog.getByRole("tab", { name: "Generate ABC" }));
  expect(dialog.queryByLabelText("ABC score")).toBeNull();
  expect(dialog.getByLabelText("Lyrics").textContent).toBe(song.settings.lyrics);
  fireEvent.click(dialog.getByRole("tab", { name: "Last generation" }));
  expect(dialog.queryByLabelText("ABC score")).toBeNull();
  expect(dialog.getByLabelText("Style prompt").textContent).toBe(song.generation.style);
  act(() => saveDebugOptionsEnabled(false));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(generate).not.toHaveBeenCalled();
  expect(generateAbc).not.toHaveBeenCalled();
});

it("shows the compiled Drama 3 and H3 requests without decoding recordings or starting generation", () => {
  saveDebugOptionsEnabled(true);
  installH3TestDependencies();
  const templates = loadGeneratorTemplateSettings().templates;
  const drama = templates.find(item => item.id === "drama3")!;
  const h3 = templates.find(item => item.id === "minimax-h3-references")!;
  const song = newSpeech(drama.id);
  song.style = "Clear voices.";
  Object.assign(song.speech!, { language: "French", speakerNames: ["Roy", "Mia"],
    text: "<|speaker:1|> [excited] Bonjour !\n<|speaker:0|> Ah [pause] bon ? [long pause]",
    voices: [{ speaker: 1, referenceId: "mia", transcript: "  Bonjour.  " }] });
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: "Debug prompt" }));
    return within(screen.getByRole("dialog", { name: "Debug prompt" }));
  };
  const first = open();
  const request = prepareSpeech(song, drama).drama!;
  expect(first.getByLabelText("Speech prompt").textContent).toBe(request.text);
  expect(request.text).toBe("<|speaker:1|> [excited] Bonjour !\n<|speaker:0|> Ah [break] bon ? [long-break]");
  expect(first.getByLabelText("Voice 1 transcript").textContent).toBe("<|speaker:1|> Bonjour.");
  fireEvent.click(first.getByRole("button", { name: "Close" }));
  choose("Speech generator", /MiniMax H3 .*References/);
  const second = open();
  const prompt = second.getByLabelText("Speech prompt").textContent;
  expect(prompt).toBe(prepareSpeech(song, h3).h3!.prompt);
  expect(prompt).toContain("Speaker (S2) has the voice characteristics of <Audio 1>. Clear voices.");
  expect(prompt).toContain("(S2) says with an excited tone <d>[French] Bonjour !</d>");
  expect(second.queryByLabelText("Voice 1 transcript")).toBeNull();
  expect(generateSpeech).not.toHaveBeenCalled();
  expect(latest.musicSongs![0].speech).toEqual(song.speech);
});

it("offers H3 speech controls and accepts a voice clip without a transcript", () => {
  installH3TestDependencies();
  const settings = loadGeneratorTemplateSettings();
  const refs = settings.templates.find(item => item.id === "minimax-h3-references")!;
  refs.paths.transformer = "D:/ref2va.safetensors";
  saveGeneratorTemplateSettings(settings);
  const project = createConfig();
  project.references = [{ id: "guest", kind: "audio", relativePath: "references/guest.wav",
    name: "Guest", description: "", intendedUse: [], createdAt: project.createdAt, audio: { startSeconds: 0, durationSeconds: 3 } }];
  render(<Harness initial={project} />);
  fireEvent.click(within(screen.getByRole("toolbar", { name: "Audio tools" })).getByRole("button", { name: "New speech" }));
  const inspector = within(screen.getByLabelText("Speech settings"));
  choose("Speech generator", /MiniMax H3 .*References/);
  const duration = inspector.getByRole("slider", { name: "Speech duration slider" });
  expect(duration).toHaveAttribute("max", "180");
  expect(duration).toHaveValue("4.5");
  fireEvent.change(duration, { target: { value: "180" } });
  expect(inspector.getByLabelText("Speech duration")).toHaveValue(180);
  const steps = inspector.getByRole("slider", { name: "Speech steps slider" });
  expect(steps).toHaveAttribute("min", "2");
  expect(steps).toHaveAttribute("max", "100");
  expect(steps).toHaveValue("9");
  fireEvent.change(steps, { target: { value: "16" } });
  expect(inspector.getByLabelText("Speech steps")).toHaveValue(16);
  fireEvent.click(inspector.getByRole("button", { name: "Reset speech steps" }));
  expect(steps).toHaveValue("9");
  fireEvent.change(inspector.getByLabelText("Speech steps"), { target: { value: "21" } });
  expect(steps).toHaveValue("21");
  typePrompt(inspector.getByLabelText("Speech script"), "Bonjour !");
  fireEvent.change(inspector.getByLabelText("Speech language"), { target: { value: "French" } });
  fireEvent.change(inspector.getByLabelText("Voice and delivery"), { target: { value: "Cheerful" } });
  fireEvent.click(inspector.getByLabelText("Edit line 1 speaker"));
  choose("Speaker 1 voice reference", /Guest/);
  expect(inspector.queryByLabelText("Speaker 1 reference transcript")).toBeNull();
  const submit = inspector.getByRole("button", { name: "Generate" });
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  const draft = latest.musicSongs![0];
  expect(generateSpeech).toHaveBeenCalledWith(draft.id, expect.objectContaining({ id: refs.id }));
  expect(draft).toMatchObject({ style: "Cheerful", speech: { text: "<|speaker:0|> Bonjour !", language: "French", duration: 180, steps: 21, voices: [{ referenceId: "guest", transcript: "" }] } });
  choose("Speech generator", /Drama 3/);
  expect(inspector.queryByLabelText("Speech steps")).toBeNull();
  expect(inspector.getByLabelText("Speaker 1 reference transcript")).toBeInTheDocument();
  expect(inspector.queryByLabelText("Voice and delivery")).toBeNull();
  expect(submit).toBeDisabled();
  choose("Speech generator", /MiniMax H3 .*References/);
  expect(inspector.getByLabelText("Speech steps")).toHaveValue(21);
});

it("edits dialogue, reorders lines, and keeps speaker references across generators", () => {
  installH3TestDependencies();
  const settings = loadGeneratorTemplateSettings();
  const refs = settings.templates.find(item => item.id === "minimax-h3-references")!;
  refs.paths.transformer = "D:/ref2va.safetensors";
  saveGeneratorTemplateSettings(settings);
  const project = createConfig();
  project.musicSongs = [newSpeech(refs.id)];
  project.references = [
    { id: "host", kind: "audio", relativePath: "host.wav", name: "Studio", description: "", intendedUse: [],
      createdAt: project.createdAt, audio: { startSeconds: 0, durationSeconds: 3 } },
    { id: "guest", kind: "lipsync", relativePath: "guest.wav", name: "Interview", description: "", intendedUse: [],
      createdAt: project.createdAt, lipsync: { language: "en", text: "Good evening.", durationSeconds: 3, cues: [] } },
  ];
  render(<Harness initial={project} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  click("Edit line 1 speaker");
  fill("Speaker 1 name", "Leah");
  choose("Speaker 1 voice reference", /Studio/);
  click("Add line");
  choose("Line 2 speaker", "New speaker");
  fill("Speaker 2 name", "Jasper");
  choose("Speaker 2 voice reference", /Interview/);
  expect(screen.queryByLabelText("Speaker 1 reference transcript")).toBeNull();
  typePrompt(screen.getByLabelText("Dialogue line 1"), "Hello!");
  typePrompt(screen.getByLabelText("Dialogue line 2"), "Welcome.");
  click("Add line");
  expect(screen.getByLabelText("Dialogue line 3")).toHaveFocus();
  typePrompt(screen.getByLabelText("Dialogue line 3"), "Thanks.");
  click("Move line 3 up");
  choose("Line 2 speaker", "Jasper");
  expect(screen.queryByRole("button", { name: "Save dialogue" })).toBeNull();
  expect(latest.musicSongs![0].speech).toMatchObject({
    speakerNames: ["Leah", "Jasper"], text: "<|speaker:0|> Hello!\n<|speaker:1|> Thanks.\n<|speaker:1|> Welcome.",
    voices: [{ speaker: 0, referenceId: "host", transcript: "" }, { speaker: 1, referenceId: "guest", transcript: "Good evening." }],
  });
  expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
  choose("Speech generator", /Drama 3/);
  expect(screen.getByLabelText("Speaker 2 reference transcript")).toHaveValue("Good evening.");
  expect(screen.getByLabelText("Line 2 speaker")).toHaveTextContent("Jasper");
  expect(screen.getByRole("status")).toHaveTextContent(/transcript for Leah/);
  fill("Speaker 1 reference transcript", "Hi there.");
  click("Delete line 2");
  expect(screen.getByLabelText("Speaker 1 reference transcript")).toHaveValue("Hi there.");
  expect(screen.getByLabelText("Dialogue line 2")).toHaveTextContent("Welcome.");
  fireEvent.keyDown(screen.getByLabelText("Dialogue line 1"), { key: "Enter", ctrlKey: true });
  expect(screen.getByLabelText("Dialogue line 2")).toHaveFocus();
  expect(screen.getByLabelText("Dialogue line 3")).toHaveTextContent("Welcome.");
  click("Edit line 2 speaker");
  fill("Speaker 2 name", "Leah");
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
  click("Edit line 1 speaker");
  choose("Speaker 1 voice reference", "No reference");
  expect(latest.musicSongs![0].speech!.voices).toHaveLength(1);
});

it("offers project speakers on every script line and keeps unrecorded speakers local to the clip", () => {
  const project = createConfig();
  project.musicSongs = [newSpeech("drama3"), { ...newSpeech("drama3"), title: "Another" }];
  project.references = [
    { id: "host", kind: "audio", relativePath: "host.wav", name: "Leah", description: "", intendedUse: ["speaker"], createdAt: project.createdAt },
    { id: "sound", kind: "audio", relativePath: "sound.wav", name: "Birds", description: "", intendedUse: [], createdAt: project.createdAt },
  ];
  const { unmount } = render(<Harness initial={project} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  typePrompt(screen.getByLabelText("Speech script"), "First line");
  choose("Line 1 speaker", "Leah");
  fireEvent.change(screen.getByLabelText("Speaker 1 reference transcript"), { target: { value: "Hello" } });
  click("Add line");
  choose("Line 2 speaker", "New speaker");
  expect(screen.getByLabelText("Speaker 2 name")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Speaker 2 name"), { target: { value: "Mira" } });
  typePrompt(screen.getByLabelText("Dialogue line 2"), "Second line");
  click("Add line");
  expect(screen.getByLabelText("Line 3 speaker")).toHaveTextContent("Leah");
  expect(latest.musicSongs![0].speech).toMatchObject({
    speakerNames: ["Leah", "Mira"], voices: [{ speaker: 0, referenceId: "host", transcript: "Hello" }],
    text: "<|speaker:0|> First line\n<|speaker:1|> Second line\n<|speaker:0|> ",
  });
  click("Select Another");
  fireEvent.click(screen.getByLabelText("Line 1 speaker"));
  expect(screen.queryByRole("option", { name: /Mira|Birds/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "Leah" }));
  expect(latest.musicSongs![1].speech?.voices[0].referenceId).toBe("host");
  unmount();
  render(<Harness initial={{ ...createConfig(), musicSongs: [newSpeech("drama3")] }} />);
  fireEvent.click(screen.getByLabelText("Line 1 speaker"));
  expect(screen.queryByRole("option", { name: "Leah" })).toBeNull();
});

it("keeps each clip's inline speaker edits in the right inspector", () => {
  const first = newSpeech("drama3");
  const second = { ...newSpeech("drama3"), title: "Another" };
  render(<Harness initial={{ ...createConfig(), musicSongs: [first, second] }} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const panel = within(screen.getByLabelText("Speech settings"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(panel.queryByText("Speakers")).toBeNull();
  expect(panel.getByLabelText("Line 1 speaker")).toBeVisible();
  choose("Line 1 speaker", "New speaker");
  fireEvent.change(panel.getByLabelText("Speaker 1 name"), { target: { value: "Mira" } });
  click("Select Another");
  expect(panel.getByLabelText("Line 1 speaker")).toHaveTextContent("Speaker 1");
  click("Select New speech");
  expect(panel.getByLabelText("Line 1 speaker")).toHaveTextContent("Mira");
  expect(latest.musicSongs![0].speech).toMatchObject({ speakerNames: ["Mira"], voices: [] });
  expect(latest.musicSongs![1]).toEqual(second);
  choose("Line 1 speaker", "New speaker");
  expect(latest.musicSongs![0].speech?.speakerNames).toEqual(["Mira", "Speaker 2"]);
  choose("Line 1 speaker", "Mira");
  expect(latest.musicSongs![0].speech?.speakerNames).toEqual(["Mira"]);
});

it("inserts, replaces and removes speech tags in plain scripts and dialogue lines", () => {
  const song = newSpeech("drama3");
  song.speech!.text = "Hi! Welcome.";
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const script = screen.getByLabelText("Speech script");
  placePromptCaret(script, 4);
  click("Emotion & delivery");
  fireEvent.change(screen.getByLabelText("Find a tag"), { target: { value: "happ" } });
  click("Happy Emotion");
  expect(promptChips(script)).toEqual(["Happy"]);
  expect(latest.musicSongs![0].speech!.text).toBe("Hi! [happy] Welcome.");
  click("Tag Happy");
  click("Whispering Delivery");
  click("Add line");
  choose("Line 2 speaker", "New speaker");
  typePrompt(screen.getByLabelText("Dialogue line 2"), "[laughs] Thanks.");
  expect(latest.musicSongs![0].speech!.text).toBe("<|speaker:0|> Hi! [whispering] Welcome.\n<|speaker:1|> [laughs] Thanks.");
  expect(promptChips(screen.getByLabelText("Dialogue line 2"))).toEqual(["Laughs"]);
  click("Tag Laughs");
  click("Remove tag");
  expect(latest.musicSongs![0].speech!.text).toContain("<|speaker:1|> Thanks.");
});

it("keeps a completed dialogue intact and forks a draft only after an edit", () => {
  const song = newSpeech("drama3");
  song.status = "completed";
  Object.assign(song.speech!, { speakerNames: ["Leah", "Jasper"], text: "<|speaker:0|> Hi!\n<|speaker:1|> Welcome.",
    result: { generatorName: "Drama 3", seed: 1, truncated: false } });
  render(<Harness initial={{ ...createConfig(), musicSongs: [song] }} />);
  fireEvent.click(screen.getByLabelText("Edit line 1 speaker"));
  expect(latest.musicSongs).toEqual([song]);
  typePrompt(screen.getByLabelText("Dialogue line 2"), "Hello!");
  expect(latest.musicSongs![0]).toEqual(song);
  expect(latest.musicSongs![1].speech?.text).toBe("<|speaker:0|> Hi!\n<|speaker:1|> Hello!");
  expect(latest.musicSongs![1].speech?.result).toBeUndefined();
});

it("creates a speech draft with a right-panel generator and paired voice transcripts", () => {
  const settings = loadGeneratorTemplateSettings();
  const drama = settings.templates.find(item => item.modelType === "drama3")!;
  const local = { ...drama, id: "local", name: "Local drama", paths: { ...drama.paths,
    transformer: "D:/model.safetensors", audioVae: "D:/codec.safetensors", tokenizer: "D:/tokenizer.json" } };
  saveGeneratorTemplateSettings({ ...settings, templates: [...settings.templates, local] });
  const project = createConfig();
  project.references = [
    { id: "narrator", kind: "lipsync", relativePath: "references/narrator.wav", name: "Narrator", description: "", intendedUse: [], createdAt: project.createdAt,
      lipsync: { language: "en", text: "Good evening", durationSeconds: 2, cues: [{ startSeconds: 0, endSeconds: 2, text: "Good evening" }] } },
    { id: "guest", kind: "audio", relativePath: "references/guest.wav", name: "Guest", description: "", intendedUse: [], createdAt: project.createdAt },
  ];
  render(<Harness initial={project} />);
  const toolbar = within(screen.getByRole("toolbar", { name: "Audio tools" }));
  fireEvent.click(toolbar.getByRole("button", { name: "New speech" }));
  const inspector = within(screen.getByLabelText("Speech settings"));
  expect(inspector.getByRole("combobox", { name: "Speech generator" })).toHaveTextContent("Local drama");
  expect(screen.queryByLabelText("Music lyrics")).toBeNull();
  const submit = inspector.getByRole("button", { name: "Generate" });
  expect(submit).toBeDisabled();
  typePrompt(inspector.getByLabelText("Speech script"), "Hello!");
  expect(submit).toBeEnabled();
  fireEvent.click(screen.getByLabelText("Edit line 1 speaker"));
  choose("Speaker 1 voice reference", /Narrator/);
  fireEvent.click(screen.getByRole("button", { name: "Add line" }));
  choose("Line 2 speaker", "New speaker");
  choose("Speaker 2 voice reference", /Guest/);
  typePrompt(screen.getByLabelText("Dialogue line 2"), "Welcome!");
  expect(screen.getByLabelText("Speaker 1 reference transcript")).toHaveValue("Good evening");
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Speaker 2 reference transcript"), { target: { value: "Welcome." } });
  fireEvent.click(submit);
  const draft = latest.musicSongs![0];
  expect(draft.speech).toMatchObject({ text: "<|speaker:0|> Hello!\n<|speaker:1|> Welcome!", voices: [{ referenceId: "narrator", transcript: "Good evening" }, { referenceId: "guest", transcript: "Welcome." }] });
  expect(generateSpeech).toHaveBeenCalledWith(draft.id, expect.objectContaining({ id: "local" }));
  expect(generate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Delete line 2"));
  expect(latest.musicSongs![0].speech?.voices).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Select New speech" }));
  expect(toolbar.getByRole("button", { name: "New song" })).toBeVisible();
});
