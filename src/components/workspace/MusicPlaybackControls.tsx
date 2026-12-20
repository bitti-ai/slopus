import { Slider } from "../ui";
import { Audio16, GoToEnd16, GoToStart16, Options20, Pause16, Play16, Speaker14 } from "../ui/icons";
import { ReferenceImage } from "./ReferenceImage";

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;

export function MusicPlaybackControls({ title, folderPath, coverRelativePath, playing, position, duration, volume, canPlay, canNavigate, canSeek,
  onToggle, onPrevious, onNext, onSeek, onVolume, mastering }: {
  mastering?: { enabled: boolean; disabled: boolean; onToggle: () => void };
  title?: string; playing: boolean; position: number; duration: number; volume: number;
  folderPath: string; coverRelativePath?: string | null;
  canPlay: boolean; canNavigate: boolean; canSeek: boolean;
  onToggle: () => void; onPrevious: () => void; onNext: () => void;
  onSeek: (position: number) => void; onVolume: (volume: number) => void;
}) {
  const masteringLabel = mastering?.enabled ? "Disable mastering" : "Enable mastering";
  return <>
    <div className="music-player__now">
      <span className="music-player__art" aria-hidden="true">{coverRelativePath
        ? <ReferenceImage folderPath={folderPath} relativePath={coverRelativePath} alt="" />
        : <Audio16 />}</span>
      <div><strong>{title ?? "No song playing"}</strong><span>{playing ? "Playing" : title ? "Paused" : "Choose a song or speech clip"}</span></div>
    </div>
    <div className="music-player__transport">
      <div className="music-player__buttons">
        <button type="button" className="icon-button" aria-label="Previous track" disabled={!canNavigate} onClick={onPrevious}><GoToStart16 /></button>
        <button type="button" className="music-player__toggle primary-button" aria-label={playing ? "Pause audio" : "Play audio"} disabled={!canPlay} onClick={onToggle}>{playing ? <Pause16 /> : <Play16 />}</button>
        <button type="button" className="icon-button" aria-label="Next track" disabled={!canNavigate} onClick={onNext}><GoToEnd16 /></button>
      </div>
      <div className="music-player__seek"><span>{time(position)}</span><Slider aria-label="Audio playback position" min={0} max={duration || 1} step={0.1} value={position} disabled={!canSeek} onChange={onSeek} /><span>{time(duration)}</span></div>
    </div>
    <div className="music-player__volume">
      {mastering && <button type="button" className="icon-button" aria-label={masteringLabel} data-tooltip={masteringLabel}
        aria-pressed={mastering.enabled} disabled={mastering.disabled} onClick={mastering.onToggle}><Options20 /></button>}
      <Speaker14 /><Slider aria-label="Audio volume" min={0} max={1} step={0.01} value={volume} onChange={onVolume} />
    </div>
  </>;
}
