import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MusicSong } from "../../lib/music";
import type { ProjectAsset } from "../../lib/project";
import type { MusicScore } from "../../lib/musicScore";
import { audioWaveformSegment, loadAudioWaveform } from "../../lib/audioWaveform";
import { Back16, ChevronLeft16, ChevronRight16 } from "../ui/icons";
import { useAudioPosition, usePlayhead, useScoreCursor, type MusicAudio } from "./musicPlayback";

interface Props {
  song: MusicSong;
  asset?: ProjectAsset;
  folderPath: string;
  audio: MusicAudio;
  playing: boolean;
  duration: number;
  onSeek: (seconds: number) => void;
  onBack: () => void;
}

const colors = ["var(--score-vocal)", "var(--score-instrument)", "var(--score-harmony)", "var(--score-bass)"];
const voiceColor = (index: number) => colors[index % colors.length];
const pitchName = (pitch: number) => ["C","C♯","D","E♭","E","F","F♯","G","A♭","A","B♭","B"][pitch % 12] + (Math.floor(pitch / 12) - 1);
const barsPerPage = 4;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

// Parse model output off the UI thread. A broken or expensive score can
// fall back to its source without interrupting playback.
function useScore(abc: string) {
  const [score, setScore] = useState<MusicScore | null>();
  useEffect(() => {
    if (!abc) return;
    let worker: Worker;
    try {
      worker = new Worker(new URL("../../lib/musicScore.worker.ts", import.meta.url), { type: "module" });
    } catch { setScore(null); return; }
    const finish = (result: MusicScore | null) => {
      clearTimeout(timer);
      worker.terminate();
      setScore(result);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    worker.onmessage = event => finish(event.data);
    worker.onerror = () => finish(null);
    worker.postMessage(abc);
    return () => { clearTimeout(timer); worker.terminate(); };
  }, [abc]);
  return score;
}

const Waveform = memo(function Waveform({ asset, folderPath, duration, onSeek, audio, playing }:
  Pick<Props, "asset" | "folderPath" | "duration" | "onSeek" | "audio" | "playing">) {
  const time = useAudioPosition(audio);
  const { cursor, clip, tint } = usePlayhead(audio, playing, 0, duration);
  const [path, setPath] = useState<string | null>();
  useEffect(() => {
    if (!asset) return;
    let disposed = false;
    void loadAudioWaveform(folderPath, asset, asset.id).then(overview => {
      if (disposed) return;
      const levels = audioWaveformSegment(overview, 0, overview.durationSeconds, 640);
      setPath(levels.map((level, i) => {
        const height = Math.max(1, Math.round(level ** 2 * 47));
        return "M" + (i + 0.5) + " " + (50 - height) + "v" + height * 2;
      }).join(""));
    }).catch(() => { if (!disposed) setPath(null); });
    return () => { disposed = true; };
  }, [asset?.id, asset?.relativePath, folderPath]);
  return <div className="score-wave">
    <svg viewBox="0 0 640 100" preserveAspectRatio="none" aria-hidden="true">
      {path && <path d={path} stroke="currentColor" />}
    </svg>
    <div className="score-wave__clip" ref={clip}>
      <svg ref={tint} viewBox="0 0 640 100" preserveAspectRatio="none" aria-hidden="true">
        {path && <path d={path} stroke="var(--audio)" />}
      </svg>
    </div>
    {!path && <span>{asset && path !== null ? "Loading waveform…" : "Waveform unavailable"}</span>}
    {duration > 0 && <>
      <i className="score-cursor" ref={cursor} />
      <input type="range" min={0} max={duration} step="0.01" value={Math.min(time, duration)} aria-label="Seek waveform"
        onChange={event => onSeek(event.currentTarget.valueAsNumber)} />
    </>}
  </div>;
});

const Sections = memo(function Sections({ score, bar, seconds, duration, onSeek }: {
  score: MusicScore; bar: number; seconds: number; duration: number; onSeek: Props["onSeek"];
}) {
  const active = useRef<HTMLButtonElement>(null);
  const sections = useMemo(() => {
    const starts = score.bars.flatMap((item, index) => item.section ? [index] : []);
    if (starts.length < 2 || starts.length > 64) return [];
    return starts.map((first, i) => {
      const last = starts[i + 1] ?? score.bars.length;
      const start = score.bars[first].start, end = score.bars[last]?.start ?? score.duration;
      const notes = score.notes.filter(note => note.start >= start && note.start < end);
      const pitches = notes.map(note => note.pitch);
      const min = Math.min(...pitches);
      const range = Math.max(8, Math.max(...pitches) - min);
      const paths = new Map<number, string>();
      for (const note of notes) {
        const x = Math.round((note.start - start) * 100 / (end - start));
        const y = 24 - Math.round((note.pitch - min) * 20 / range);
        const width = Math.max(1, Math.round((note.end - note.start) * 100 / (end - start)) - 1);
        paths.set(note.voice, (paths.get(note.voice) ?? "") + "M" + x + " " + y + "h" + width);
      }
      const graph = <svg viewBox="0 0 100 28" aria-hidden="true">{Array.from(paths, ([voice, d]) =>
        <path key={voice} d={d} stroke={voiceColor(voice)} strokeWidth={2} strokeLinecap="round" />)}</svg>;
      return { first, last, start, graph };
    });
  }, [score]);
  const index = sections.findIndex(section => section.first <= bar && bar < section.last);
  useEffect(() => { active.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" }); }, [index]);
  if (!sections.length) return null;
  return <nav className="score-sections" aria-label="Song sections">
    {sections.map(({ first, last, start, graph }, i) => <button key={first} type="button" ref={index === i ? active : undefined}
      aria-current={index === i ? "true" : undefined} disabled={start * seconds >= duration} onClick={() => onSeek(start * seconds)}>
      <span>{score.bars[first].section}<small>Bars {first + 1}–{last}</small></span>{graph}
    </button>)}
  </nav>;
});

const NoteGrid = memo(function NoteGrid({ score, page, cursor, onSeek, seconds, duration, audio, playing }: Pick<Props, "audio" | "playing"> & {
  score: MusicScore; page: number; cursor: number; seconds: number; duration: number; onSeek: Props["onSeek"];
}) {
  const container = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 320 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const { width, height } = size;
  const first = page * barsPerPage;
  const start = score.bars[first].start, end = score.bars[first + barsPerPage]?.start ?? score.duration;
  const playhead = usePlayhead(audio, playing, start * seconds, end * seconds);
  const layout = useMemo(() => {
    const notes = score.notes.filter(note => note.start < end && note.end > start);
    const pitches = notes.map(note => note.pitch);
    const low = pitches.length ? Math.min(...pitches) : 60;
    const high = pitches.length ? Math.max(...pitches) : 72;
    const row = Math.min(30, height / (Math.max(10, high - low) + 3));
    const h = Math.max(3, Math.min(19, row * 0.8));
    const y = (pitch: number) => height / 2 + ((high + low) / 2 - pitch) * row;
    const x = (t: number) => clamp((t - start) / (end - start)) * width;
    const rows = [];
    if (row > 0) for (let pitch = high + 1; pitch >= low - 1; pitch--) {
      const cy = y(pitch), label = pitch % Math.max(1, Math.ceil(16 / row)) === 0;
      rows.push(<g key={pitch}>
        <line x2={width} y1={cy} y2={cy} stroke="var(--line)" strokeDasharray={pitch % 12 ? "2 4" : undefined} />
        {label && <text x={-9} y={cy} dy=".34em" textAnchor="end" fill="var(--text-secondary)">{pitchName(pitch)}</text>}
      </g>);
    }
    const bars = score.bars.slice(first, first + barsPerPage).map((bar, i) => {
      const left = x(bar.start), span = x(score.bars[first + i + 1]?.start ?? end) - left;
      return <g key={i} transform={"translate(" + left + " 0)"}>
        <line y1={-36} y2={height} stroke="var(--line)" />
        {[1,2,3].map(beat => <line key={beat} x1={span * beat / 4} x2={span * beat / 4} y2={height} stroke="var(--line)" opacity={0.45} />)}
        {span > 24 && <text x={8} y={-13} fill="var(--text-secondary)">{first + i + 1}</text>}
        {bar.chord && span > 40 + bar.chord.length * 7 && <text className="score-chord" x={34} y={-13}>{bar.chord}</text>}
      </g>;
    });
    const connections: React.ReactNode[] = [];
    const blocks: React.ReactNode[] = [];
    const previous = new Map<number, { right: number; cy: number }>();
    const boxes = notes.map((note, i) => {
      const color = voiceColor(note.voice);
      const left = x(note.start), cy = y(note.pitch), span = x(note.end) - left;
      const w = Math.max(1, span - Math.min(4, span * 0.2));
      const prev = previous.get(note.voice);
      if (prev && left >= prev.right && left - prev.right < width / 24) {
        const d = "M" + (prev.right - 10) + " " + prev.cy + " C" + (prev.right - 1) + " " + prev.cy + " " + (left + 1) + " " + cy + " " + (left + 10) + " " + cy;
        connections.push(<path key={i} d={d} stroke={color} fill="none" strokeWidth="2" opacity=".55" />);
      }
      previous.set(note.voice, { right: left + span, cy });
      const rect = { x: left + (span - w) / 2, y: cy - h / 2, width: w, height: h, rx: Math.min(5, h / 3) };
      const label = pitchName(note.pitch);
      blocks.push(<g key={i}>
        <title>{score.voices[note.voice]} · {label}</title>
        <rect {...rect} fill={color} />
        {h >= 13 && w > label.length * 7 + 7 && <text x={left + span / 2} y={cy} dy=".34em" textAnchor="middle" fill="var(--score-ink)">{label}</text>}
      </g>);
      return { note, rect };
    });
    return { drawing: <>{rows}{bars}{connections}{blocks}</>, boxes };
  }, [score, start, end, first, width, height]);

  return <div className="score-grid" ref={container}>
    <svg role="img" aria-label="ABC melody" width="100%" height="100%"
      onClick={event => {
        const fraction = (event.clientX - event.currentTarget.getBoundingClientRect().left) / width;
        const target = (start + (end - start) * clamp(fraction)) * seconds;
        if (fraction >= 0 && target <= duration) onSeek(target);
      }}>
      {layout.drawing}
      {layout.boxes.map(({ note, rect }, i) => cursor >= note.start && cursor < note.end &&
        <rect key={i} {...rect} className="score-active-note" />)}
    </svg>
    <i className="score-cursor" ref={playhead.cursor} hidden={cursor < start || cursor >= end} />
  </div>;
});

export function MusicScorePreview(props: Props) {
  const { song, asset, folderPath, duration, onSeek, onBack } = props;
  const abc = (song.generation?.abc ?? song.generation?.settings.abc ?? song.settings.abc).trim().replace(/\r\n?/g, "\n");
  const score = useScore(abc);
  const [source, setSource] = useState(false);
  const seconds = score?.secondsPerWhole ?? (duration || (asset?.durationMs ?? 0) / 1000 || song.settings.duration) / (score?.duration ?? 1);
  const [cursor, syncCursor] = useScoreCursor(score, seconds, props.audio, props.playing);
  const bar = score ? score.bars.reduce((index, bar, i) => cursor >= bar.start ? i : index, 0) : 0;
  const page = Math.floor(bar / barsPerPage);
  const [browsing, setBrowsing] = useState<number>();
  const shown = browsing ?? page;
  const seek = useCallback((value: number) => {
    setBrowsing(undefined);
    onSeek(value);
    syncCursor();
  }, [onSeek, syncCursor]);
  useEffect(() => { setBrowsing(undefined); }, [props.playing, page]);
  const current = !source ? undefined : (score?.notes.find(note => note.start <= cursor && cursor < note.end)
    ?? score?.rests.find(rest => rest.start <= cursor && cursor < rest.end));
  const section = useMemo(() => score?.bars.slice(0, bar + 1).reverse().find(item => item.section)?.section, [score, bar]);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => { if (source) mark.current?.scrollIntoView?.({ block: "nearest" }); }, [source, current?.startChar]);

  return <section className="music-score" aria-label="Song preview">
    <header>
      <button type="button" className="icon-button" aria-label="Back to music library" onClick={onBack}><Back16 /></button>
      <h2>{song.title}</h2>
      {score && <span className="score-info">{[score.key, score.meter, score.bpm && score.bpm + " BPM"].filter(Boolean).join("  ·  ")}</span>}
      {score && <button type="button" className="secondary-button" onClick={() => setSource(!source)}>{source ? "Melody" : "ABC source"}</button>}
    </header>
    {score && !source && <Sections score={score} bar={bar} seconds={seconds} duration={duration} onSeek={seek} />}
    <div className="score-panel">
      {score && <div className="score-controls">
        <div className="score-voices">{score.voices.map((name, i) => <span key={i}><i style={{ background: voiceColor(i) }} />{name}</span>)}</div>
        <span className="score-position" title="Estimated position in the composition">{!source && shown !== page
          ? "Bars " + (shown * barsPerPage + 1) + "–" + Math.min(score.bars.length, (shown + 1) * barsPerPage)
          : cursor >= score.duration ? "Score ended" :
          (section ? section + " · " : "") + "Bar " + (bar + 1) + " of " + score.bars.length}</span>
        {!source && score.bars.length > barsPerPage && <>
          <button type="button" className="icon-button" aria-label="Previous bars" disabled={shown === 0} onClick={() => setBrowsing(shown - 1)}><ChevronLeft16 /></button>
          <button type="button" className="icon-button" aria-label="Next bars" disabled={(shown + 1) * barsPerPage >= score.bars.length} onClick={() => setBrowsing(shown + 1)}><ChevronRight16 /></button>
        </>}
      </div>}
      {!abc ? <p>No ABC score was saved for this song.</p>
        : score === undefined ? <p>Loading score…</p>
        : !score || source ? <pre aria-label="ABC source">{current && current.startChar >= 0
          ? <>{abc.slice(0, current.startChar)}<mark ref={mark}>{abc.slice(current.startChar, current.endChar)}</mark>{abc.slice(current.endChar)}</> : abc}</pre>
        : <NoteGrid audio={props.audio} playing={props.playing} score={score} page={shown} cursor={cursor} onSeek={seek} seconds={seconds} duration={duration} />}
    </div>
    <Waveform asset={asset} folderPath={folderPath} duration={duration} audio={props.audio} playing={props.playing} onSeek={seek} />
  </section>;
}
