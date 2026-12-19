import { parseOnly } from "abcjs";

interface ScoreEvent {
  start: number;
  end: number;
  startChar: number;
  endChar: number;
}
export interface ScoreNote extends ScoreEvent {
  pitch: number;
  voice: number;
}
export interface ScoreBar {
  start: number;
  chord?: string;
  section?: string;
}
export interface MusicScore {
  key: string;
  meter: string;
  bpm?: number;
  secondsPerWhole?: number;
  voices: string[];
  notes: ScoreNote[];
  rests: ScoreEvent[];
  bars: ScoreBar[];
  duration: number;
}

// All score positions are in whole notes. abcjs resolves accidentals, ties,
// tuplets and repeats without engraving the tune or synthesizing any audio.
export function parseMusicScore(abc: string): MusicScore | null {
  if (!abc.trim() || abc.length > 30000 || /[ZX]\d{4,}/.test(abc)) return null;
  try {
    const tune = parseOnly(abc)[0];
    if (!tune) return null;
    const audio = tune.setUpAudio({ chordsOff: true });
    const duration = audio.totalDuration;
    const measure = tune.getBarLength();
    if (!(duration > 0 && measure > 0 && duration / measure <= 2048)) return null;
    const notes: ScoreNote[] = [];
    const ids = [...new Set(Array.from(abc.matchAll(/^V:\s*(\S+)/gm), match => match[1]))];
    const voices = audio.tracks.map((track, voice) => {
      for (const event of track) {
        if (event.cmd !== "note" || !(event.duration > 0 && event.start >= 0 && event.start < duration)
          || !(event.pitch >= 0 && event.pitch <= 127)) continue;
        notes.push({ start: event.start, end: Math.min(duration, event.start + event.duration), voice,
          pitch: Math.round(event.pitch), startChar: event.startChar, endChar: event.endChar });
      }
      const id = ids[voice];
      if (id?.toLowerCase() === "ins") return "Instrument";
      return id || (audio.tracks.length === 1 ? "Melody" : "Voice " + (voice + 1));
    });
    if (!notes.length || notes.length > 20000) return null;

    // Generated songs mark sections with comments. Derive bar boundaries
    // from the leading voice to retain pickups and changes of meter.
    const markers = Array.from(abc.matchAll(/^%[ \t]*\[?([\w -]{1,36})\]?[ \t]*$/gm));
    let marker = 0, atBar = true;
    const bars: ScoreBar[] = [];
    const rests: ScoreEvent[] = [];
    for (const line of tune.lines) {
      for (const item of line.staff?.[0]?.voices?.[0] ?? []) {
        if (item.el_type === "bar") atBar = true;
        if (item.el_type !== "note") continue;
        // abcjs populates these fields on rests as well as sounding notes.
        const timed = item as typeof item & { currentTrackWholeNotes?: number; chord?: { name: string }[] };
        const start = timed.currentTrackWholeNotes;
        if (start == null || !(start >= 0 && start < duration)) continue;
        if (item.rest) rests.push({ start, end: start + item.duration, startChar: item.startChar, endChar: item.endChar });
        if (atBar && (!bars.length || start > bars[bars.length - 1].start)) {
          const bar: ScoreBar = { start };
          while (marker < markers.length && markers[marker].index! <= item.startChar) bar.section = markers[marker++][1].trim();
          bars.push(bar);
        }
        atBar = false;
        if (bars.length) bars[bars.length - 1].chord ??= timed.chord?.[0]?.name;
        if (item.rest?.type === "multimeasure" && item.rest.text) {
          for (let i = 1; i < item.rest.text; i++) bars.push({ start: start + i * item.duration / item.rest.text });
        }
      }
    }
    if (!bars.length || bars[0].start !== 0) bars.unshift({ start: 0 });
    if (!atBar || bars.length === 1) {
      for (let start = bars[bars.length - 1].start + measure; start < duration - 0.00001; start += measure) bars.push({ start });
    }
    const key = tune.getKeySignature();
    const meter = tune.getMeterFraction();
    const bpm = tune.metaText.tempo?.bpm;
    // abcjs expresses its playback tempo in the meter's beat unit, e.g.
    // dotted quarters in 6/8, even when the Q field specifies quarters.
    const beats = audio.tempo * tune.getBeatLength();
    return { key: key.root + key.acc + key.mode, meter: meter.num + "/" + meter.den, bpm,
      secondsPerWhole: bpm && beats > 0 ? 60 / beats : undefined, notes, rests, voices, bars, duration };
  } catch {
    // An incomplete model response can still be inspected as plain text.
    return null;
  }
}
