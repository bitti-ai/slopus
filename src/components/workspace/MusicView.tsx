import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loadActiveGeneratorId, saveActiveGeneratorId, selectedGeneratorTemplate, subscribeActiveGenerators } from "../../lib/settings";
import type { ProjectAsset, ProjectConfig } from "../../lib/project";
import { isTauri, readMediaFileUrl } from "../../lib/persistence";
import { SONG_FILE_TYPES } from "../../lib/songImport";
import { sheetSagePaths } from "../../lib/upscalers";
import { SpeechInspector } from "./SpeechInspector";
import { AudioDebugPrompt } from "./AudioDebugPrompt";
import { speechGenerators, speechTemplateReady } from "../../lib/speech";
import { speechPreview } from "../../lib/dialogue";
import { DRAMA3_MODEL_TYPE, loadGeneratorTemplateSettings, subscribeGeneratorTemplates, templateSupportsMusic, templateUsable, generatorPathFields, type GeneratorTemplate } from "../../lib/settings";
import { ACE_MUSIC_MODEL_TYPE, YUE2_DEFAULT_STEPS, canRenderMusic, duplicateSong, musicSettingsForModel, moveSong, newMusicFolder, newSpeech, newSong, newSongVariation, removeMusicFolder, songReference, songSettings, updateSong, type MusicSettings, type MusicSong } from "../../lib/music";
import { isWorkActive, MAX_MUSIC_BATCH_COUNT, type WorkItem } from "../../lib/workQueue";
import { ComboBox, CommandBarButton, Flyout, InfoBar, ProgressBar, ProgressRing, PropRow, PropSection, Splitter, useContextMenu, usePaneSize, type MenuEntry } from "../ui";
import { Add16, Audio16, ChevronDown14, Copy16, Delete16, Edit16, FolderAdd16, FolderOpen16, GridView16, Import16, ListView16, Mic16, Pause16, Play16, References16, Sparkle16, Stop14 } from "../ui/icons";
import { MusicPlaybackControls } from "./MusicPlaybackControls";
import { useAudioPosition, type MusicAudio } from "./musicPlayback";
import { useBackNavigation, type BackNavigationChange } from "./useBackNavigation";
import { MusicScorePreview } from "./MusicScorePreview";
import { UsedGenerator, UsedSeed } from "./UsedGeneration";
import { generatorOptions } from "../generatorOptions";
import { SliderNumberInput, GENERATION_STEPS_RANGE } from "./SliderNumberInput";
import type { ConfigUpdate } from "./TimelineView";
import { GeneratorSelector } from "./GeneratorSelector";
import { ProjectStatus } from "./ProjectStatus";
import { PREVIEW_PLAYBACK_STARTED } from "../../lib/mediaPlayback";
import { ReferenceImage } from "./ReferenceImage";

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
function audioCount(items: MusicSong[]) {
  const speech = items.filter(item => item.speech).length;
  const songs = items.length - speech;
  return [songs || !speech ? `${songs} song${songs === 1 ? "" : "s"}` : "", speech ? `${speech} speech clip${speech === 1 ? "" : "s"}` : ""].filter(Boolean).join(" \u00b7 ");
}

const SONG_DRAG_TYPE = "application/x-slopus-music-song";

function LivePlaybackControls({ audio, ...controls }: Omit<React.ComponentProps<typeof MusicPlaybackControls>, "position"> & { audio: MusicAudio }) {
  const position = useAudioPosition(audio);
  return <MusicPlaybackControls {...controls} position={position} />;
}

export function MusicView({ config, folderPath, onChange, onGenerate, onGenerateSpeech, onGenerateAbc, onGenerateCover, onImportSong, onCancel, workItems, openSong, onSongOpened, active = true, onPlayingChange, onBackNavigationChange }: {
  onBackNavigationChange?: BackNavigationChange;
  active?: boolean; onPlayingChange?: (playing: boolean) => void;
  openSong?: { id: string }; onSongOpened?: () => void;
  config: ProjectConfig; folderPath: string; onChange: (update: ConfigUpdate, key?: string) => void;
  onGenerate: (songId: string, template: GeneratorTemplate, count: number, at?: number) => string | void; onCancel: (id: string) => void;
  onGenerateSpeech?: (id: string, template: GeneratorTemplate) => string;
  onGenerateAbc?: (songId: string, template: GeneratorTemplate) => string;
  onGenerateCover?: (songId: string) => void;
  onImportSong?: (song: MusicSong, file: File) => void;
  workItems: readonly WorkItem[];
}) {
  const [catalog, setCatalog] = useState(() => loadGeneratorTemplateSettings().templates);
  useEffect(() => subscribeGeneratorTemplates(() => setCatalog(loadGeneratorTemplateSettings().templates)), []);
  const templates = catalog.filter(templateSupportsMusic);
  const speechTemplates = speechGenerators(catalog);
  const folders = config.musicFolders ?? [];
  const [folderId, setFolderId] = useState<string | null>(null);
  const currentFolder = folders.find((folder) => folder.id === folderId);
  const currentFolderId = currentFolder?.id ?? null;
  const visibleFolders = folders.filter((folder) => (folder.parentId ?? null) === currentFolderId);
  const breadcrumbs: { id: string | null; name: string }[] = [];
  const visited = new Set<string>();
  let ancestor = currentFolder;
  while (ancestor && !visited.has(ancestor.id)) {
    visited.add(ancestor.id); breadcrumbs.unshift({ id: ancestor.id, name: ancestor.name });
    const parentId = ancestor.parentId;
    ancestor = folders.find((folder) => folder.id === parentId);
  }
  breadcrumbs.unshift({ id: null, name: "Audio" });
  const visibleSongs = (config.musicSongs ?? []).filter((song) => (song.folderId ?? null) === currentFolderId);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [dropFolder, setDropFolder] = useState<string>();
  // null explicitly clears selection; undefined keeps the initial first-item fallback.
  const [selectedId, setSelectedId] = useState<string | null | undefined>(config.musicSongs?.[0]?.id);
  // Keep the editor mounted when the first edit forks a rendered song into a draft.
  const [previewSession, setPreviewSession] = useState<{ id: string; key: string; cut?: { assetId: string; at: number } }>();
  const setPreviewId = (id?: string) => setPreviewSession(id ? { id, key: id } : undefined);
  const closePreview = () => setPreviewId(undefined);
  useEffect(() => { if (openSong) { closePreview(); setFolderId(config.musicSongs?.find((song) => song.id === openSong.id)?.folderId ?? null); setSelectedId(openSong.id); onSongOpened?.(); } }, [openSong]);
  const selected = selectedId === null ? undefined : visibleSongs.find((song) => song.id === selectedId) ?? visibleSongs[0];
  const preview = previewSession && previewSession.id === selected?.id ? selected : undefined;
  const [playerId, setPlayerId] = useState<string | null>(null);
  const playerAsset = config.assets.find((asset) => asset.id === playerId);
  const previewAsset = preview?.assetId === playerAsset?.id ? playerAsset : undefined;
  const original = preview?.generation;
  const extendTemplate = previewAsset?.id.startsWith("music-") && original && !original.rendererId
    ? templates.find(item => item.id === original.generatorId && [ACE_MUSIC_MODEL_TYPE, "yue2"].includes(item.modelType)) : undefined;
  const extendAt = extendTemplate && previewSession?.cut?.assetId === previewAsset?.id ? previewSession?.cut?.at : undefined;
  const activeGeneratorId = useSyncExternalStore(subscribeActiveGenerators, () => loadActiveGeneratorId("music"));
  const chosenTemplate = selectedGeneratorTemplate("music", loadGeneratorTemplateSettings(), activeGeneratorId);
  // Keep a saved composer/renderer pair together when the active generator changes.
  const composerId = extendAt !== undefined && extendTemplate ? extendTemplate.id : selected?.rendererId ? selected.generatorId : chosenTemplate.id;
  const template = templates.find((item) => item.id === composerId) ?? templates.find(item => item.id === chosenTemplate.id) ?? templates[0];
  const isAce = template?.modelType === ACE_MUSIC_MODEL_TYPE;
  const supportsScore = isAce || template?.modelType === "yue2";
  const [view, setView] = useState<"grid" | "list">(() => localStorage.getItem("slopus.music.view") === "list" ? "list" : "grid");
  const inspector = usePaneSize("music.inspector", 340, { min: 280, max: 560 });
  const menu = useContextMenu();
  useEffect(() => { if (!active) menu.close(); }, [active, menu.close]);
  const [error, setError] = useState<string | null>(null);
  const [generationCount, setGenerationCount] = useState("1");
  const [generationOptionsOpen, setGenerationOptionsOpen] = useState(false);
  const [generationOptionsWidth, setGenerationOptionsWidth] = useState<number>();
  const generationControls = useRef<HTMLDivElement>(null);
  const generationOptionsButton = useRef<HTMLButtonElement>(null);
  const generationCountInput = useRef<HTMLInputElement>(null);
  const count = Number(generationCount);
  const validCount = Number.isInteger(count) && count >= 1 && count <= MAX_MUSIC_BATCH_COUNT;
  const activeWork = selected && workItems.find((item) => item.sceneId === selected.id && isWorkActive(item));
  const busy = Boolean(activeWork);
  useEffect(() => { setGenerationOptionsOpen(false); }, [active, selected?.id, busy]);
  const templateReady = (candidate: GeneratorTemplate) => templateUsable(candidate) && generatorPathFields(candidate).every((field) => !field.required || candidate.paths[field.id].trim() || candidate.sources?.[field.id]?.length);
  const composerReady = template && templateReady(template);
  const renderers = composerReady ? templates.filter(item => canRenderMusic(template.modelType, item.modelType) && templateReady(item)) : [];
  const renderer = selected?.rendererId ? renderers.find(item => item.id === selected.rendererId && template.id === composerId) : template;
  const missingRenderer = Boolean(selected?.rendererId && !renderer);
  const generatedSong = selected && (selected.assetId || selected.generation || selected.status === "completed") ? selected : undefined;
  const recorded = generatedSong?.generation;
  const used = recorded ?? (generatedSong?.assetId?.startsWith("import-song-") ? undefined : generatedSong);
  const usedComposer = templates.find(item => item.id === used?.generatorId);
  const usedRendererId = used?.rendererId ?? used?.generatorId;
  const usedRenderer = templates.find(item => item.id === usedRendererId);
  const composerName = recorded?.composerName ?? usedComposer?.name ?? used?.generatorId;
  const rendererName = recorded?.rendererName ?? (used?.rendererId ? usedRenderer?.name ?? usedRendererId : composerName);
  const canUseRenderer = !busy && usedRenderer && composerReady && (usedRenderer.id === template.id || renderers.includes(usedRenderer));
  const ready = composerReady && !missingRenderer;
  const canGenerateAbc = Boolean(supportsScore && onGenerateAbc && composerReady && isTauri() && selected?.style.trim());
  const generateDisabled = !ready || !isTauri() || !selected?.style.trim();
  const generatorStatus = !isTauri()
    ? { state: "demo", label: "Music generator unavailable", detail: "Generate music in the desktop app." }
    : missingRenderer ? { state: "modelsMissing", label: "Renderer unavailable", detail: "Choose an available renderer or use the selected composer." }
    : !ready ? { state: "modelsMissing", label: "Model weights missing", detail: "Download or select music model weights in Settings → Generators." }
      : { state: "ready", label: "Music generator ready", detail: template.name };
  const edit = (patch: Partial<MusicSong>) => {
    if (!selected || busy || Object.entries(patch).every(([key, value]) => JSON.stringify(value) === JSON.stringify(key === "settings" ? songSettings(selected) : selected[key as keyof MusicSong]))) return;
    if (generatedSong) {
      const draft = { ...newSongVariation(selected, config.musicSongs ?? []), ...patch };
      onChange((current) => ({ ...current, musicSongs: current.musicSongs?.flatMap((song) => song.id === selected.id ? [song, draft] : [song]) }), `music:${draft.id}`);
      setSelectedId(draft.id);
      setPreviewSession(current => current && { ...current, id: draft.id });
    } else {
      onChange((current) => updateSong(current, selected.id, patch), `music:${selected.id}`);
    }
  };
  const setting = (patch: Partial<MusicSettings>) => { if (selected) edit({ settings: { ...songSettings(selected), ...patch } }); };
  const createSong = (folder: string | null) => {
    const song = newSong(template?.id, Math.min(100, template?.defaultSteps ?? YUE2_DEFAULT_STEPS), folder);
    if (template) song.settings = musicSettingsForModel(song.settings, template.modelType);
    return song;
  };
  const add = () => {
    const song = createSong(currentFolderId);
    onChange((current) => ({ ...current, musicSongs: [...(current.musicSongs ?? []), song] }));
    setSelectedId(song.id); setError(null);
    if (supportsScore) setPreviewId(song.id);
  };
  const addSpeech = (folder: string | null) => {
    const generator = speechTemplates.find(speechTemplateReady) ?? speechTemplates[0];
    const draft = newSpeech(generator?.id ?? DRAMA3_MODEL_TYPE, folder);
    onChange(current => ({ ...current, musicSongs: [...(current.musicSongs ?? []), draft] }));
    closePreview();
    setFolderId(folder); setSelectedId(draft.id); setError(null); setCreatingFolder(false);
  };
  const songPicker = useRef<HTMLInputElement>(null);
  const importFolder = useRef<string | null>(null);
  const canImport = isTauri() && Boolean(onImportSong);
  const chooseSong = (folder: string | null) => {
    try {
      sheetSagePaths();
      setError(null);
      importFolder.current = folder;
      songPicker.current?.click();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const importSelected = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file || !onImportSong) return;
    try {
      const song = createSong(importFolder.current);
      song.title = file.name.replace(/\.[^.]+$/, "").trim().slice(0, 200) || "Imported song";
      onImportSong(song, file);
      closePreview();
      setFolderId(importFolder.current);
      setSelectedId(song.id);
      setCreatingFolder(false);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const beginFolder = () => { closePreview(); setCreatingFolder(true); setFolderName(""); };
  const newItems = (folder = currentFolderId): MenuEntry[] => [
    { label: "New song", icon: <Add16 />, onSelect: add },
    { label: "New speech", icon: <Add16 />, onSelect: () => addSpeech(folder) },
    { label: "Import song", icon: <Import16 />, disabled: !canImport, onSelect: () => chooseSong(folder) },
    { label: "New folder", icon: <FolderAdd16 />, onSelect: beginFolder },
  ];
  const folderContext = (event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, id: string | null) => {
    const folder = folders.find((item) => item.id === id);
    menu.open(event, [...newItems(id), ...(folder ? [{ separator: true } as const,
      { label: "Remove folder", icon: <Delete16 />, danger: true, onSelect: () => {
        onChange((current) => removeMusicFolder(current, folder.id));
        if (currentFolderId === folder.id) setFolderId(folder.parentId ?? null);
      } }] : [])], { "aria-label": folder ? `${folder.name} actions` : "Audio actions" });
  };
  const createFolder = (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const folder = newMusicFolder(folderName, currentFolderId);
      onChange((current) => ({ ...current, musicFolders: [...(current.musicFolders ?? []), folder] }));
      setFolderName(""); setCreatingFolder(false); setFolderId(folder.id); setError(null);
    } catch { setError("Enter a folder name of 1 to 200 characters."); }
  };
  const dropSong = (event: React.DragEvent, destination: string | null) => {
    event.preventDefault(); setDropFolder(undefined);
    try {
      const data = JSON.parse(event.dataTransfer.getData(SONG_DRAG_TYPE));
      if (data.projectId !== config.id || !config.musicSongs?.some((song) => song.id === data.songId)) return;
      onChange((current) => moveSong(current, data.songId, destination));
    } catch { /* Ignore unrelated or malformed drag data. */ }
  };
  const browseFolder = (id: string | null) => {
    setFolderId(id); setSelectedId(undefined); setCreatingFolder(false); setFolderName("");
  };
  useBackNavigation(active ? onBackNavigationChange : undefined, preview ? "Back to Audio" : currentFolder ? "Back to parent audio folder" : null,
    () => preview ? closePreview() : browseFolder(currentFolder?.parentId ?? null), preview?.id ?? currentFolderId);
  const folderDropProps = (id: string | null) => ({
    "data-drop-target": dropFolder === (id ?? "") ? "true" : undefined,
    onDragOver: (event: React.DragEvent<HTMLElement>) => {
      if (event.dataTransfer.types.includes(SONG_DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropFolder(id ?? ""); }
    },
    onDragLeave: () => setDropFolder(undefined),
    onDrop: (event: React.DragEvent<HTMLElement>) => dropSong(event, id),
  });
  const chooseGenerator = (id: string) => {
    const next = templates.find((item) => item.id === id);
    saveActiveGeneratorId("music", id);
    if (next && selected) edit({ generatorId: id, rendererId: undefined, steps: Math.min(100, next.defaultSteps),
      settings: musicSettingsForModel(renderer?.modelType === next.modelType ? songSettings(selected) : { ...songSettings(selected), flow_sampler: "default" }, next.modelType) });
  };
  const chooseRenderer = (id: string) => {
    const next = id === template.id ? template : renderers.find(item => item.id === id);
    if (!selected || !next || renderer?.id === id) return;
    edit({ generatorId: template.id, rendererId: id === template.id ? undefined : id,
      steps: Math.min(100, next.defaultSteps),
      settings: musicSettingsForModel({ ...songSettings(selected), flow_sampler: "default" }, template.modelType, next.modelType) });
  };
  const generate = (abcOnly = false) => {
    if (!selected || !template || (abcOnly ? !canGenerateAbc : !validCount)) return;
    setError(null);
    try {
      const id = abcOnly ? onGenerateAbc?.(selected.id, template)
        : extendAt !== undefined ? onGenerate(selected.id, template, count, extendAt) : onGenerate(selected.id, template, count);
      setGenerationCount("1"); setGenerationOptionsOpen(false);
      if (id) {
        setSelectedId(id);
        if (abcOnly || previewSession) setPreviewId(id);
      }
    } catch (reason) { setError(String(reason)); }
  };

  const audio = useRef<HTMLAudioElement>(null);
  const [playlist, setPlaylist] = useState<string[]>([]);
  const playerSong = playerAsset && config.musicSongs?.find((song) => song.assetId === playerAsset.id);
  const noAudio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (!preview) { closePreview(); return; }
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target as HTMLElement)?.closest?.("input:not([type=range]), textarea, [role=dialog]")) closePreview();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, preview?.id]);
  const [url, setUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [length, setLength] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const playWhenReady = useRef(false);
  const interrupted = useRef(false);
  useEffect(() => { onPlayingChange?.(playing); }, [playing, onPlayingChange]);
  useEffect(() => {
    const media = audio.current;
    const pause = () => {
      interrupted.current = true;
      playWhenReady.current = false;
      media?.pause();
      setPlaying(false);
    };
    window.addEventListener(PREVIEW_PLAYBACK_STARTED, pause);
    return () => {
      window.removeEventListener(PREVIEW_PLAYBACK_STARTED, pause);
      interrupted.current = true;
      playWhenReady.current = false;
      media?.pause();
    };
  }, []);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const visiblePlayable = visibleSongs.flatMap((song) => {
    const asset = config.assets.find((item) => item.id === song.assetId && item.kind === "audio" && item.relativePath);
    return asset ? [{ song, asset }] : [];
  });
  const resultId = selected?.status === "completed" ? visiblePlayable.find(item => item.song.id === selected.id)?.asset.id : undefined;
  const previousSelection = useRef({ songId: selected?.id, resultId });
  useEffect(() => {
    // Consume the transition even when busy or hidden. Pausing later must not switch tracks.
    const previous = previousSelection.current;
    previousSelection.current = { songId: selected?.id, resultId };
    if (!resultId || previous.songId !== selected?.id || previous.resultId === resultId) return;
    if (!active || playing || playWhenReady.current || audio.current?.paused === false) return;
    setPlaylist(visiblePlayable.map(item => item.asset.id));
    setPlayerId(resultId);
  }, [selected?.id, resultId, active, playing, visiblePlayable]);
  // Capture the folder's order when playback starts. Browsing other folders
  // does not change what plays next; drafts and unavailable assets are skipped.
  const playable = playlist.length ? playlist.flatMap((id) => {
    const song = config.musicSongs?.find((song) => song.assetId === id);
    if (!song) return [];
    const asset = config.assets.find((item) => item.id === id && item.kind === "audio" && item.relativePath);
    return asset ? [{ song, asset }] : [];
  }) : visiblePlayable;
  useEffect(() => {
    let disposed = false, owned: string | null = null;
    audio.current?.pause(); setPlaying(false); setLength(0); setUrl(null); setPlaybackError(null);
    if (playerAsset) void readMediaFileUrl(folderPath, playerAsset, "audio/wav").then((value) => {
      if (disposed) { if (value) URL.revokeObjectURL(value); return; }
      owned = value; setUrl(value);
      if (!value) { playWhenReady.current = false; setPlaybackError("This song's audio file is unavailable."); }
    }).catch((reason) => { if (!disposed) { playWhenReady.current = false; setPlaybackError(String(reason)); } });
    return () => { disposed = true; if (owned) URL.revokeObjectURL(owned); };
  }, [folderPath, playerAsset?.id, playerAsset?.relativePath]);
  useEffect(() => { if (audio.current) audio.current.volume = volume; }, [volume, url]);
  const play = async () => {
    try { await audio.current?.play(); } catch (reason) { if (!interrupted.current) { setPlaybackError(`Could not play song: ${String(reason)}`); setPlaying(false); } }
  };
  const playAsset = (asset: ProjectAsset) => {
    if (preview?.assetId) {
      const next = visibleSongs.find(song => song.assetId === asset.id);
      setPreviewId(next?.id);
      if (next) setSelectedId(next.id);
    }
    interrupted.current = false;
    setPlaybackError(null);
    if (asset.id === playerId && url) void play();
    else { playWhenReady.current = true; setPlayerId(asset.id); }
  };
  const startSong = (asset: ProjectAsset) => {
    setPlaylist(visiblePlayable.map((item) => item.asset.id));
    playAsset(asset);
  };
  const openPreview = (song: MusicSong, asset?: ProjectAsset) => {
    setSelectedId(song.id);
    setPreviewId(song.speech ? undefined : song.id);
    setCreatingFolder(false);
    if (!asset) return;
    setPlaylist(visiblePlayable.map(item => item.asset.id));
    if (asset.id === playerId) return;
    if (playing) playAsset(asset);
    else { playWhenReady.current = false; setPlayerId(asset.id); }
  };
  const seek = useCallback((value: number) => {
    if (audio.current) audio.current.currentTime = value;
  }, []);
  const seekTimeline = (seconds: number) => {
    seek(seconds);
    if (!extendTemplate || !previewAsset || !original || !length) return;
    const end = Math.min(length, original.settings.duration);
    const at = Math.max(0, Math.min(seconds, end - 0.01));
    setPreviewSession(current => current && { ...current, cut: { assetId: previewAsset.id, at } });
  };
  const move = (direction: number) => {
    if (!playable.length) return;
    if (!playlist.length) setPlaylist(visiblePlayable.map((item) => item.asset.id));
    const index = playable.findIndex(({ asset }) => asset.id === playerId);
    playAsset(playable[(Math.max(0, index) + direction + playable.length) % playable.length].asset);
  };
  const onEnded = () => {
    setPlaying(false);
    if (interrupted.current || !playerSong || playerSong.speech) return;
    const index = playable.findIndex(({ asset }) => asset.id === playerId);
    if (index < 0) return;
    const next = playable.find(({ song }, i) => i > index && !song.speech);
    if (next) playAsset(next.asset);
  };
  const toggle = () => {
    if (playing) { audio.current?.pause(); return; }
    const asset = playerAsset ?? visiblePlayable.find(({ song }) => song.id === selected?.id)?.asset ?? visiblePlayable[0]?.asset;
    if (asset) { if (playerAsset) playAsset(asset); else startSong(asset); }
  };
  const context = (event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, song: MusicSong) => {
    const asset = config.assets.find((item) => item.id === song.assetId);
    menu.open(event, [...newItems(), { separator: true },
      { label: "Duplicate", icon: <Copy16 />, onSelect: () => {
        const draft = duplicateSong(song);
        onChange((current) => ({ ...current, musicSongs: current.musicSongs?.flatMap((item) => item.id === song.id ? [item, draft] : [item]) }));
        if (templates.some((item) => item.id === draft.generatorId)) saveActiveGeneratorId("music", draft.generatorId);
        setSelectedId(draft.id); setError(null);
      } },
      ...(!song.speech ? [{ label: song.coverRelativePath ? "Regenerate album cover" : "Generate album cover", icon: <Sparkle16 />,
        disabled: !isTauri() || !onGenerateCover || workItems.some((item) => item.sceneId === song.id && isWorkActive(item)),
        onSelect: () => { setError(null); try { onGenerateCover?.(song.id); } catch (reason) { setError(String(reason)); } } }] : []),
      { label: "Create Reference", icon: <References16 />, disabled: !asset?.relativePath || (asset.durationMs ?? 0) < 2000,
      onSelect: () => {
        try {
          const reference = songReference(song, asset!);
          onChange((current) => ({ ...current, references: [...current.references, reference] }));
        } catch (reason) { setError(String(reason)); }
      } }, { separator: true }, { label: song.speech ? "Remove speech" : "Remove song", icon: <Delete16 />, danger: true,
        disabled: workItems.some((item) => item.sceneId === song.id && isWorkActive(item)),
        onSelect: () => {
          onChange((current) => ({ ...current, musicSongs: current.musicSongs?.filter((item) => item.id !== song.id) }));
          if (selectedId === song.id) setSelectedId(undefined);
          if (song.assetId && playerId === song.assetId) { playWhenReady.current = false; audio.current?.pause(); setPlayerId(null); }
          setPlaylist((current) => current.filter((id) => id !== song.assetId));
        } }], { "aria-label": `${song.title} actions` });
  };

  const musicPath = <nav aria-label="Audio path"><h2 className="music-path">
    {breadcrumbs.map((folder, index) => <span key={folder.id ?? "root"}>
      {index > 0 && <span className="music-path__separator">&gt;</span>}
      <button type="button" aria-current={!preview && currentFolderId === folder.id ? "page" : undefined}
        onClick={() => {
          closePreview();
          if (!preview || folder.id !== currentFolderId) browseFolder(folder.id);
        }} {...folderDropProps(folder.id)}
        onContextMenu={(event) => folderContext(event, folder.id)}
        onKeyDown={(event) => { if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") folderContext(event, folder.id); }}>{folder.name}</button>
    </span>)}
    {preview && <span>
      <span className="music-path__separator">&gt;</span>
      <span className="music-path__song" aria-current="page" title={preview.title}>{preview.title}</span>
    </span>}
  </h2></nav>;

  return <div className="music-view" style={inspector.style}>
    <div className="music-toolbar" role="toolbar" aria-label="Audio tools" hidden={Boolean(preview)}>
      <CommandBarButton icon={<Add16 />} label="New song" showLabel onClick={add} />
      <CommandBarButton icon={<Add16 />} label="New speech" showLabel onClick={() => addSpeech(currentFolderId)} />
      <CommandBarButton icon={<Import16 />} label="Import song" showLabel disabled={!canImport} onClick={() => chooseSong(currentFolderId)} />
      <input hidden ref={songPicker} type="file" accept={SONG_FILE_TYPES} aria-label="Choose song file" onChange={event => importSelected(event.currentTarget)} />
      <CommandBarButton icon={<FolderAdd16 />} label="New folder" showLabel onClick={beginFolder} />
      <div className="music-toolbar__views" role="group" aria-label="Audio view">
        {(["grid", "list"] as const).map((mode) => <button type="button" className="icon-button" key={mode} aria-label={`${mode === "grid" ? "Grid" : "List"} view`} aria-pressed={view === mode}
          onClick={() => { closePreview(); setView(mode); localStorage.setItem("slopus.music.view", mode); }}>{mode === "grid" ? <GridView16 /> : <ListView16 />}</button>)}
      </div>
    </div>
    <div className="music-body">
      {preview && <MusicScorePreview key={previewSession?.key} song={preview} folderPath={folderPath} asset={previewAsset}
        audio={previewAsset ? audio : noAudio} playing={Boolean(previewAsset && playing && active)} duration={previewAsset ? length : 0}
        onSeek={seekTimeline} extendAt={extendAt} breadcrumb={musicPath} busy={busy} onEditAbc={supportsScore ? abc => setting({ abc,
          planning: preview.settings.planning === "off" ? "full" : preview.settings.planning }) : undefined} />}
      <div className="music-library" hidden={Boolean(preview)} tabIndex={0} aria-label="Audio library"
        onClick={(event) => { if (!(event.target as Element).closest(".music-song, button, form")) setSelectedId(null); }}
        onContextMenu={(event) => { if (!(event.target as HTMLElement).closest("input, textarea")) folderContext(event, currentFolderId); }}
        onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "ContextMenu" || event.shiftKey && event.key === "F10")) folderContext(event, currentFolderId); }}>
        <div className="music-library__heading">
          {!preview && musicPath}
          <span>{visibleFolders.length > 0 && `${visibleFolders.length} folders · `}{audioCount(visibleSongs)}</span>
        </div>
        {creatingFolder && <form className="music-new-folder" onSubmit={createFolder}>
          <input className="text-field" aria-label="Folder name" placeholder="Folder name" autoFocus maxLength={200} value={folderName} onChange={(event) => setFolderName(event.target.value)} />
          <button type="submit" className="primary-button" disabled={!folderName.trim()}>Create folder</button>
          <button type="button" className="secondary-button" onClick={() => setCreatingFolder(false)}>Cancel</button>
        </form>}
        {!visibleSongs.length && !visibleFolders.length ? <div className="music-empty">
          <Audio16 /><h3>{currentFolder ? "This folder is empty" : "Start a song or speech clip"}</h3>
          <p>Create music or speech, or import a recording to transcribe its melody and chords with SheetSage2.</p>
          <div className="music-empty__actions">
            <button type="button" className="primary-button" onClick={add}><Add16 />New song</button>
            <button type="button" className="secondary-button" onClick={() => addSpeech(currentFolderId)}><Add16 />New speech</button>
            <button type="button" className="secondary-button" disabled={!canImport} onClick={() => chooseSong(currentFolderId)}><Import16 />Import song</button>
          </div>
        </div> :
          <div className={`music-songs music-songs--${view}`} role="list" aria-label="Audio contents">
            {visibleFolders.map((folder) => <div className="music-song music-folder" role="listitem" key={`folder:${folder.id}`}
              {...folderDropProps(folder.id)} onContextMenu={(event) => folderContext(event, folder.id)}>
              <button type="button" className="music-song__select" aria-label={`Open ${folder.name}`} onClick={() => browseFolder(folder.id)}
                onKeyDown={(event) => { if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") folderContext(event, folder.id); }}>
                <span className="music-song__art" aria-hidden="true"><FolderOpen16 /></span>
                <span className="music-song__info"><strong>{folder.name}</strong></span>
              </button>
            </div>)}
            {visibleSongs.map((song, index) => {
              const asset = config.assets.find((item) => item.id === song.assetId && item.kind === "audio" && item.relativePath);
              const isPlaying = playing && playerSong?.id === song.id;
              const work = workItems.find((item) => item.sceneId === song.id && isWorkActive(item));
              const generated = Boolean(song.assetId || song.generation || song.status === "completed");
              const state = asset ? "playable" : generated ? "unavailable" : "draft";
              return <div className={`music-song music-song--${state}${selected?.id === song.id ? " music-song--selected" : ""}`} role="listitem" key={`song:${song.id}`}
                draggable onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(SONG_DRAG_TYPE, JSON.stringify({ projectId: config.id, songId: song.id })); }} onDragEnd={() => setDropFolder(undefined)}
                onContextMenu={(event) => context(event, song)}>
                <button type="button" className="music-song__select" aria-label={`Select ${song.title}`} aria-pressed={selected?.id === song.id} aria-describedby={`music-status-${song.id}`}
                  onClick={() => { if (song.speech || generated || supportsScore) openPreview(song, asset); else setSelectedId(song.id); }}
                  onKeyDown={(event) => { if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") context(event, song); }}>
                  <span className="music-song__art" aria-hidden="true">{song.coverRelativePath
                    ? <ReferenceImage folderPath={folderPath} relativePath={song.coverRelativePath} alt="" />
                    : <>{song.speech ? <Mic16 /> : generated ? <Audio16 /> : <Edit16 />}<span>{String(index + 1).padStart(2, "0")}</span></>}</span>
                  <span className="music-song__info"><strong>{song.title}</strong><span>{song.speech ? speechPreview(song.speech) || "Add a script to get started" : song.style || "Add a style to get started"}</span></span>
                  <span className="music-song__status" id={`music-status-${song.id}`}>{work ? `${work.detail} · ${Math.round(work.progress * 100)}%` : asset ? `Ready · ${time((asset.durationMs ?? 0) / 1000)}` : generated ? "Audio unavailable" : song.status === "draft" ? "Draft · Not generated" : song.status}</span>
                </button>
                {work ? <span className="music-song__play music-song__progress"><ProgressRing size={20} value={work.status !== "queued" && work.progress > 0 ? work.progress * 100 : undefined} aria-label={`${song.title} generation progress`} /></span>
                  : asset && <button type="button" className="icon-button music-song__play"
                    aria-label={`${isPlaying ? "Pause" : "Play"} ${song.title}`} onClick={isPlaying ? toggle : () => startSong(asset)}>
                    {isPlaying ? <Pause16 /> : <Play16 />}
                  </button>}
              </div>;
            })}
          </div>}
      </div>
      <Splitter {...inspector.splitterProps} reverse aria-label="Resize audio inspector" aria-controls="music-inspector" />
      <aside id="music-inspector" className="music-inspector" aria-label={selected?.speech ? "Speech settings" : "Song settings"}>
        {selected?.speech ? <SpeechInspector song={selected} templates={speechTemplates} references={config.references} folderPath={folderPath}
          work={activeWork} edit={edit} onCancel={onCancel} onError={setError}
          generate={item => {
            setError(null);
            try {
              if (!onGenerateSpeech) throw new Error("Speech generation is unavailable.");
              setSelectedId(onGenerateSpeech(selected.id, item));
            } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
          }} /> : selected ? <>
          <div className="music-inspector__fields">
            <PropSection title="Song">
              <PropRow label="Title"><input className="text-field" aria-label="Song title" value={selected.title} maxLength={200} disabled={busy} onChange={(event) => edit({ title: event.target.value || "New song" })} /></PropRow>
              <label className="music-prompt">Style<textarea className="text-field" aria-label="Music style" value={selected.style} maxLength={10000} rows={3} disabled={busy} placeholder="Genre, mood, instruments and vocals…" onChange={(event) => edit({ style: event.target.value })} /></label>
              <label className="music-prompt">Lyrics<textarea className="text-field music-lyrics" aria-label="Music lyrics" value={selected.settings.lyrics} maxLength={30000} rows={15} disabled={busy} placeholder="[Verse]… Leave empty for an instrumental." onChange={(event) => setting({ lyrics: event.target.value })} /></label>
            </PropSection>
            <PropSection title="Generation" persistKey="music.generation">
              <PropRow label="Composer">
                <GeneratorSelector showLabel={false} aria-label="Composer" data-tooltip={template?.name ?? "Composer"} status={generatorStatus}
                  value={template?.id ?? ""} placeholder="No music composers" disabled={busy || !templates.length}
                  options={generatorOptions(templates, (item) => ({ disabled: !templateReady(item), description: !templateReady(item) ? "Download in Settings" : undefined }))}
                  onChange={chooseGenerator} />
              </PropRow>
              {template && (renderers.length > 0 || missingRenderer) && <PropRow label="Renderer" tooltip="The renderer turns the composition into audio. ACE Music Flash and YuE2 support CUDA and Vulkan.">
                <ComboBox aria-label="Music renderer" value={renderer?.id ?? ""} disabled={busy}
                  placeholder="Renderer unavailable" onChange={chooseRenderer}
                  options={[{ value: template.id, label: "Same as composer", description: template.name },
                    ...renderers.map(item => ({ value: item.id, label: item.name, description: "CUDA or Vulkan" }))]} />
              </PropRow>}
              <PropRow label="Duration"><SliderNumberInput aria-label="Song duration" minimum={2} maximum={300} step={1} suffix="s" value={selected.settings.duration} disabled={busy} onCommit={(duration) => setting({ duration })} /></PropRow>
              <PropRow label="Steps"><SliderNumberInput aria-label="Music steps" {...GENERATION_STEPS_RANGE} value={selected.steps} disabled={busy} onCommit={(steps) => edit({ steps })} /></PropRow>
              <PropRow label="Seed" tooltip="Use -1 for a random seed."><input className="text-field" aria-label="Music seed" type="number" min={-1} max={Number.MAX_SAFE_INTEGER} step={1} value={selected.seed} disabled={busy} onChange={(event) => { const seed = event.target.valueAsNumber; if (Number.isSafeInteger(seed) && seed >= -1) edit({ seed }); }} /></PropRow>
              {used && <>
                <UsedSeed id="music-used-seed" seed={used.seed >= 0 ? used.seed : undefined} onError={setError} />
                <UsedGenerator id="music-used-composer" kind="composer" name={composerName}
                  onUse={!busy && usedComposer && templateReady(usedComposer) ? () => saveActiveGeneratorId("music", usedComposer.id) : undefined} />
                <UsedGenerator id="music-used-renderer" kind="renderer" name={rendererName}
                  onUse={canUseRenderer ? () => chooseRenderer(usedRenderer.id) : undefined} />
              </>}
            </PropSection>
            <PropSection title="Advanced" persistKey="music.advanced" defaultOpen={false}>
              {renderer?.modelType === "yue2" && <PropRow label="Flow sampler"><ComboBox aria-label="Music flow sampler" value={musicSettingsForModel(selected.settings, "yue2").flow_sampler} disabled={busy}
                options={[{ value: "dpmpp_2m", label: "DPM++ 2M" }, { value: "midpoint", label: "Midpoint" }]}
                onChange={(flow_sampler) => setting({ flow_sampler: flow_sampler as MusicSettings["flow_sampler"] })} /></PropRow>}
              {supportsScore && <PropRow label="Planning"><ComboBox aria-label="Music planning" value={musicSettingsForModel(selected.settings, template.modelType).planning} disabled={busy}
                options={[{ value: "full", label: isAce ? "Full (ABC score)" : "Full (melody and chords)" },
                  ...(!isAce ? [{ value: "melody", label: "Melody" }] : []), { value: "off", label: "Off" }]} onChange={(planning) => setting({ planning: planning as MusicSettings["planning"], ...(planning === "off" ? { abc: "" } : {}) })} /></PropRow>}
              {([
                ["top_k", "Top K", 0, 1024, 1], ...(!isAce ? [["semantic_guidance", "Guidance", 0, 5, 1]] : []),
                ...(supportsScore ? [["temperature", "Temperature", 0, 2, 0.05], ["top_p", "Top P", 0.05, 1, 0.05], ["repetition_penalty", "Repetition penalty", 1, 2, 0.05]] : [["flow_guidance", "Flow guidance", 0, 5, 0.1]]),
              ] as [keyof MusicSettings, string, number, number, number][]).map(([key, label, minimum, maximum, step]) => <PropRow key={key} label={label} tooltip={key === "top_k" || key.includes("guidance") ? "Zero uses the model default." : undefined}>
                <SliderNumberInput aria-label={label} minimum={minimum} maximum={maximum} step={step} integer={key === "top_k"} value={Number(selected.settings[key])} disabled={busy} onCommit={(value) => setting({ [key]: key === "semantic_guidance" && value > 0 && value < 1 ? 1 : value })} /></PropRow>)}
              {supportsScore && selected.settings.planning !== "off" && <PropRow label="Planning tokens"><SliderNumberInput aria-label="Planning tokens" minimum={32} maximum={4096} step={32} integer value={selected.settings.abc_max_tokens} disabled={busy} onCommit={(abc_max_tokens) => setting({ abc_max_tokens })} /></PropRow>}
            </PropSection>
          </div>
          {extendAt !== undefined && <div className="music-extension">
            <span>Extend from <strong>{time(extendAt)}.{String(Math.floor(extendAt * 100 + 1e-8) % 100).padStart(2, "0")}</strong></span>
            <button type="button" className="secondary-button" aria-label="Clear extension point"
              onClick={() => setPreviewSession(current => current && { ...current, cut: undefined })}>Clear</button>
          </div>}
          <div className="inspector-actions">
            <AudioDebugPrompt song={selected} template={template} renderer={renderer?.modelType} supportsScore={supportsScore} />
            {activeWork ? <button type="button" className="primary-button" disabled={activeWork.cancelling || activeWork.status === "encoding"} onClick={() => onCancel(activeWork.id)}><Stop14 aria-hidden="true" />{activeWork.cancelling ? "Cancelling…" : "Cancel"}</button> :
              <div ref={generationControls} className="image-generation-controls image-generation-controls--split">
                <button type="button" className="primary-button image-generate-button" data-tooltip={generatorStatus.state !== "ready" ? generatorStatus.detail : undefined}
                  disabled={generateDisabled || !validCount} onClick={() => generate()}><Sparkle16 aria-hidden="true" />{extendAt !== undefined ? "Extend" : "Generate"}{count > 1 && validCount && " (" + count + ")"}</button>
                <button ref={generationOptionsButton} type="button" className="primary-button image-generation-options" aria-label="Generation options"
                  aria-haspopup="dialog" aria-expanded={generationOptionsOpen} data-tooltip="Generation options" disabled={generateDisabled && !canGenerateAbc}
                  onClick={() => {
                    setGenerationOptionsWidth(generationControls.current?.getBoundingClientRect().width);
                    setGenerationOptionsOpen(!generationOptionsOpen);
                  }}><ChevronDown14 aria-hidden="true" style={{ transform: "rotate(180deg)" }} /></button>
                <Flyout open={generationOptionsOpen && active} anchor={generationOptionsButton} initialFocus={generationCountInput} onClose={() => setGenerationOptionsOpen(false)}
                  placement="top-end" width={generationOptionsWidth} aria-label="Generation options" className="image-generation-options-panel">
                  {supportsScore && <button type="button" className="secondary-button music-generate-abc" disabled={!canGenerateAbc}
                    onClick={() => generate(true)}><Sparkle16 aria-hidden="true" />Generate ABC</button>}
                  <PropRow label="Count" tooltip="Different seeds for each song. Resets after generating." htmlFor="music-generation-count">
                    <input ref={generationCountInput} id="music-generation-count" className="text-field" type="number" min={1} max={MAX_MUSIC_BATCH_COUNT} step={1}
                      value={generationCount} aria-invalid={!validCount} aria-describedby={!validCount ? "music-generation-count-help" : undefined} onChange={(event) => setGenerationCount(event.target.value)} />
                  </PropRow>
                  <p hidden={validCount} id="music-generation-count-help">{`Enter a whole number from 1 to ${MAX_MUSIC_BATCH_COUNT}.`}</p>
                </Flyout>
              </div>}
          </div>
        </> : <p className="music-inspector__empty">{visibleSongs.length ? "Select a song or speech clip to edit its settings." : "Create a song or speech clip to get started."}</p>}
      </aside>
      {error && <InfoBar className="music-error" severity="error" title="Couldn’t update audio" message={error} onClose={() => setError(null)} />}
      {(activeWork || selected?.error) && <div className="music-generation-status" role={selected?.error ? "alert" : "status"}>
        {activeWork && <><ProgressBar value={activeWork.progress * 100} aria-label="Audio generation progress" /><span>{activeWork.detail}</span></>}
        {selected?.error && <span>{selected.error}</span>}
      </div>}
      <div className="music-player" aria-label="Audio player">
        <LivePlaybackControls audio={audio} title={playerAsset?.name} folderPath={folderPath} coverRelativePath={playerSong?.coverRelativePath} playing={playing} duration={length} volume={volume}
          canPlay={Boolean(playable.length || playerAsset)} canNavigate={Boolean(playable.length)} canSeek={Boolean(url && length)}
          onToggle={toggle} onPrevious={() => move(-1)} onNext={() => move(1)} onVolume={setVolume}
          onSeek={seek} />
        {playbackError && <p className="music-player__error" role="alert">{playbackError}</p>}
        <audio ref={audio} src={url ?? undefined} preload="metadata" onPlay={() => { if (interrupted.current) audio.current?.pause(); else setPlaying(true); }} onPause={() => setPlaying(false)}
          onLoadedMetadata={(event) => { const duration = event.currentTarget.duration; setLength(Number.isFinite(duration) ? duration : 0); }}
          onCanPlay={() => { if (playWhenReady.current) { playWhenReady.current = false; void play(); } }}
          onEnded={onEnded}
          onError={() => { if (url) { playWhenReady.current = false; setPlaying(false); setPlaybackError("This audio could not be played."); } }} />
      </div>
    </div>
    {active && <ProjectStatus label="Audio status">
      <span>{audioCount(config.musicSongs ?? [])}</span>
      {!selected?.speech && generatorStatus.state !== "ready" && <span className="generator-status__runtime">{generatorStatus.detail}</span>}
    </ProjectStatus>}
    {active && menu.element}
  </div>;
}
