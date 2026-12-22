// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectWorkspace } from "./ProjectWorkspace";
import { createProjectConfig } from "../lib/project";
import { createEmptyImage } from "../lib/imageHistory";
import { newVideo } from "../lib/videoLibrary";
import { newSong } from "../lib/music";
import { installBrowserGuards } from "../lib/nativeShell";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
let uninstallGuards: () => void;
beforeEach(() => {
  localStorage.clear();
  uninstallGuards = installBrowserGuards();
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => { uninstallGuards(); cleanup(); vi.restoreAllMocks(); });
const project = () => createProjectConfig({ name: "Back navigation", prompt: "Walk", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 });

it("restores scenes on Back, steps out with Alt+Left and preserves the project exit guard", () => {
  const config = project(), onBack = vi.fn();
  config.videos = [{ ...newVideo(null), title: "Film", sceneIds: config.generationJobs.map((scene) => scene.id) }];
  const view = render(<ProjectWorkspace project={{ folderPath: "D:/Back", config }} initialView="generator" onBack={onBack} onSave={async () => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Video title" }), { target: { value: "Renamed film" } });
  fireEvent.doubleClick(screen.getByRole("button", { name: "Select Renamed film" }));
  expect(screen.getByRole("toolbar", { name: "Generator" })).not.toHaveTextContent("Renamed film");
  const heading = screen.getByRole("heading", { name: "Video > Renamed film" });
  expect(heading.closest(".music-library__heading")?.nextElementSibling).toHaveClass("scene-board");
  expect(within(view.container.querySelector(".video-scenes")!).queryByRole("button", { name: "Back to Video" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back to Video" }));
  expect(screen.getByRole("button", { name: "Select Renamed film" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument(); expect(onBack).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByRole("button", { name: "Select Renamed film" }));
  fireEvent.click(screen.getByRole("tab", { name: "References" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to Video" }));
  expect(view.container.querySelector(".video-scenes")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Back to Video" })).toBeInTheDocument();
  fireEvent.keyDown(document.body, { key: "ArrowLeft", code: "ArrowLeft", altKey: true });
  expect(screen.getByRole("button", { name: "Select Renamed film" })).toBeInTheDocument();
  fireEvent.doubleClick(screen.getByRole("button", { name: "Select Renamed film" }));
  fireEvent.mouseUp(document.body, { button: 3 });
  expect(screen.getByRole("button", { name: "Select Renamed film" })).toBeInTheDocument();
  fireEvent.mouseUp(document.body, { button: 3 });
  expect(screen.getByRole("dialog")).toBeInTheDocument(); expect(onBack).not.toHaveBeenCalled();
});

it("restores the selected reference when returning from another tab", () => {
  const config = project();
  config.references = ["First", "Second"].map(name => ({ id: name, name, description: "", kind: "text", intendedUse: ["character"], createdAt: config.createdAt }));
  render(<ProjectWorkspace project={{ folderPath: "D:/Refs", config }} initialView="references" onBack={vi.fn()} onSave={async () => {}} />);
  fireEvent.click(screen.getByText("Second"));
  expect(screen.getByLabelText("Reference name")).toHaveValue("Second");
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  fireEvent.mouseUp(document.body, { button: 3 });
  expect(screen.getByLabelText("Reference name")).toHaveValue("Second");
});

it("follows each tab visit once, including revisits and export types", () => {
  const onBack = vi.fn();
  render(<ProjectWorkspace project={{ folderPath: "D:/Back", config: project() }} onBack={onBack} onSave={async () => {}} />);
  const tabs = within(screen.getByRole("tablist", { name: "Project views" }));
  const visit = (name: string) => fireEvent.click(tabs.getByRole("tab", { name }));
  const mouseBack = () => {
    fireEvent.mouseDown(document.body, { button: 3 });
    fireEvent.mouseUp(document.body, { button: 3 });
  };
  visit("References"); visit("Audio"); visit("References"); visit("References"); visit("Export");
  const types = within(screen.getByRole("tablist", { name: "Export type" }));
  fireEvent.click(types.getByRole("tab", { name: "Video" }));
  mouseBack();
  expect(types.getByRole("tab", { name: "Audio" })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(document.body, { key: "BrowserBack" });
  expect(tabs.getByRole("tab", { name: "References" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("button", { name: "Back to Audio" }));
  mouseBack();
  expect(tabs.getByRole("tab", { name: "References" })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(tabs.getByRole("tab", { name: "References" }), { key: "ArrowLeft", altKey: true });
  expect(tabs.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true");
  expect(onBack).not.toHaveBeenCalled();
  mouseBack();
  expect(onBack).toHaveBeenCalledOnce();
});

it("steps out of a song and its folders and ignores the hidden Audio tab", () => {
  const config = project(), onBack = vi.fn();
  config.musicFolders = [{ id: "album", name: "Album" }, { id: "takes", name: "Takes", parentId: "album" }];
  config.musicSongs = [{ ...newSong(), title: "Rain", folderId: "takes" }];
  render(<ProjectWorkspace project={{ folderPath: "D:/Audio", config }} initialView="music" onBack={onBack} onSave={async () => {}} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Open Album"); click("Open Takes"); click("Select Rain");
  fireEvent.click(screen.getByRole("tab", { name: "References" }));
  fireEvent.mouseUp(document.body, { button: 3 });
  click("Back to Audio");
  expect(screen.getByRole("button", { name: "Select Rain" })).toBeVisible();
  click("Back to parent audio folder");
  expect(screen.getByRole("button", { name: "Open Takes" })).toBeVisible();
  fireEvent.mouseUp(document.body, { button: 3 });
  expect(screen.getByRole("button", { name: "Open Album" })).toBeVisible();
  expect(onBack).not.toHaveBeenCalled();
});

it("returns through Video folders while the Slopus icon goes directly to Projects", () => {
  const config = project(), onBack = vi.fn();
  config.videoFolders = [{ id: "folder", name: "Campaign" }];
  config.videos = [{ ...newVideo("folder"), title: "Trailer", sceneIds: config.generationJobs.map(job => job.id) }];
  render(<ProjectWorkspace project={{ folderPath: "D:/Video", config }} onBack={onBack} onSave={async () => {}} />);
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Campaign" }));
  fireEvent.doubleClick(screen.getByRole("button", { name: "Select Trailer" }));
  fireEvent.click(screen.getByRole("tab", { name: "References" }));
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to References" }));
  fireEvent.mouseUp(document.body, { button: 3 });
  fireEvent.mouseUp(document.body, { button: 3 });
  expect(screen.getByRole("button", { name: "Select Trailer" })).toBeVisible();
  fireEvent.mouseUp(document.body, { button: 3 });
  expect(screen.getByRole("button", { name: "Open Campaign" })).toBeVisible();
  expect(onBack).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Go to Projects" }));
  expect(onBack).toHaveBeenCalledOnce();
});

it.each(["local", "global", "mouse"])("uses %s Back to show parent images, then restores the project back action", (action) => {
  let config = createEmptyImage(project());
  const root = config.imageScene!.outputAssetId!;
  config = createEmptyImage(config, undefined, root);
  const child = config.imageScene!.outputAssetId!;
  const onBack = vi.fn();
  render(<ProjectWorkspace project={{ folderPath: "D:/Images", config }} initialView="editor" onBack={onBack} onSave={async () => {}} />);
  const bar = screen.getByLabelText("Generated images");
  expect(bar.querySelector(`[data-image-asset="${child}"]`)).toBeInTheDocument();
  const localBack = within(bar).getByRole("button", { name: "Back to all images" });
  const globalBack = screen.getAllByRole("button", { name: "Back to all images" }).find((button) => !bar.contains(button))!;
  expect(globalBack).toBeInTheDocument();
  if (action === "mouse") fireEvent.mouseUp(document.body, { button: 3 });
  else fireEvent.click(action === "local" ? localBack : globalBack);
  expect(bar.querySelector(`[data-image-asset="${child}"]`)).not.toBeInTheDocument();
  expect(bar.querySelector(`[data-image-asset="${root}"]`)).toHaveAttribute("aria-pressed", "true");
  expect(onBack).not.toHaveBeenCalled();
  // Opening the family again registers the keyboard action too.
  fireEvent.click(bar.querySelector(`[data-image-asset="${root}"]`)!);
  expect(screen.getAllByRole("button", { name: "Back to all images" })).toHaveLength(2);
  fireEvent.keyDown(document.body, { key: "ArrowLeft", code: "ArrowLeft", altKey: true });
  expect(bar.querySelector(`[data-image-asset="${child}"]`)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Back to project library" })).toBeInTheDocument();
});
