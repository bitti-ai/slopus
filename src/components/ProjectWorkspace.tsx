import { Agent16, Agent16Filled, Back16, ChevronDown12, Download16, Download16Filled, Film16, Film16Filled, Image16, Image16Filled, Redo16, References16, References16Filled, Save16, Sparkle16, Sparkle16Filled, Undo16 } from "./ui/icons";
import { MusicView } from "./workspace/MusicView";
import { Audio16, Speaker14 } from "./ui/icons";
import { notifyPreviewPlayback } from "../lib/mediaPlayback";
import { ImageEditor } from "./workspace/ImageEditor";
import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import type { GenerationJob, ProjectConfig, ProjectRecord } from "../lib/project";
import { CHECKING_PROVIDERS, executeAgentCommands, type RuntimeStatus, type SlopfabStatus } from "../lib/runtime";
import { purgeTimelineThumbnails } from "../lib/timelineThumbnails";
import { WorkQueue, projectQueueKey } from "../lib/workQueue";
import { useAgentPane } from "../lib/useAgentPane";
export { agentPaneMax } from "../lib/useAgentPane";
import { useShortcut } from "../lib/commands";
import { AgentDock } from "./workspace/AgentDock";
import { generateAgentMedia } from "../lib/agentGeneration";
import { ExportView } from "./workspace/ExportView";
import { ImageExportView } from "./workspace/ImageExportView";
import { MusicExportView } from "./workspace/MusicExportView";
import { videoLibrary } from "../lib/videoLibrary";
import { VideoLibraryView } from "./workspace/VideoLibraryView";
import type { BackNavigation } from "./workspace/useBackNavigation";
import { ReferencesView } from "./workspace/ReferencesView";
import { TimelineView, type ConfigUpdate } from "./workspace/TimelineView";
import { UnsavedProjectDialog } from "./UnsavedProjectDialog";
import { PromptComposer } from "./PromptComposer";
import { TitleBar } from "./TitleBar";
import { InfoBadge, InfoBar, SelectorBar, Splitter, StatusBar, tooltipProps } from "./ui";
import { ProjectStatusSlot } from "./workspace/ProjectStatus";
import { outputDimensions, videoDurationMs } from "../lib/export";

/** "agent" is not a view any more — the agent is a docked pane — but opening
 *  a project "on the agent" still means something: the pane opens with it. */
export type ProjectView = "music" | "timeline" | "generator" | "references" | "agent" | "export" | "editor";
type ShownView = Exclude<ProjectView, "agent">;
export interface WorkspaceNavigation { view: ShownView; sceneId?: string; imageId?: string; songId?: string; referenceId?: string; exportKind?: "video" | "image" | "music" }

/** The scene badge includes native generation and the final encoding step. */
export const isGenerationOngoing = (job: GenerationJob) =>
  job.status === "generating" || job.status === "queued" || job.status === "ready";

export function formatDurationTimecode(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours, minutes, remainder].map((value) => String(value).padStart(2, "0")).join(":");
}

/** A sequence's length as the status bar gives it: "32 s", "2.5 s", "1:05". */
export function formatSequenceLength(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${Number(seconds.toFixed(seconds < 10 ? 1 : 0))} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** "Saved 18:42" for today, "Saved 24 Sep" for an older save. */
export function formatSavedAt(savedAt: number | null, now = Date.now()): string {
  if (savedAt === null) return "Saved";
  const when = new Date(savedAt);
  const today = new Date(now).toDateString() === when.toDateString();
  return `Saved ${today
    ? when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : when.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

const AGENT_PANE_KEY = "slopus.workspace.agentPane";
const readAgentPane = (): boolean => {
  try { return localStorage.getItem(AGENT_PANE_KEY) !== "closed"; } catch { return true; }
};
const writeAgentPane = (open: boolean) => {
  try { localStorage.setItem(AGENT_PANE_KEY, open ? "open" : "closed"); } catch { /* storage unavailable */ }
};

const VIEW_LABELS: Record<ShownView, string> = {
  music: "Audio", timeline: "Timeline", generator: "Video", references: "References", export: "Export", editor: "Image",
};

/* The project window.

     [←] [icon] Project name   Timeline Video Image References Export   [↶][↷] [Save] [Agent][Queue][⚙] [– □ ×]
     ─────────────────────────────────────────────────────────────────────────────────────────────────────
     InfoBars (save failed, export failed)
     ┌ the view ─────────────────────────────────────────┐┃┌ Agent ──────────┐
     │                                                   │┃│                 │
     └───────────────────────────────────────────────────┘┃└─────────────────┘

   The title bar is the caption AND the app's header (i-frame-1): Back, the
   project name (click for project settings), Save, Undo/Redo, the view
   switcher as a SelectorBar (tabs, not links; Ctrl+1…5), and the pane and
   app buttons. The agent is a docked pane on the right with a Splitter;
   Ctrl+Shift+A or the title-bar button shows and hides it, and both its width
   and whether it is open are remembered.

   Undo/Redo (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z) is project-wide: every edit a view
   hands up through onChange, the agent's commands and the project settings go
   through session.edit() and are undo steps; background work (generation
   results, icons, measurements) is not (see projectSession.ts). Text fields
   keep their own native undo — the shortcuts do not fire in them. */
export function ProjectWorkspace({ project, initialView, runtime = null, onBack, projectsAction, onSave, workQueue, onGeneratorRuntimeChange, titleBarActions, active = true, navigation, onNavigated }: {
  project: ProjectRecord;
  initialView?: ProjectView;
  navigation?: WorkspaceNavigation;
  onNavigated?: () => void;
  /** What is installed on this computer, probed once at startup by App. Null
   *  while that probe is still in flight — not "nothing is installed". */
  runtime?: RuntimeStatus | null;
  onBack: () => void;
  projectsAction?: Ref<() => void>;
  onSave: (project: ProjectRecord) => Promise<void>;
  workQueue?: WorkQueue;
  /** Keeps the app-wide probe result aligned when the active generator is
   *  changed directly from the Generator screen. */
  onGeneratorRuntimeChange?: (runtime: SlopfabStatus) => void;
  /** App-wide title-bar buttons (work queue, settings), after the project's own. */
  titleBarActions?: ReactNode;
  /** False while the workspace is hidden behind another page (Settings): its
   *  keyboard shortcuts stand down. */
  active?: boolean;
}) {
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const [localQueue] = useState(() => new WorkQueue((record) => saveRef.current(record)));
  const queue = workQueue ?? localQueue;
  const session = useMemo(() => queue.project(project), [queue, project.folderPath, project.config.id]);
  const { config, saving, dirty, saveError, canUndo, canRedo, savedAt } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const items = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  // Legacy project types choose only the initial view; every project has both editors.
  const openingView = initialView === "agent" ? "timeline" : initialView ?? (config.generationType === "image" ? "editor" : "timeline");
  const [view, setShownView] = useState<ShownView>(openingView);
  const [musicVisited, setMusicVisited] = useState(openingView === "music");
  const [musicPlaying, setMusicPlaying] = useState(false);
  const [mediaMode, setMediaMode] = useState<"video" | "image" | "music">(() => openingView === "music" ? "music" : openingView === "editor" || ((openingView === "references" || openingView === "export") && config.generationType === "image") ? "image" : "video");
  const [exportMode, setExportMode] = useState<typeof mediaMode | undefined>(openingView === "export" ? mediaMode : undefined);
  const [selectedGenerationJobId, setSelectedGenerationJobId] = useState<string | undefined>(project.config.generationJobs[0]?.id);
  const [videoNavigation, setVideoNavigation] = useState<{ id: string }>();
  const [openVideoId, setOpenVideoId] = useState<string>();
  const [backNavigation, setBackNavigation] = useState<BackNavigation | null>(null);
  const [imageNavigation, setImageNavigation] = useState<{ id: string }>();
  const [musicNavigation, setMusicNavigation] = useState<{ id: string }>();
  const [referenceNavigation, setReferenceNavigation] = useState<{ id: string }>();
  const [selectedReferenceId, setSelectedReferenceId] = useState<string>();
  const [videoFolderId, setVideoFolderId] = useState<string | null>(null);
  const [entryLocation, setEntryLocation] = useState<string>();
  // Remember where each tab was entered so returning to an already open song
  // or video goes back to the previous tab before unwinding the older visit.
  const [history, setHistory] = useState<{
    view: ShownView; mediaMode: typeof mediaMode; sceneId?: string; videoId?: string; videoFolderId: string | null;
    location?: string; entryLocation?: string; referenceId?: string;
  }[]>([]);
  const remember = () => {
    const visit = { view, mediaMode, sceneId: selectedGenerationJobId, videoId: openVideoId, videoFolderId,
      location: backNavigation?.location, entryLocation, referenceId: selectedReferenceId };
    setHistory(items => [visit, ...items]);
  };
  const chooseExportMode = (mode: typeof mediaMode) => {
    setExportMode(mode);
    setMediaMode(mode);
  };
  const setView = (next: ShownView, sceneId?: string) => {
    if (next === view) return;
    remember();
    const lastVisit = history.find(item => item.view === next);
    const targetVideo = next === "generator" && sceneId ? videoLibrary(config).find(video => video.sceneIds.includes(sceneId)) : undefined;
    setEntryLocation(targetVideo?.id ?? lastVisit?.location);
    if (next === "music") setMusicVisited(true);
    if (next === "editor") setMediaMode("image");
    else if (next === "music") setMediaMode("music");
    else if (next === "generator" || next === "timeline") setMediaMode("video");
    else if (next === "export") chooseExportMode(exportMode ?? mediaMode);
    setShownView(next);
  };
  const openGenerator = (jobId?: string) => {
    setSelectedGenerationJobId(jobId);
    setVideoNavigation(jobId ? { id: jobId } : undefined);
    setView("generator", jobId);
  };
  const [agentOpen, setAgentOpenState] = useState(() => initialView === "agent" || readAgentPane());
  const [agentBusy, setAgentBusy] = useState(false);
  const setAgentOpen = (open: boolean) => { setAgentOpenState(open); writeAgentPane(open); };
  /* 360px is a comfortable conversation column, but at the 900px window
     minimum it would take 40% of the width from the editor. The pane gives
     way instead: never more than about a third of the window (and never
     under 280px). A wider size the user dragged to comes back as the window
     grows. */
  const agentPane = useAgentPane("workspace.agent");
  const agentPaneRef = useRef<HTMLElement>(null);
  const agentToggle = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [savingToLeave, setSavingToLeave] = useState(false);
  const [editingProject, setEditingProject] = useState(false);
  const [savingProjectSettings, setSavingProjectSettings] = useState(false);
  useEffect(() => {
    if (!navigation) return;
    setView(navigation.view, navigation.sceneId);
    if (navigation.view === "export" && navigation.exportKind) chooseExportMode(navigation.exportKind);
    if (navigation.sceneId) { setSelectedGenerationJobId(navigation.sceneId); if (navigation.view === "generator") setVideoNavigation({ id: navigation.sceneId }); }
    if (navigation.imageId) setImageNavigation({ id: navigation.imageId });
    if (navigation.songId) setMusicNavigation({ id: navigation.songId });
    if (navigation.referenceId) setReferenceNavigation({ id: navigation.referenceId });
    onNavigated?.();
  }, [navigation]);
  const knownSceneIds = useRef(new Set(project.config.generationJobs.map((job) => job.id)));
  const projectItems = items.filter((item) => item.projectKey === projectQueueKey(project));
  const generationCompletionTimes = Object.fromEntries(projectItems.filter((item) => item.completionAt !== null).map((item) => [item.sceneId, item.completionAt as number]));
  const cancellingJobIds = new Set(projectItems.filter((item) => item.cancelling).map((item) => item.sceneId));
  const panelId = useId();
  /* The status bar's leading side is filled by the view through a portal. */
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  useEffect(() => workQueue ? undefined : queue.start(), [queue, workQueue]);
  /* Every edit a view reports is an undo step. A view may pass a key to
     coalesce a run of edits (a drag, typing) into one; the default key already
     merges edits that arrive within half a second of each other. */
  const changeConfig = (next: ConfigUpdate, key?: string) => session.edit(next, key);
  const recordMeasurement = (update: (current: ProjectConfig) => ProjectConfig) => session.update(update, false);
  const save = () => session.save().catch(() => undefined);
  const leave = async (keepChanges: boolean) => {
    setSavingToLeave(true);
    try {
      if (keepChanges) await session.save();
      else await session.discard();
      onBack();
    } catch { /* The session supplies the save error and keeps the dialog open. */ }
    finally { setSavingToLeave(false); }
  };
  const goToProjects = () => { if (dirty) setLeaving(true); else onBack(); };
  useImperativeHandle(projectsAction, () => goToProjects);
  const previous = history[0];
  const localBack = backNavigation?.location === entryLocation ? null : backNavigation;
  const backLabel = localBack?.label ?? (previous ? "Back to " + VIEW_LABELS[previous.view] : "Back to project library");
  const goBack = () => {
    if (localBack) return localBack.run();
    if (!previous) return goToProjects();
    setHistory(items => items.slice(1));
    setEntryLocation(previous.entryLocation);
    setShownView(previous.view);
    setMediaMode(previous.mediaMode);
    if (previous.view === "export") setExportMode(previous.mediaMode);
    if (previous.view === "references" && previous.referenceId) setReferenceNavigation({ id: previous.referenceId });
    if (previous.view === "generator") {
      setVideoFolderId(previous.videoFolderId);
      setOpenVideoId(previous.videoId);
      setSelectedGenerationJobId(previous.sceneId);
    }
  };

  /* Scene removal can come from the Generator or from Slop replacing the
     project document. Keep derived disk caches honest at this shared boundary
     so neither path can leave orphaned thumbnails behind. */
  useEffect(() => {
    const current = new Set(config.generationJobs.map((job) => job.id));
    for (const jobId of knownSceneIds.current) {
      if (!current.has(jobId)) void purgeTimelineThumbnails(project.folderPath, jobId).catch(() => undefined);
    }
    knownSceneIds.current = current;
  }, [config.generationJobs, project.folderPath]);

  const { width: frameWidth, height: frameHeight } = outputDimensions(config.settings.resolution, config.settings.aspectRatio);
  const lengthMs = useMemo(() => videoDurationMs(config), [config]);
  const sequenceFormat = `${frameWidth}×${frameHeight} · ${config.settings.frameRate} fps · ${formatSequenceLength(lengthMs)}`;

  const views: ShownView[] = ["timeline", "generator", "editor", "music", "references", "export"];
  const running = config.generationJobs.filter(isGenerationOngoing).length;
  const toggleAgent = () => {
    const open = !agentOpen;
    setAgentOpen(open);
    if (open) requestAnimationFrame(() => agentPaneRef.current?.querySelector<HTMLElement>("textarea:not(:disabled), button:not(:disabled)")?.focus());
    else if (agentPaneRef.current?.contains(document.activeElement)) agentToggle.current?.focus();
  };

  /* ── Accelerators (i-frame-4) ─────────────────────────────────────────── */
  const idle = active && !editingProject && !leaving;
  useShortcut("Ctrl+S", () => { if (dirty && !saving) void save(); }, { enabled: idle, allowInInput: true });
  useShortcut("Ctrl+Z", () => { session.undo(); }, { enabled: idle });
  useShortcut(["Ctrl+Y", "Ctrl+Shift+Z"], () => { session.redo(); }, { enabled: idle });
  useShortcut(["Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4", "Ctrl+5", "Ctrl+6"], (event) => {
    const next = views[Number(event.code?.replace("Digit", "") || event.key) - 1];
    if (!next) return false;
    setView(next);
  }, { enabled: idle, allowInInput: true });
  useShortcut("Ctrl+E", () => { setView("export"); }, { enabled: idle, allowInInput: true });
  useShortcut("Ctrl+Shift+A", toggleAgent, { enabled: idle, allowInInput: true });
  useShortcut("Alt+ArrowLeft", goBack, { enabled: idle, allowInInput: true });

  const viewIcon = (id: ShownView, selected: boolean) => id === "music" ? <Audio16 /> : id === "timeline" ? (selected ? <Film16Filled /> : <Film16 />)
    : id === "generator" ? (selected ? <Sparkle16Filled /> : <Sparkle16 />)
      : id === "references" ? (selected ? <References16Filled /> : <References16 />)
        : id === "export" ? (selected ? <Download16Filled /> : <Download16 />)
          : selected ? <Image16Filled /> : <Image16 />;
  const shortcutOf = (index: number) => `Ctrl+${index + 1}`;

  return <div className="project-shell">
    {editingProject && <PromptComposer project={config} busy={savingProjectSettings} error={saveError} onClose={() => setEditingProject(false)} onCreate={async (input) => {
      setSavingProjectSettings(true);
      try {
        session.edit((current) => ({
          ...current, name: input.name,
          brief: { ...current.brief, aspectRatio: input.aspectRatio, resolution: input.resolution },
          settings: { ...current.settings, aspectRatio: input.aspectRatio, resolution: input.resolution, defaultLook: input.defaultLook },
        }), "project-settings");
        await session.save();
        setEditingProject(false);
      } catch { /* Keep the dialog open; the session supplies the save error. */ }
      finally { setSavingProjectSettings(false); }
    }} />}
    {leaving && <UnsavedProjectDialog name={config.name} busy={savingToLeave} error={saveError} onSave={() => void leave(true)} onDiscard={() => void leave(false)} onBack={() => setLeaving(false)} />}

    <TitleBar
      className="project-titlebar"
      onProjects={goToProjects}
      leading={<button type="button" className="icon-button" data-app-back onClick={goBack} aria-label={backLabel} data-tooltip={backLabel} data-tooltip-shortcut="Alt+Left" aria-keyshortcuts="Alt+ArrowLeft"><Back16 /></button>}
      title={<button type="button" className="project-title" aria-label={`Edit project settings for ${config.name}`} aria-haspopup="dialog" aria-expanded={editingProject} data-tooltip="Project settings" onClick={() => { session.dismissError(); setEditingProject(true); }}><span className="project-title__name">{config.name}</span><ChevronDown12 aria-hidden="true" /></button>}
      /* Save, then Undo and Redo, right after the project's name: the commands
         about the document sit with the document's title. */
      afterTitle={<>
        <div className="project-commands">
          {/* The standing "All changes saved" pill is gone; the button itself is
              the save state. Off means the file on disk already matches what is
              on screen. */}
          <button type="button" className="primary-button" onClick={() => void save()} disabled={saving || !dirty} data-tooltip={saving ? "Saving…" : dirty ? "Save" : "Everything is saved"} data-tooltip-shortcut="Ctrl+S" aria-keyshortcuts="Control+S">
            <Save16 aria-hidden="true" /> Save
          </button>
        </div>
        <button type="button" className="icon-button" disabled={!canUndo} onClick={() => session.undo()} aria-label="Undo" data-tooltip="Undo" data-tooltip-shortcut="Ctrl+Z" aria-keyshortcuts="Control+Z"><Undo16 /></button>
        <button type="button" className="icon-button" disabled={!canRedo} onClick={() => session.redo()} aria-label="Redo" data-tooltip="Redo" data-tooltip-shortcut="Ctrl+Y" aria-keyshortcuts="Control+Y Control+Shift+Z"><Redo16 /></button>
      </>}
      actions={<>
        <button ref={agentToggle} type="button" className={`icon-button${agentOpen ? " icon-button--checked" : ""}${agentBusy ? " icon-button--busy" : ""}`} aria-label="Agent" aria-pressed={agentOpen} aria-busy={agentBusy} aria-controls={`${panelId}-agent`} data-tooltip={`${agentOpen ? "Hide agent" : "Show agent"}${agentBusy ? " · working" : ""}`} data-tooltip-shortcut="Ctrl+Shift+A" aria-keyshortcuts="Control+Shift+A" onClick={toggleAgent}>{agentOpen ? <Agent16Filled /> : <Agent16 />}</button>
        {titleBarActions}
      </>}
    >
      <SelectorBar<ShownView>
        className="project-views"
        aria-label="Project views"
        value={view}
        onChange={setView}
        items={views.map((id) => ({
          value: id,
          controls: `${panelId}-view`,
          label: id === "generator" && running > 0
            ? <span className="project-views__label" data-tooltip={`${running} generation${running === 1 ? "" : "s"} running or queued`} data-tooltip-shortcut={shortcutOf(views.indexOf(id))}><span className="project-views__name" data-label={VIEW_LABELS[id]}>{VIEW_LABELS[id]}</span><InfoBadge value={running} severity="informational" /></span>
            : <span className="project-views__label" data-tooltip={id === "music" && musicPlaying ? "Audio playing" : VIEW_LABELS[id]} data-tooltip-shortcut={shortcutOf(views.indexOf(id))}><span className="project-views__name" data-label={VIEW_LABELS[id]}>{VIEW_LABELS[id]}</span>{id === "music" && musicPlaying && <Speaker14 role="img" aria-label="Playing" className="project-views__playing" />}</span>,
          icon: viewIcon(id, id === view),
        }))}
      />
    </TitleBar>

    {saveError && <div className="project-infobars">
      {!editingProject && !leaving && <InfoBar severity="error" title="Couldn’t save project" message={saveError} onClose={session.dismissError} />}
    </div>}

    <ProjectStatusSlot.Provider value={statusSlot}>
    <div className={`project-body${agentOpen ? " project-body--agent" : ""}`} style={agentPane.style}>
      <div id={`${panelId}-view`} role="tabpanel" aria-label={VIEW_LABELS[view]} className={`project-content project-content--${view}`} onPlayCapture={(event) => {
        if (["timeline", "generator", "export"].includes(view) && event.target instanceof Element && !event.target.closest(".music-view")) notifyPreviewPlayback();
      }}>
        {musicVisited && <div hidden={view !== "music"} style={{ height: "100%", display: view === "music" ? "block" : "none" }}>
          <MusicView onBackNavigationChange={setBackNavigation} active={view === "music"} onPlayingChange={setMusicPlaying} openSong={musicNavigation} onSongOpened={() => setMusicNavigation(undefined)} config={config} folderPath={project.folderPath} onChange={changeConfig} onGenerate={(id, template, count, at) => queue.enqueueMusic(session, id, template, count, undefined, at)} onGenerateSpeech={(id, template) => queue.enqueueSpeech(session, id, template)} onImportSong={(song, file) => queue.enqueueSongImport(session, song, file)} onGenerateAbc={(id, template) => queue.enqueueMusicAbc(session, id, template)} onGenerateCover={(id) => queue.enqueueAlbumCover(session, id)} onCancel={(id) => void queue.cancel(id)} workItems={projectItems.filter((item) => item.kind === "music" || item.kind === "speech" || item.kind === "album-cover")} />
        </div>}
        {view === "editor" && <ImageEditor onBackNavigationChange={setBackNavigation} openImage={imageNavigation} onImageOpened={() => setImageNavigation(undefined)} config={config} folderPath={project.folderPath} onChange={changeConfig} onGenerate={(template, count) => queue.enqueueImage(session, template, count)} onGenerateCharacterSheet={(template, sourceId, options, draftId) => draftId ? queue.enqueueCharacterSheet(session, template, sourceId, options, draftId) : queue.enqueueCharacterSheet(session, template, sourceId, options)} onGenerateExtend={(template, sourceId, options, draftId) => draftId ? queue.enqueueExtendImage(session, template, sourceId, options, draftId) : queue.enqueueExtendImage(session, template, sourceId, options)} onCancel={(id) => queue.cancel(id)} workItems={projectItems.filter((item) => item.kind === "image")} onOpenGenerator={openGenerator} onOpenReferences={() => setView("references")} />}
        {view === "timeline" && <TimelineView config={config} openSceneId={selectedGenerationJobId} folderPath={project.folderPath} generationCompletionTimes={generationCompletionTimes} onChange={changeConfig} onMeasured={recordMeasurement} onOpenGenerator={openGenerator} />}
        {view === "generator" && <VideoLibraryView onBackNavigationChange={setBackNavigation} initialOpenVideoId={openVideoId} initialFolderId={videoFolderId} onFolderChange={setVideoFolderId} onOpenVideoChange={setOpenVideoId} openScene={videoNavigation} onSceneOpened={() => setVideoNavigation(undefined)} onGenerate={(submissions) => queue.enqueue(session, submissions)} onCancelGeneration={(ids) => queue.cancelScenes(session, ids)} cancellingJobIds={cancellingJobIds} config={config} folderPath={project.folderPath} generationPreviews={Object.fromEntries(projectItems.filter((item) => item.preview).map((item) => [item.sceneId, item.preview!]))} generationCompletionTimes={generationCompletionTimes} runtime={runtime?.slopfab ?? null} onRuntimeChange={onGeneratorRuntimeChange} onChange={changeConfig} selectedJobId={selectedGenerationJobId} onSelectedJobChange={setSelectedGenerationJobId} onOpenTimeline={() => setView("timeline")} />}
        {view === "references" && <ReferencesView
          onSelectedReferenceChange={setSelectedReferenceId}
          onGenerateLipsync={(id) => queue.enqueueLipsync(session, id)} onCancel={(id) => void queue.cancel(id)}
          workItems={projectItems.filter((item) => item.kind === "lipsync")} openReference={referenceNavigation} onReferenceOpened={() => setReferenceNavigation(undefined)} config={config} folderPath={project.folderPath} onChange={changeConfig} onRegenerateIcon={(id) => queue.regenerateReferenceIcon(session, id)} onExportRefmod={(id, outputPath) => queue.exportReferenceRefmod(session, id, outputPath)} onGenerateBuiltinIcons={() => queue.generateBuiltinReferenceIcons(session)} onRegenerateBuiltinIcon={(id) => queue.regenerateBuiltinReferenceIcon(session, id)} pendingBuiltinIconIds={queue.pendingBuiltinIconIds()} pendingIconIds={new Set(config.references.filter((reference) => queue.isReferenceIconPending(session, reference.id)).map((reference) => reference.id))} onOpenGenerator={openGenerator} />}
        {view === "export" && <div className="project-export">
          <SelectorBar aria-label="Export type" className="project-export__types" value={mediaMode} onChange={mode => { if (mode !== mediaMode) { remember(); chooseExportMode(mode); } }} items={[{ value: "video", label: "Video" }, { value: "image", label: "Image" }, { value: "music", label: "Audio" }]} />
          {mediaMode === "music" ? <MusicExportView config={config} folderPath={project.folderPath} /> : mediaMode === "image"
            ? <ImageExportView config={config} folderPath={project.folderPath} />
            : <ExportView config={config} folderPath={project.folderPath} onClose={() => setView("timeline")} />}
        </div>}
      </div>
      {agentOpen && <Splitter {...agentPane.splitterProps} reverse aria-label="Resize agent pane" aria-controls={`${panelId}-agent`} />}
      {/* Kept mounted while hidden, so a running turn and the conversation
          survive the pane being closed. */}
      <aside ref={agentPaneRef} id={`${panelId}-agent`} className="project-agent-pane" aria-label="Agent" hidden={!agentOpen}>
        <AgentDock
          mode={mediaMode === "image" ? "image" : "video"}
          context={view === "music" ? "the music library" : view === "editor" ? "this image composition" : view === "timeline" ? "the edit" : view === "generator" ? "this generation queue" : view === "references" ? "project references" : "this export"}
          record={{ ...project, config }}
          providers={runtime?.providers ?? CHECKING_PROVIDERS}
          onClose={() => { setAgentOpen(false); agentToggle.current?.focus(); }}
          onPromptStart={() => { if (!agentOpen) setAgentOpen(true); }}
          onBusyChange={setAgentBusy}
          generation={{
            getRecord: () => ({ ...project, config: session.getSnapshot().config }),
            generate: (command, signal, onProgress) => generateAgentMedia(queue, session, command, signal, onProgress),
            prepare: async (commands) => {
              const next = await executeAgentCommands(session.getSnapshot().config, commands);
              session.edit(next, "agent");
              session.sealHistory();
              await save();
            },
          }}
          /* The provider only proposes typed commands. Apply them to the session's
             latest state—edits can continue while it thinks—as one undo step, then
             route the result through the same ordered save queue as the Save button. */
          onCommands={async (commands) => {
            const current = session.getSnapshot().config;
            const next = await executeAgentCommands(current, commands);
            if (next === current) return;
            session.edit(next, "agent");
            session.sealHistory();
            await save();
          }}
        />
      </aside>
    </div>
    </ProjectStatusSlot.Provider>

    {/* One strip along the window's foot on every view: the view's own facts
        on the leading side, the sequence and whether it is on disk trailing. */}
    <StatusBar
      aria-label={`${VIEW_LABELS[view]} status`}
      className="project-status"
      end={<>
        {mediaMode === "video" && <span className="project-status__format" {...tooltipProps("Sequence format: frame size, frame rate and length")}>{sequenceFormat}</span>}
        <span
          className={`project-status__save project-status__save--${saving ? "saving" : dirty ? "unsaved" : "saved"}`}
          {...tooltipProps(!saving && !dirty && savedAt !== null ? `Saved ${new Date(savedAt).toLocaleString()}` : undefined)}
        >{saving ? "Saving…" : dirty ? "Unsaved changes" : formatSavedAt(savedAt)}</span>
      </>}
    >
      <span ref={setStatusSlot} className="project-status__view" />
    </StatusBar>
  </div>;
}
