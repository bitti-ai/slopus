import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { ProjectConfig } from "../../lib/project";
import { speechPreview } from "../../lib/dialogue";
import { isTauri, readMediaFileUrl } from "../../lib/persistence";
import { MUSIC_EXPORT_BITRATES, MUSIC_EXPORT_FORMATS, musicExportSongs, musicExportSupport, musicExportUsesBitrate, type MusicExportFormat, type MusicExportSettings } from "../../lib/musicExport";
import { cancelExportJob, dismissExportOutcome, exportFraction, isExportActive, startMusicExportJob, useExportJob } from "../../lib/exportJob";
import { ComboBox, EmptyState, InfoBar, PaneHeader, ProgressBar, PropRow, PropSection, SelectorBar, Splitter, usePaneSize } from "../ui";
import { Audio16, Mic16 } from "../ui/icons";
import { useSongMastering } from "./useSongMastering";
import { MusicPlaybackControls } from "./MusicPlaybackControls";

const STORAGE_KEY = "slopus.music-export.v1";
function loadPreferences(): MusicExportSettings {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return { format: MUSIC_EXPORT_FORMATS.some((item) => item.value === value.format) ? value.format : "wav",
      bitrate: MUSIC_EXPORT_BITRATES.some((item) => Number(item.value) === value.bitrate) ? value.bitrate : 192000 };
  } catch { return { format: "wav", bitrate: 192000 }; }
}

export function MusicExportView({ config, folderPath }: { config: ProjectConfig; folderPath: string }) {
  const pane = usePaneSize("export.settings", 340, { min: 280, max: 560 });
  const tracks = musicExportSongs(config);
  const mixed = tracks.some(({ song }) => song.speech) && tracks.some(({ song }) => !song.speech);
  const [filter, setFilter] = useState<"all" | "songs" | "speech">("all");
  const visible = !mixed || filter === "all" ? tracks : tracks.filter(({ song }) => Boolean(song.speech) === (filter === "speech"));
  const [selectedId, setSelectedId] = useState<string>();
  const selected = visible.find(({ song }) => song.id === selectedId) ?? visible[0];
  const [settings, setSettings] = useState(loadPreferences);
  const [support, setSupport] = useState<Partial<Record<MusicExportFormat, boolean>>>({});
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const mastering = useSongMastering(folderPath, source);
  const { url } = mastering;
  const resumeTime = useRef<number | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const playWhenReady = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const job = useExportJob(folderPath, "music");
  const active = isExportActive(job);
  const choose = (patch: Partial<MusicExportSettings>) => {
    const next = { ...settings, ...patch }; setSettings(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Keep the session preference. */ }
  };
  useEffect(() => {
    let disposed = false; setSupport({});
    void Promise.all(MUSIC_EXPORT_FORMATS.map(async ({ value }) => [value, await musicExportSupport(value, settings.bitrate)] as const))
      .then((entries) => { if (!disposed) setSupport(Object.fromEntries(entries)); });
    return () => { disposed = true; };
  }, [settings.bitrate]);
  useEffect(() => {
    let disposed = false, owned: string | null = null;
    const player = audio.current;
    resumeTime.current = null;
    player?.pause(); setPlaying(false); setPosition(0); setDuration(0); setSource(null); setError(null);
    if (selected) void readMediaFileUrl(folderPath, selected.asset, selected.asset.mimeType ?? "audio/wav").then((value) => {
      if (disposed) { if (value) URL.revokeObjectURL(value); return; }
      owned = value; setSource(value);
      if (!value) { playWhenReady.current = false; setError("This audio file is unavailable."); }
    }).catch((reason) => { if (!disposed) { playWhenReady.current = false; setError(String(reason)); } });
    return () => { disposed = true; player?.pause(); if (owned) URL.revokeObjectURL(owned); };
  }, [folderPath, selected?.asset.id, selected?.asset.relativePath, selected?.asset.sourcePath]);
  useEffect(() => { if (audio.current) audio.current.volume = volume; }, [volume, url]);
  const play = async () => {
    const player = audio.current;
    const source = player?.src;
    try { await player?.play(); }
    catch (reason) {
      if (player && audio.current === player && player.src === source) { setPlaying(false); setError(`Could not play audio: ${String(reason)}`); }
    }
  };
  const selectMastering = (name: string) => {
    if (name === mastering.value) return;
    const player = audio.current;
    if (player && url) {
      resumeTime.current ??= player.currentTime;
      playWhenReady.current ||= playing;
      player.pause();
      setPlaying(false);
    }
    mastering.select(name);
  };
  const move = (direction: number, wrap = true) => {
    const index = visible.findIndex(({ song }) => song.id === selected?.song.id);
    if (index < 0 || (!wrap && index + direction >= visible.length)) return;
    const next = visible[(index + direction + visible.length) % visible.length];
    if (next.song.id === selected?.song.id) {
      if (audio.current && url) { audio.current.currentTime = 0; setPosition(0); void play(); }
    } else { playWhenReady.current = true; setSelectedId(next.song.id); }
  };
  const blocker = !selected ? "Generate a song or speech clip in Audio before exporting."
    : !isTauri() ? "Exporting is available in the Slopus desktop app."
      : mastering.enabled && !mastering.mastered ? (mastering.pending && source ? "Mastering audio…" : "Choose another template or disable mastering to export.")
      : support[settings.format] === undefined ? "Checking available audio formats…"
        : !support[settings.format] ? "This format is unavailable on this device. Choose another format." : null;
  const exportAudio = async () => {
    if (!selected || blocker || choosing) return;
    setChoosing(true); setError(null);
    const captured = { folderPath, mastered: mastering.mastered, projectName: config.name, asset: structuredClone(selected.asset), title: selected.song.title, settings: { ...settings } };
    try {
      const destination = await invoke<string | null>("choose_music_export_destination", { suggestedName: captured.title, format: captured.settings.format });
      if (destination) void startMusicExportJob({ ...captured, destination });
    } catch (reason) { setError(String(reason)); }
    finally { setChoosing(false); }
  };

  return <div className="export-view" style={pane.style}>
    <h1 className="sr-only">Export audio</h1>
    <div className="export-body">
      <section className="export-preview" aria-label="Audio export preview">
        {mixed && <PaneHeader views={<SelectorBar compact aria-label="Filter audio" value={filter}
          items={[{ value: "all", label: "All" }, { value: "songs", label: "Songs" }, { value: "speech", label: "Speech" }]}
          onChange={next => {
            playWhenReady.current = false;
            setSelectedId(selected?.song.id);
            setFilter(next);
          }} />} />}
        <div className="music-export-library">
          {visible.length ? <div className="music-songs music-songs--list" role="list" aria-label="Audio to export">
            {visible.map(({ song, asset, label }) => <div role="listitem" key={song.id} className={`music-song music-song--playable${selected?.song.id === song.id ? " music-song--selected" : ""}`}>
              <button type="button" className="music-song__select" aria-label={`Export ${song.speech ? "speech" : "song"} ${label}`} aria-pressed={selected?.song.id === song.id} onClick={() => { playWhenReady.current = false; setSelectedId(song.id); }}>
                <span className="music-song__art" aria-hidden="true">{song.speech ? <Mic16 /> : <Audio16 />}</span>
                <span className="music-song__info"><strong>{label}</strong><span>{song.speech ? speechPreview(song.speech) : song.style}</span></span>
                <span className="music-song__status">{((asset.durationMs ?? 0) / 1000).toFixed(1)} s</span>
              </button>
            </div>)}
          </div> : <EmptyState icon={<Audio16 />} title="No audio to export yet" description="Create a song or speech clip in the Audio tab first." />}
        </div>
        {selected && <div className="music-player" aria-label="Audio player">
          <MusicPlaybackControls title={selected.song.title} folderPath={folderPath} coverRelativePath={selected.song.coverRelativePath} playing={playing} position={position} duration={duration} volume={volume}
            mastering={{ enabled: mastering.enabled, disabled: choosing || !mastering.templates.length,
              onToggle: () => selectMastering(mastering.enabled ? "" : mastering.defaultTemplate) }}
            canPlay={Boolean(url)} canNavigate={visible.length > 1} canSeek={Boolean(url && duration)}
            onToggle={() => { if (playing) audio.current?.pause(); else void play(); }}
            onPrevious={() => move(-1)} onNext={() => move(1)} onVolume={setVolume}
            onSeek={(value) => { if (audio.current) audio.current.currentTime = value; setPosition(value); }} />
          <audio ref={audio} aria-label="Audio export playback" src={url ?? undefined} preload={playWhenReady.current ? "auto" : "metadata"}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
            onLoadedMetadata={(event) => {
              const player = event.currentTarget;
              const length = Number.isFinite(player.duration) ? player.duration : 0;
              setDuration(length);
              if (resumeTime.current !== null) {
                player.currentTime = Math.min(resumeTime.current, length);
                resumeTime.current = null;
              }
            }}
            onCanPlay={() => { if (url && playWhenReady.current) { playWhenReady.current = false; void play(); } }}
            onTimeUpdate={(event) => { if (url && resumeTime.current === null) setPosition(event.currentTarget.currentTime); }}
            onEnded={() => { setPlaying(false); move(1, false); }}
            onError={() => { if (url) { playWhenReady.current = false; setPlaying(false); setError("This audio could not be played."); } }} />
        </div>}
      </section>
      <Splitter {...pane.splitterProps} reverse aria-label="Resize export settings" aria-controls="music-export-settings" />
      <section id="music-export-settings" className="export-settings" aria-label="Export settings">
        <div className="export-settings__scroll">
          <PropSection title="Output" persistKey="export.music.output">
            <PropRow label="Mastering" htmlFor="music-export-mastering">
              <ComboBox id="music-export-mastering" value={mastering.value} onChange={selectMastering}
                disabled={choosing || !mastering.templates.length}
                options={[{ value: "", label: "Off" }, ...mastering.templates.map(({ name, description }) => ({
                  value: name, label: name.charAt(0).toUpperCase() + name.slice(1), description,
                }))]} />
            </PropRow>
            <PropRow label="Format" htmlFor="music-export-format"><ComboBox id="music-export-format" value={settings.format} disabled={choosing}
              onChange={(format) => choose({ format: format as MusicExportFormat })}
              options={MUSIC_EXPORT_FORMATS.map(({ value, label }) => ({ value, label, disabled: support[value] !== true,
                description: support[value] === false ? "Unavailable on this device" : support[value] === undefined ? "Checking support…" : undefined }))} /></PropRow>
            {musicExportUsesBitrate(settings.format) && <PropRow label="Bitrate" htmlFor="music-export-bitrate"><ComboBox id="music-export-bitrate" value={String(settings.bitrate)} options={MUSIC_EXPORT_BITRATES} disabled={choosing} onChange={(value) => choose({ bitrate: Number(value) })} /></PropRow>}
            <PropRow label="Sample rate"><span>48 kHz</span></PropRow>
          </PropSection>
          <div className="export-messages">
            {mastering.error && <InfoBar severity="error" title="Mastering unavailable" message={mastering.error} />}
            {blocker && <InfoBar message={blocker} />}
            {active && <InfoBar title={job.status === "queued" ? "Queued for export" : "Exporting audio"} message={job.progress?.detail ?? "Waiting for the current export to finish."} />}
            {job.progress && <ProgressBar aria-label="Audio export progress" value={exportFraction(job.progress) * 100} />}
            {job.outcome?.kind === "saved" && <InfoBar severity="success" title="Audio exported" message={job.outcome.path} onClose={() => dismissExportOutcome(job.id)} />}
            {job.outcome?.kind === "failed" && <InfoBar severity="error" title="Couldn’t export audio" message={job.outcome.message} onClose={() => dismissExportOutcome(job.id)} />}
            {job.outcome?.kind === "cancelled" && <InfoBar title="Export cancelled" onClose={() => dismissExportOutcome(job.id)} />}
            {error && <InfoBar severity="error" title="Couldn’t export audio" message={error} onClose={() => setError(null)} />}
          </div>
        </div>
        <div className="export-settings__foot"><div className="export-settings__actions">
          {active && <button type="button" className="secondary-button" disabled={job.cancelling || job.progress?.phase === "writing"} onClick={() => cancelExportJob(job.id)}>Cancel export</button>}
          <button type="button" className="primary-button" disabled={Boolean(blocker) || choosing} onClick={() => void exportAudio()}>{choosing ? "Choosing destination…" : "Export…"}</button>
        </div></div>
      </section>
    </div>
  </div>;
}
