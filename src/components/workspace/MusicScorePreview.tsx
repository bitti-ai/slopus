import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { songSettings, type MusicSong } from "../../lib/music";
import type { ProjectAsset } from "../../lib/project";
import type { MusicScore, ScoreNote } from "../../lib/musicScore";
import { SongWaveform } from "./SongWaveform";
import { ChevronLeft16, ChevronRight16 } from "../ui/icons";
import { usePlayhead, useScoreCursor, type MusicAudio } from "./musicPlayback";

interface Props {
  song: MusicSong;
  asset?: ProjectAsset;
  folderPath: string;
  audio: MusicAudio;
  playing: boolean;
  duration: number;
  extendAt?: number;
  onSeek: (seconds: number) => void;
  breadcrumb: React.ReactNode;
  busy: boolean;
  onEditAbc?: (abc: string) => void;
}

const colors = ["var(--score-vocal)", "var(--score-instrument)", "var(--score-harmony)", "var(--score-bass)"];
const voiceColor = (index: number) => colors[index % colors.length];
const pitchName = (pitch: number) => ["C","C♯","D","E♭","E","F","F♯","G","A♭","A","B♭","B"][pitch % 12] + (Math.floor(pitch / 12) - 1);
const barsPerPage = 4;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

// A render can cut off mid-bar. End that page at the audio boundary and
// keep the remaining written bars on separate pages for manual browsing.
interface ScorePage { first: number; after: number; end: number; lastAudible: boolean }
function scorePages(score: MusicScore, seconds: number, duration: number) {
  const pages: ScorePage[] = [];
  const cutoff = duration > 0 ? score.bars.findIndex(bar => bar.start * seconds >= duration) : -1;
  const audible = cutoff < 0 ? score.bars.length : cutoff;
  for (let first = 0; first < score.bars.length;) {
    const after = Math.min(first + barsPerPage, first < audible ? audible : score.bars.length);
    const lastAudible = after === audible;
    const writtenEnd = score.bars[after]?.start ?? score.duration;
    const end = lastAudible && duration > 0 ? Math.min(writtenEnd, duration / seconds) : writtenEnd;
    pages.push({ first, after, end, lastAudible });
    first = after;
  }
  return pages;
}

// Parse model output off the UI thread. A broken or expensive score can
// fall back to its source without interrupting playback.
function useScore(abc: string) {
  const [parsed, setParsed] = useState<{ abc: string; score: MusicScore | null }>();
  useEffect(() => {
    if (!abc) return;
    let worker: Worker;
    try {
      worker = new Worker(new URL("../../lib/musicScore.worker.ts", import.meta.url), { type: "module" });
    } catch { setParsed({ abc, score: null }); return; }
    const finish = (result: MusicScore | null) => {
      clearTimeout(timer);
      worker.terminate();
      setParsed({ abc, score: result });
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    worker.onmessage = event => finish(event.data);
    worker.onerror = () => finish(null);
    worker.postMessage(abc);
    return () => { clearTimeout(timer); worker.terminate(); };
  }, [abc]);
  return parsed?.abc === abc ? parsed.score : undefined;
}

const Sections = memo(function Sections({ score, bar, seconds, duration, onSeek, onBrowse }: {
  score: MusicScore; bar: number; seconds: number; duration: number; onSeek: Props["onSeek"]; onBrowse?: (bar: number) => void;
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
      aria-current={index === i ? "true" : undefined} disabled={!onBrowse && start * seconds >= duration} onClick={() => onBrowse ? onBrowse(first) : onSeek(start * seconds)}>
      <span>{score.bars[first].section}<small>Bars {first + 1}–{last}</small></span>{graph}
    </button>)}
  </nav>;
});

// Split only pitches where voices actually overlap on this page. In unison
// the second rectangle would otherwise paint over the first one.
function sharedPitches(notes: ScoreNote[]) {
  const rows = new Map<number, { end: number; voices: Set<number>; shared: boolean }>();
  for (const note of [...notes].sort((a, b) => a.start - b.start)) {
    const row = rows.get(note.pitch) ?? { end: 0, voices: new Set<number>(), shared: false };
    if (note.start < row.end) row.shared = true;
    row.end = Math.max(row.end, note.end);
    row.voices.add(note.voice);
    rows.set(note.pitch, row);
  }
  const lanes = new Map<number, number[]>();
  for (const [pitch, row] of rows) {
    if (row.shared && row.voices.size > 1) lanes.set(pitch, [...row.voices].sort((a, b) => a - b));
  }
  return lanes;
}

const NoteGrid = memo(function NoteGrid({ score, page, cursor, onSeek, seconds, duration, audio, playing }: Pick<Props, "audio" | "playing"> & {
  score: MusicScore; page: ScorePage; cursor: number; seconds: number; duration: number; onSeek: Props["onSeek"];
}) {
  const container = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 320 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const { width, height } = size;
  const { first, after, end, lastAudible } = page;
  const start = score.bars[first].start;
  const playable = start * seconds < duration;
  const endTime = lastAudible && duration ? Math.min(duration, score.duration * seconds) : end * seconds;
  const playhead = usePlayhead(audio, playing, start * seconds, endTime);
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
    const bars = score.bars.slice(first, after).map((bar, i) => {
      const barEnd = score.bars[first + i + 1]?.start ?? score.duration;
      const left = x(bar.start), span = x(barEnd) - left;
      const beatWidth = (barEnd - bar.start) * width / (end - start) / 4;
      return <g key={i} transform={"translate(" + left + " 0)"}>
        <line y1={-36} y2={height} stroke="var(--line)" />
        {[1,2,3].map(beat => beatWidth * beat < span && <line key={beat} x1={beatWidth * beat} x2={beatWidth * beat} y2={height} stroke="var(--line)" opacity={0.45} />)}
        {span > 24 && <text x={8} y={-13} fill="var(--text-secondary)">{first + i + 1}</text>}
        {bar.chord && span > 40 + bar.chord.length * 7 && <text className="score-chord" x={34} y={-13}>{bar.chord}</text>}
      </g>;
    });
    const connections: React.ReactNode[] = [];
    const blocks: React.ReactNode[] = [];
    const lanes = sharedPitches(notes);
    const previous = new Map<number, { right: number; cy: number }>();
    const boxes = notes.map((note, i) => {
      const color = voiceColor(note.voice);
      const lane = lanes.get(note.pitch);
      const laneHeight = h / (lane?.length ?? 1);
      const blockHeight = lane ? Math.max(1, laneHeight - 1) : h;
      const cy = y(note.pitch) + (lane ? (lane.indexOf(note.voice) + 0.5) * laneHeight - h / 2 : 0);
      const left = x(note.start), span = x(note.end) - left;
      const w = Math.max(1, span - Math.min(4, span * 0.2));
      const prev = previous.get(note.voice);
      if (!note.guideChord && prev && left >= prev.right && left - prev.right < width / 24) {
        const d = "M" + (prev.right - 10) + " " + prev.cy + " C" + (prev.right - 1) + " " + prev.cy + " " + (left + 1) + " " + cy + " " + (left + 10) + " " + cy;
        connections.push(<path key={i} d={d} stroke={color} fill="none" strokeWidth="2" opacity=".55" />);
      }
      previous.set(note.voice, { right: left + span, cy });
      const rect = { x: left + (span - w) / 2, y: cy - blockHeight / 2, width: w, height: blockHeight, rx: Math.min(5, blockHeight / 3) };
      const label = pitchName(note.pitch);
      blocks.push(<g key={i}>
        <title>{score.voices[note.voice]}{note.guideChord && " · " + note.guideChord} · {label}</title>
        <rect {...rect} fill={color} stroke={note.guideChord ? color : undefined} className={note.guideChord ? "score-guide" : undefined} />
        {blockHeight >= 13 && w > label.length * 7 + 7 && <text x={left + span / 2} y={cy} dy=".34em" textAnchor="middle" fill={note.guideChord ? "var(--text-primary)" : "var(--score-ink)"}>{label}</text>}
      </g>);
      return { note, rect };
    });
    return { drawing: <>{rows}{bars}{connections}{blocks}</>, boxes };
  }, [score, start, end, first, after, width, height]);

  return <div className="score-grid" ref={container}>
    <svg role="img" aria-label="ABC melody" width="100%" height="100%"
      onClick={event => {
        const fraction = (event.clientX - event.currentTarget.getBoundingClientRect().left) / width;
        const target = (start + (end - start) * clamp(fraction)) * seconds;
        if (fraction >= 0 && playable) onSeek(Math.min(target, duration));
      }}>
      {layout.drawing}
      {layout.boxes.map(({ note, rect }, i) => playable && cursor >= note.start && cursor < note.end &&
        <rect key={i} {...rect} className="score-active-note" />)}
    </svg>
    <i className="score-cursor" ref={playhead.cursor} hidden={!playable || cursor < start || (!lastAudible && cursor >= end)} />
  </div>;
});

export function MusicScorePreview(props: Props) {
  const { song, asset, folderPath, duration, onSeek, breadcrumb } = props;
  const abc = songSettings(song).abc.replace(/\r\n?/g, "\n");
  const [editing, setEditing] = useState(false);
  // Parse drafts when switching to Melody, never on every keystroke.
  const score = useScore(editing && !asset ? "" : abc);
  const source = editing || !abc || score === null;
  // abcjs already accounts for tempo changes. Fitting the score to the
  // recording shifts every vocal entrance when a render has a cut or tail.
  const recordingLength = duration || (asset?.durationMs ?? 0) / 1000;
  const seconds = score?.secondsPerWhole ?? (recordingLength || song.settings.duration) / (score?.duration ?? 1);
  const pages = useMemo(() => score ? scorePages(score, seconds, recordingLength) : [], [score, seconds, recordingLength]);
  const [position, syncCursor] = useScoreCursor(score, seconds, props.audio, props.playing);
  const cursor = asset ? position : 0;
  const page = pages.findIndex(item => cursor < item.end || item.lastAudible);
  const activePage = pages[page];
  let bar = activePage?.first ?? 0;
  while (score && bar + 1 < activePage.after && score.bars[bar + 1].start <= cursor) bar++;
  const [browsing, setBrowsing] = useState<number>();
  const shownBar = browsing != null && score?.bars[browsing] ? browsing : bar;
  const shown = browsing == null ? page : pages.findIndex(item => shownBar < item.after);
  const shownPage = pages[shown];
  const seek = useCallback((value: number) => {
    setBrowsing(undefined);
    onSeek(value);
    syncCursor();
  }, [onSeek, syncCursor]);
  useEffect(() => { setBrowsing(undefined); }, [props.playing, page]);
  const current = !source || !asset || !score || cursor >= score.duration ? undefined : (score.notes.find(note => !note.guideChord && note.start <= cursor && cursor < note.end)
    ?? score.rests.find(rest => rest.start <= cursor && cursor < rest.end));
  const section = useMemo(() => score?.bars.slice(0, bar + 1).reverse().find(item => item.section)?.section, [score, bar]);
  const mark = useRef<HTMLElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = editor.current, highlight = mark.current;
    if (!field || !highlight || document.activeElement === field) return;
    highlight.scrollIntoView?.({ block: "nearest" });
    field.scrollTop = highlight.parentElement!.scrollTop;
  }, [source, current?.startChar]);

  return <section className="music-score" aria-label="Song preview">
    <header>
      {breadcrumb}
      {score && <span className="score-info">{[score.key, score.meter, score.bpm && score.bpm + " BPM"].filter(Boolean).join("  ·  ")}</span>}
      {(score || props.onEditAbc) && <button type="button" className="secondary-button"
        disabled={!abc.trim() || score === null} onClick={() => setEditing(!source)}>{source ? "Melody" : "Source"}</button>}
    </header>
    {score && !source && <Sections score={score} bar={asset ? bar : shownBar} seconds={seconds} duration={duration} onSeek={seek} onBrowse={asset ? undefined : setBrowsing} />}
    <div className="score-panel">
      {score && <div className="score-controls">
        <div className="score-voices">{score.voices.map((name, i) => <span key={i}
          title={name === "Chord guide" ? "Estimated accompaniment from ABC chord symbols where instrument notes are absent" : undefined}>
          <i style={{ background: voiceColor(i) }} />{name}</span>)}</div>
        <span className="score-position" title="Estimated position in the composition">{!source && (!asset || shown !== page)
          ? "Bars " + (shownPage.first + 1) + "–" + shownPage.after
          : cursor >= score.duration ? "Score ended" :
          (section ? section + " · " : "") + "Bar " + (bar + 1) + " of " + score.bars.length}</span>
        {!source && pages.length > 1 && <>
          <button type="button" className="icon-button" aria-label="Previous bars" disabled={shown === 0} onClick={() => setBrowsing(pages[shown - 1].first)}><ChevronLeft16 /></button>
          <button type="button" className="icon-button" aria-label="Next bars" disabled={shown === pages.length - 1} onClick={() => setBrowsing(pages[shown + 1].first)}><ChevronRight16 /></button>
        </>}
      </div>}
      {!abc && !props.onEditAbc ? <p>No ABC score was saved for this song.</p>
        : source ? <>
          <div className="score-source-heading">Source
            {score === null && <span>Unable to preview this score. Check the ABC notation.</span>}
          </div>
          <div className="score-source">
            {current && current.startChar >= 0 && <pre aria-hidden="true">{abc.slice(0, current.startChar)}<mark ref={mark}>{abc.slice(current.startChar, current.endChar)}</mark>{abc.slice(current.endChar)}</pre>}
            <textarea ref={editor} aria-label="Source" spellCheck={false} maxLength={30000} value={abc}
              placeholder={props.busy ? "Editing is paused until this job finishes." : "Write or paste ABC notation, or choose Generate ABC from the Generate menu."}
              disabled={props.busy} readOnly={!props.onEditAbc}
              onScroll={event => { if (mark.current) mark.current.parentElement!.scrollTop = event.currentTarget.scrollTop; }}
              onChange={event => {
                if (props.busy || !props.onEditAbc) return;
                setEditing(true);
                props.onEditAbc(event.target.value);
              }} />
          </div>
        </> : !score ? <p>Loading score…</p>
        : <NoteGrid audio={props.audio} playing={props.playing} score={score} page={shownPage} cursor={cursor} onSeek={seek} seconds={seconds} duration={duration} />}
    </div>
    {asset && <SongWaveform extendAt={props.extendAt} asset={asset} folderPath={folderPath} duration={duration} audio={props.audio} playing={props.playing} onSeek={seek} />}
  </section>;
}
