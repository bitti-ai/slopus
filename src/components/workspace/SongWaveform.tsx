import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { loadAudioWaveform } from "../../lib/audioWaveform";
import type { ProjectAsset } from "../../lib/project";
import { useAudioPosition, usePlayhead, type MusicAudio } from "./musicPlayback";

interface Props {
  asset?: ProjectAsset;
  folderPath: string;
  duration: number;
  audio: MusicAudio;
  playing: boolean;
  extendAt?: number;
  onSeek: (seconds: number) => void;
}

const timestamp = (seconds: number) => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");

// Combine local energy with transients so a single loud hit doesn't fill
// a whole column. Keep silence visible as a dot along the centre line.
function barPath(levels: Float32Array, count: number) {
  const values = Array.from({ length: count }, (_, i) => {
    const from = Math.floor(i * levels.length / count);
    const to = Math.max(from + 1, Math.floor((i + 1) * levels.length / count));
    let peak = 0, squares = 0;
    for (let j = from; j < to; j++) {
      const level = levels[j];
      peak = Math.max(peak, level);
      squares += level * level;
    }
    return 0.7 * Math.sqrt(squares / (to - from)) + 0.3 * peak;
  });
  const max = Math.max(...values) || 1;
  return values.map((value, i) => {
    const height = Math.round(44 * (value / max) ** 0.8);
    return "M" + (i + 0.5) + " " + (50 - height) + "v" + (height * 2);
  }).join("");
}

function Ruler({ width, duration, pointer }: { width: number; duration: number; pointer?: number }) {
  const step = [1, 2, 5, 10, 15, 20, 30, 60, 90, 120, 180, 300].find(s => s * width / duration >= 86) ?? duration;
  const underBadge = (fraction: number, clearance: number) => pointer !== undefined && Math.abs(fraction - pointer) * width < clearance;
  const labels = [];
  for (let t = step; t < duration && (duration - t) * width / duration >= 62; t += step) {
    labels.push(<span key={t} hidden={underBadge(t / duration, 38)} style={{ left: t / duration * 100 + "%" }}>{timestamp(t)}</span>);
  }
  return <div className="score-wave__ruler" aria-hidden="true">
    <span hidden={underBadge(0, 52)}>0:00</span>{labels}<span hidden={underBadge(1, 52)}>{timestamp(duration)}</span>
  </div>;
}

function WaveformSeek({ audio, duration, onSeek, width }: Pick<Props, "audio" | "duration" | "onSeek"> & { width: number }) {
  const time = useAudioPosition(audio);
  const [pointer, setPointer] = useState<number>();
  const moved = useRef(false);
  return <>
    <Ruler width={width} duration={duration} pointer={pointer} />
    {pointer !== undefined && <div className="score-wave__hover" aria-hidden="true">
      <i style={{ left: pointer * 100 + "%" }} />
      <span style={{ left: "clamp(10px, " + pointer * 100 + "%, 100% - 10px)" }}>{timestamp(pointer * duration)}</span>
    </div>}
    <input type="range" min={0} max={duration} step="0.01" value={Math.min(time, duration)} aria-label="Seek waveform"
      aria-valuetext={timestamp(time) + " of " + timestamp(duration)}
      onPointerDown={() => { moved.current = false; }}
      onClick={event => {
        // Clicking the current position (including 0:00) produces no change event.
        if (!moved.current) onSeek(event.currentTarget.valueAsNumber);
      }}
      onPointerMove={event => {
        const { left, width } = event.currentTarget.getBoundingClientRect();
        if (width > 0) setPointer(Math.min(1, Math.max(0, (event.clientX - left) / width)));
      }}
      onPointerLeave={() => setPointer(undefined)} onPointerCancel={() => setPointer(undefined)}
      onChange={event => { moved.current = true; onSeek(event.currentTarget.valueAsNumber); }} />
  </>;
}

export const SongWaveform = memo(function SongWaveform({ asset, folderPath, duration, onSeek, audio, playing, extendAt }: Props) {
  const { cursor, clip, tint } = usePlayhead(audio, playing, 0, duration);
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [levels, setLevels] = useState<Float32Array | null>();
  const id = useId();
  useEffect(() => {
    const element = track.current!;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setLevels(undefined);
    if (!asset) return;
    let disposed = false;
    void loadAudioWaveform(folderPath, asset, asset.id).then(overview => {
      if (!disposed) setLevels(overview.levels.length ? overview.levels : null);
    }).catch(() => { if (!disposed) setLevels(null); });
    return () => { disposed = true; };
  }, [asset?.id, asset?.relativePath, folderPath]);

  const count = Math.max(1, Math.floor(width / 4));
  const path = useMemo(() => levels && barPath(levels, count), [levels, count]);
  const bars = (layer: "played" | "upcoming") => <svg ref={layer === "played" ? tint : undefined}
    className={"score-wave__" + layer} viewBox={"0 0 " + count + " 100"} preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id={id + layer} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="100">
        <stop stopColor="var(--wave-tip)" />
        <stop offset="50%" stopColor="var(--wave-core)" />
        <stop offset="100%" stopColor="var(--wave-tip)" />
      </linearGradient>
    </defs>
    {path && <path d={path} stroke={"url(#" + id + layer + ")"} strokeWidth={2.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
  </svg>;

  return <div className="score-wave-panel">
    <div className="score-wave" ref={track}>
      {bars("upcoming")}
      <div className="score-wave__clip" ref={clip}>{bars("played")}</div>
      {!path && <span>{asset && levels !== null ? "Loading waveform…" : "Waveform unavailable"}</span>}
      {duration > 0 && <>
        <i className="score-cursor" ref={cursor} />
        {extendAt !== undefined && <i className="score-wave__cut" aria-hidden="true" style={{ left: extendAt / duration * 100 + "%" }} />}
        <WaveformSeek width={width} audio={audio} duration={duration} onSeek={onSeek} />
      </>}
    </div>
  </div>;
});
