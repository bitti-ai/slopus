// @vitest-environment jsdom
import { installH3TestDependencies } from "./lib/h3TestUtils";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { markReleaseNotesSeen } from "./lib/releaseNotes";
import { saveGeneratedScene } from "./lib/generatedVideo";
import { listRecentProjects, saveProject } from "./lib/persistence";
import { createProjectConfig, type ProjectRecord } from "./lib/project";
import { enqueueSlopfabGeneration, type SlopfabStatus } from "./lib/runtime";
import { loadReferenceIconAutomation } from "./lib/referenceIconSettings";
import { reportGenerationJobs } from "./lib/nativeShell";
import { getExportJob, resetExportJobForTests, setExportJobForTests } from "./lib/exportJob";
import { EMPTY_ENGINE_SETTINGS, minimaxOriginalTemplate, saveGeneratorTemplateSettings } from "./lib/settings";
import { getWeightDownloadState } from "./lib/weightDownloads";
import { startWeightDiscovery } from "./lib/weightDiscovery";
import { createImageScene } from "./lib/imageScene";
import { saveLoras } from "./lib/loras";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("./lib/weightDownloads", async (original) => ({ ...await original<typeof import("./lib/weightDownloads")>(), getWeightDownloadState: vi.fn(() => null), subscribeWeightDownloads: () => () => undefined }));
vi.mock("./lib/nativeShell", async (original) => ({ ...await original<typeof import("./lib/nativeShell")>(), reportGenerationJobs: vi.fn(async () => undefined) }));
vi.mock("./lib/generatedVideo", () => ({ saveGeneratedScene: vi.fn(), releaseRendered: vi.fn(async () => true) }));
vi.mock("./lib/timelineThumbnails", async (original) => ({ ...await original<typeof import("./lib/timelineThumbnails")>(), purgeTimelineThumbnails: vi.fn(async () => undefined) }));
vi.mock("./lib/persistence", async (original) => ({ ...await original<typeof import("./lib/persistence")>(), isTauri: () => true, listRecentProjects: vi.fn(), saveProject: vi.fn() }));
vi.mock("./lib/runtime", async (original) => ({
  ...await original<typeof import("./lib/runtime")>(),
  getRuntimeStatus: async () => ({ providers: [], slopfab: { state: "ready", detail: "Ready", models: [] } as unknown as SlopfabStatus }),
  resolveSlopfabPlan: vi.fn(async () => ({ alignedFrames: 120, canvasWidth: 736, canvasHeight: 416 })),
  enqueueSlopfabGeneration: vi.fn(async () => undefined),
}));
const handlers = new Map<string, (event: { payload: unknown }) => void>();
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); installH3TestDependencies(); handlers.clear();
  vi.mocked(getWeightDownloadState).mockReturnValue(null);
  vi.mocked(invoke).mockImplementation(async () => undefined);
  markReleaseNotesSeen();
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.mocked(listen).mockImplementation((async (name: string, handler: (event: { payload: unknown }) => void) => { handlers.set(name, handler); return () => handlers.delete(name); }) as unknown as typeof listen);
  vi.mocked(saveProject).mockImplementation(async (record) => record);
  vi.mocked(saveGeneratedScene).mockResolvedValue({ relativePath: "media/generated/queued-result.mp4", bytes: 42, note: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetExportJobForTests(); });

it("follows a search started before React mounts and cancels it independently of generation", async () => {
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [], unreadable: [] });
  let finish!: () => void;
  let checkIndex!: () => void;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "discover_weights") {
      const progress = (args as { progress: { onmessage: (value: unknown) => void } }).progress;
      const scan = { files: 2, folders: 78, indexing: false, verifying: false, matches: {}, cancelled: false };
      checkIndex = () => progress.onmessage({ ...scan, indexing: true });
      progress.onmessage(scan);
      return new Promise((resolve) => { finish = () => resolve({ ...scan, cancelled: true }); });
    }
    if (command === "cancel_weight_discovery") finish();
    if (command === "find_downloaded_weights" || command === "check_weight_files") return {};
    if (command === "weight_download_hardware") return [];
  });
  const search = startWeightDiscovery();
  await vi.waitFor(() => expect(finish).toBeDefined());
  render(<App />);
  const button = screen.getByRole("button", { name: "Work queue" });
  expect(button).toHaveTextContent("1");
  expect(button).toHaveClass("icon-button--busy");
  fireEvent.click(button);
  expect(screen.getByRole("region", { name: "Local weight search" })).toHaveTextContent("78 folders");
  act(() => checkIndex());
  expect(screen.getByRole("region", { name: "Local weight search" })).toHaveTextContent("Checking file index");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel local weight search" }));
    await search;
  });
  expect(invoke).toHaveBeenCalledWith("cancel_weight_discovery");
  expect(button).not.toHaveClass("icon-button--busy");
  expect(screen.getByRole("region", { name: "Local weight search" })).toHaveTextContent("Cancelled");
  fireEvent.click(screen.getByRole("button", { name: "Clear finished" }));
  expect(screen.getByText("No work yet")).toBeInTheDocument();
});

it("keeps icon confirmation available after returning to the library", async () => {
  const config = createProjectConfig({ name: "Icon project", prompt: "A quiet scene", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 });
  config.references = [{ id: "hero", kind: "text", name: "Hero", description: "A friendly explorer", intendedUse: ["character"], createdAt: "2026-09-08T00:00:00.000Z" }];
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [{ folderPath: "C:/Icon project", config }], unreadable: [] });
  render(<App />);
  fireEvent.doubleClick(await screen.findByRole("option", { name: "Icon project" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to project library" }));
  const dialog = await screen.findByRole("dialog", { name: "Generate reference icons?" }, { timeout: 5000 });
  expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Start generation" }));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
  expect(vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0]).toMatchObject({ stillImage: true, canvasWidth: 768, steps: 20 });
  expect(screen.queryByRole("dialog", { name: "Generate reference icons?" })).toBeNull();
  // Icons can be interrupted safely, so they never hold the window open: the
  // native exit question is only ever told about an empty list.
  expect(vi.mocked(reportGenerationJobs).mock.calls.every(([jobs]) => jobs.length === 0)).toBe(true);
});

it("cancels automatic generation and exposes the remembered choice in Generator settings", async () => {
  const config = createProjectConfig({ name: "Cancel icons", prompt: "A quiet scene", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 });
  config.references = [{ id: "hero", kind: "text", name: "Hero", description: "A friendly explorer", intendedUse: ["character"], createdAt: "2026-09-08T00:00:00.000Z" }];
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [{ folderPath: "C:/Cancel icons", config }], unreadable: [] });
  render(<App />);
  fireEvent.doubleClick(await screen.findByRole("option", { name: "Cancel icons" }));
  const dialog = await screen.findByRole("dialog", { name: "Generate reference icons?" }, { timeout: 5000 });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Don't ask again/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(loadReferenceIconAutomation()).toBe("disabled");
  expect(enqueueSlopfabGeneration).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.getByRole("switch", { name: "Automatic reference icon generation" })).not.toBeChecked();
});

it("keeps the application queue alive while switching projects and saves results to their original project", async () => {
  const record = (name: string): ProjectRecord => ({ folderPath: `C:/${name}`, config: createProjectConfig({ name, prompt: "A quiet scene", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 }) });
  const first = record("First project"), second = record("Second project");
  first.config.generationJobs.push({ ...first.config.generationJobs[0], id: "scene-next", title: "Upcoming scene" });
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [first, second], unreadable: [] });
  render(<App />);
  fireEvent.doubleClick(await screen.findByRole("option", { name: "First project" }));
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  screen.queryAllByRole("button", { name: "Edit Scenes" }).forEach((button) => fireEvent.click(button));
  fireEvent.click(screen.getByRole("button", { name: /^Generate all$/i }));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
  const workId = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].jobId;
  fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to project library" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.doubleClick(screen.getByRole("option", { name: "Second project" }));
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  screen.queryAllByRole("button", { name: "Edit Scenes" }).forEach((button) => fireEvent.click(button));
  fireEvent.change(screen.getByRole("textbox", { name: "Rename First scene" }), { target: { value: "Unsaved second scene" } });
  // The title-bar button counts what is running or waiting.
  expect(screen.getByRole("button", { name: "Work queue" })).toHaveTextContent("2");
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  const panel = screen.getByRole("dialog", { name: "Work queue" });
  expect(within(panel).getByRole("region", { name: "In progress" })).toHaveTextContent("First project");
  for (const [step, percent] of [[2, 27], [8, 73]]) {
    act(() => handlers.get("slopfab-progress")?.({ payload: { jobId: workId, stage: "denoising", step, totalSteps: 10 } }));
    expect(within(panel).getByRole("progressbar", { name: "First scene progress" })).toHaveAttribute("aria-valuenow", String(percent));
    expect(screen.getByRole("button", { name: "Work queue" })).toHaveClass("icon-button--busy");
  }
  expect(within(panel).getByRole("region", { name: "Upcoming work" })).toHaveTextContent("Upcoming scene");
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel Upcoming scene in First project" }));
  expect(within(panel).queryByRole("region", { name: "Upcoming work" })).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Work queue" })).toBeNull();
  await act(async () => { handlers.get("slopfab-job")?.({ payload: { jobId: workId, state: "framesReady", detail: "Ready" } }); });
  await waitFor(() => expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({ folderPath: first.folderPath, config: expect.objectContaining({ generationJobs: expect.arrayContaining([expect.objectContaining({ status: "completed", outputRelativePath: "media/generated/queued-result.mp4" })]) }) })));
  expect(document.querySelector(".project-title")?.textContent).toBe("Second project");
  expect(saveGeneratedScene).toHaveBeenCalledWith(expect.objectContaining({ jobId: workId, folderPath: first.folderPath }));
  expect(vi.mocked(reportGenerationJobs).mock.calls.some(([jobs]) => jobs.some((job) => job.running && job.title.includes("First project")))).toBe(true);
  expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: "Open First scene in First project" }));
  expect(screen.queryByRole("dialog", { name: "Work queue" })).toBeNull();
  expect(screen.queryByRole("main", { name: "Settings" })).toBeNull();
  expect(document.querySelector(".project-title")?.textContent).toBe("First project");
  expect(screen.getByRole("region", { name: "First scene" })).toHaveTextContent(/finished/i);
  expect(screen.getByRole("complementary", { name: "Scene: First scene" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Upcoming scene in First project" }));
  expect(screen.getByRole("complementary", { name: "Scene: Upcoming scene" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to project library" }));
  fireEvent.doubleClick(screen.getByRole("option", { name: "Second project" }));
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  screen.queryAllByRole("button", { name: "Edit Scenes" }).forEach((button) => fireEvent.click(button));
  expect(screen.getByRole("textbox", { name: "Rename Unsaved second scene" })).toHaveValue("Unsaved second scene");
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});

it("opens a download's generator from the queue even while another Settings tab is open", async () => {
  const template = minimaxOriginalTemplate();
  vi.mocked(getWeightDownloadState).mockReturnValue({ templateId: template.id, active: true, field: "transformer", downloaded: 5, total: 10, files: 4, completed: 0, error: null });
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [], unreadable: [] });
  render(<App />);
  await screen.findByRole("heading", { name: "No projects yet" });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: `Open ${template.name} download` }));
  expect(screen.getByRole("textbox", { name: "Generator name" })).toHaveValue(template.name);
  expect(screen.queryByRole("dialog", { name: "Work queue" })).toBeNull();
});

it("opens a pending image and its completed result without restarting generation", async () => {
  saveGeneratorTemplateSettings({ defaultTemplateId: "test", templates: [{ id: "test", name: "Test", modelType: "minimax-h3", defaultSteps: 20, attention: "sage2", paths: { ...EMPTY_ENGINE_SETTINGS, transformer: "C:/h3.safetensors" } }] });
  const config = createProjectConfig({ name: "Pictures", generationType: "image", prompt: "A forest", aspectRatio: "1:1", resolution: "416p", targetDurationSeconds: 15 });
  config.imageScene = { ...createImageScene("A forest"), outputAssetId: "source" };
  config.assets = [{ id: "source", kind: "image", name: "Original", relativePath: "media/source.jpg", mimeType: "image/jpeg", createdAt: config.createdAt }];
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [{ folderPath: "C:/Pictures", config }], unreadable: [] });
  vi.mocked(invoke).mockImplementation(async (command) => command === "save_generated_image" ? { relativePath: "media/result.jpg", width: 416, height: 416 } : undefined);
  render(<App />);
  fireEvent.doubleClick(await screen.findByRole("option", { name: "Pictures" }));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await waitFor(() => expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1));
  const workId = vi.mocked(enqueueSlopfabGeneration).mock.calls[0][0].jobId;
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  const panel = screen.getByRole("dialog", { name: "Work queue" });
  for (const [step, percent] of [[2, 27], [8, 73]]) {
    act(() => handlers.get("slopfab-progress")?.({ payload: { jobId: workId, stage: "denoising", step, totalSteps: 10 } }));
    expect(within(panel).getByRole("progressbar", { name: "Image · Pictures progress" })).toHaveAttribute("aria-valuenow", String(percent));
    expect(screen.getByRole("button", { name: "Work queue" })).toHaveClass("icon-button--busy");
  }
  fireEvent.click(screen.getByRole("button", { name: "Open Image · Pictures in Pictures" }));
  expect(document.querySelector(`[data-image-asset="${workId}"]`)).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  await act(async () => { handlers.get("slopfab-job")?.({ payload: { jobId: workId, state: "framesReady", detail: "Ready" } }); });
  await waitFor(() => expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ assets: expect.arrayContaining([expect.objectContaining({ id: workId })]) }) })));
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Image · Pictures in Pictures" }));
  expect(document.querySelector(`[data-image-asset="${workId}"]`)).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByRole("button", { name: "Back to all images" }).length).toBeGreaterThan(0);
  expect(enqueueSlopfabGeneration).toHaveBeenCalledTimes(1);
});

it("opens the matching LoRA for a standalone download", async () => {
  saveLoras([{ id: "adapter", name: "My adapter", path: "", url: "https://example.com/adapter.safetensors" }]);
  vi.mocked(getWeightDownloadState).mockReturnValue({ templateId: "", loraId: "adapter", name: "My adapter", active: true, field: null, downloaded: 5, total: 10, files: 1, completed: 0, error: null });
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [], unreadable: [] });
  render(<App />);
  await screen.findByRole("heading", { name: "No projects yet" });
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: "Open My adapter download" }));
  expect(screen.getByRole("dialog", { name: "Edit LoRA" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "LoRA name" })).toHaveValue("My adapter");
});

it.each(["video", "image"] as const)("opens a running %s export's project and export tab from the library", async (kind) => {
  const config = createProjectConfig({ name: "Exported film", prompt: "A forest", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 15 });
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [{ folderPath: "C:/Exported film", config }], unreadable: [] });
  setExportJobForTests({ kind, folderPath: "C:/Exported film", projectName: config.name, progress: { phase: "rendering", framesDone: 1, frameCount: 10, detail: "Rendering" } });
  const openLabel = kind === "image" ? "Open Export image · Exported film" : "Open Export Exported film";
  render(<App />);
  await screen.findByRole("option", { name: "Exported film" });
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: openLabel }));
  expect(screen.getByRole("tab", { name: "Export" })).toHaveAttribute("aria-selected", "true");
  expect(document.querySelector(".project-title")?.textContent).toBe("Exported film");
  expect(getExportJob().progress).not.toBeNull();
  fireEvent.click(within(screen.getByRole("tablist", { name: "Export type" })).getByRole("tab", { name: kind === "image" ? "Video" : "Image" }));
  fireEvent.click(screen.getByRole("button", { name: "Work queue" }));
  fireEvent.click(screen.getByRole("button", { name: openLabel }));
  expect(screen.getByRole("tab", { name: "Export" })).toHaveAttribute("aria-selected", "true");
  expect(within(screen.getByRole("tablist", { name: "Export type" })).getByRole("tab", { name: kind === "image" ? "Image" : "Video" })).toHaveAttribute("aria-selected", "true");
});

it("opens an empty queue from the library and closes it with Escape", async () => {
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [], unreadable: [] });
  render(<App />);
  // An empty library shows its empty state without a "0 projects" heading over it.
  expect(await screen.findByRole("heading", { name: "No projects yet" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: /All projects/ })).toBeNull();
  expect(screen.getByRole("region", { name: "All projects" })).toBeInTheDocument();
  const trigger = screen.getByRole("button", { name: "Work queue" });
  trigger.focus(); fireEvent.click(trigger);
  const flyout = screen.getByRole("dialog", { name: "Work queue" });
  expect(flyout).toHaveTextContent("No work yet");
  // A light-dismiss flyout, not a modal: no scrim, nothing aria-modal.
  expect(flyout).not.toHaveAttribute("aria-modal");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Work queue" })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("guards the window for a running export and lists it in the queue with a Cancel action", async () => {
  vi.mocked(listRecentProjects).mockResolvedValue({ projects: [], unreadable: [] });
  render(<App />);
  expect(vi.mocked(reportGenerationJobs).mock.calls.every(([jobs]) => jobs.length === 0)).toBe(true);
  act(() => setExportJobForTests({
    folderPath: "C:/Film", projectName: "Film", destination: "C:/out/film.mp4",
    progress: { phase: "rendering", framesDone: 18, frameCount: 72, detail: "Rendering frame 18 of 72." },
  }));
  await waitFor(() => expect(reportGenerationJobs).toHaveBeenLastCalledWith([{ title: "Export Film", running: true }]));
  const trigger = screen.getByRole("button", { name: /^Work queue/ });
  fireEvent.click(trigger);
  const flyout = screen.getByRole("dialog", { name: "Work queue" });
  const region = within(flyout).getByRole("region", { name: "Export" });
  expect(region).toHaveTextContent("Export Film");
  expect(region).toHaveTextContent("25%");
  expect(within(region).getByRole("progressbar", { name: "Export Film progress" })).toBeInTheDocument();
  const cancel = within(region).getByRole("button", { name: "Cancel Export Film" });
  fireEvent.click(cancel);
  expect(getExportJob().cancelling).toBe(true);
  expect(cancel).toBeDisabled();
  act(() => setExportJobForTests({ progress: null, cancelling: false, outcome: { kind: "cancelled" } }));
  expect(within(flyout).getByRole("region", { name: "Export" })).toHaveTextContent("Cancelled");
  await waitFor(() => expect(reportGenerationJobs).toHaveBeenLastCalledWith([]));
});
