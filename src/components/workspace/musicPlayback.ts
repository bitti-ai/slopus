import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { MusicScore } from "../../lib/musicScore";

export type MusicAudio = RefObject<HTMLAudioElement | null>;

// Chromium truncates seeks to whole microseconds. A seek to a bar line can
// therefore read back just before the new bar, even after seeking finishes.
const clockStepSeconds = 1e-6;

// Keep the low-frequency time display and seek inputs local to the controls.
// Updating MusicView here would also rebuild the library and inspector.
export function useAudioPosition(audio: MusicAudio) {
  const [position, setPosition] = useState(0);
  useEffect(() => {
    const media = audio.current;
    if (!media) return;
    const update = () => setPosition(media.currentTime);
    const events = ["timeupdate", "seeking", "emptied", "pause"];
    events.forEach(event => media.addEventListener(event, update));
    update();
    return () => events.forEach(event => media.removeEventListener(event, update));
  }, [audio]);
  return position;
}

// Let the compositor move both cursors between media events. Re-anchor on
// discontinuities, but ignore normal jitter in the browser's audio clock.
export function usePlayhead(audio: MusicAudio, playing: boolean, start: number, end: number) {
  const cursor = useRef<HTMLElement | null>(null);
  const clip = useRef<HTMLDivElement>(null);
  const tint = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const media = audio.current;
    if (!media || !cursor.current || !(end > start)) return;
    const duration = (end - start) * 1000;
    const animations: Animation[] = [];
    function slide(element: Element | null, from: number, to: number) {
      if (!element?.animate) return;
      animations.push(element.animate(
        [from, to].map(x => ({ transform: "translate3d(" + x + "%,0,0)" })),
        { duration, fill: "both" }
      ));
    }
    slide(cursor.current, 0, 100);
    // Opposite translations reveal a stationary, pre-painted waveform.
    slide(clip.current, -100, 0);
    slide(tint.current, 100, 0);

    const sync = (event?: Event) => {
      const time = media.ended && Number.isFinite(media.duration) ? media.duration : media.currentTime;
      const elapsed = (time - start) * 1000;
      const run = playing && !media.paused && !media.seeking && !media.ended &&
        media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && event?.type !== "waiting";
      if (event?.type === "timeupdate" && run && animations[0]?.playState === "running") {
        // Audio output can take a few frames to start. Ease out small offsets
        // without snapping the cursor back on a subsequent timeupdate.
        const driftMs = elapsed - Number(animations[0].currentTime);
        if (Math.abs(driftMs) < 150) {
          const correction = Math.abs(driftMs) < 16 ? 0 : Math.max(-0.08, Math.min(0.08, driftMs / 600));
          const rate = media.playbackRate + correction;
          for (const animation of animations) {
            if (Math.abs(animation.playbackRate - rate) > 0.01) animation.updatePlaybackRate(rate);
          }
          return;
        }
      }
      for (const animation of animations) {
        animation.playbackRate = media.playbackRate;
        animation.currentTime = Math.max(0, Math.min(duration, elapsed));
        if (run && elapsed >= -clockStepSeconds * 1000 && elapsed < duration) animation.play();
        else animation.pause();
      }
    };
    const events = ["playing", "pause", "waiting", "seeking", "seeked", "ratechange", "timeupdate", "ended"];
    events.forEach(event => media.addEventListener(event, sync));
    sync();
    return () => {
      events.forEach(event => media.removeEventListener(event, sync));
      animations.forEach(animation => animation.cancel());
    };
  }, [audio, playing, start, end]);
  return { cursor, clip, tint };
}

// Every position between two score events has identical notes and labels.
// Publish just the boundary, even when the audio clock advances every frame.
export function useScoreCursor(score: MusicScore | null | undefined, seconds: number, audio: MusicAudio, playing: boolean) {
  const boundaries = useMemo(() => {
    if (!score) return [];
    const points = new Set([0, score.duration]);
    for (const bar of score.bars) points.add(bar.start);
    for (const list of [score.notes, score.rests]) {
      for (const note of list) { points.add(note.start); points.add(note.end); }
    }
    return [...points].sort((a, b) => a - b);
  }, [score]);
  const [cursor, setCursor] = useState(0);
  const update = useMemo(() => {
    let index = -1;
    return () => {
      const media = audio.current;
      if (!media || !score || !boundaries.length) return;
      // Avoid rounding back into the last note when converting from seconds.
      const time = media.ended || media.currentTime >= media.duration
        ? score.duration : (media.currentTime + clockStepSeconds) / seconds;
      if (index >= 0 && time >= boundaries[index] && time < (boundaries[index + 1] ?? Infinity)) return;
      let low = 0, high = boundaries.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (boundaries[mid] <= time) low = mid;
        else high = mid;
      }
      index = low;
      setCursor(boundaries[index]);
    };
  }, [audio, boundaries, score, seconds]);
  useLayoutEffect(() => {
    const media = audio.current;
    if (!media || !boundaries.length) return;
    let frame: number;
    const tick = () => { update(); frame = requestAnimationFrame(tick); };
    if (playing) tick();
    else update();
    media.addEventListener("timeupdate", update);
    media.addEventListener("seeking", update);
    media.addEventListener("seeked", update);
    media.addEventListener("ended", update);
    return () => {
      if (playing) cancelAnimationFrame(frame);
      media.removeEventListener("timeupdate", update);
      media.removeEventListener("seeking", update);
      media.removeEventListener("seeked", update);
      media.removeEventListener("ended", update);
    };
  }, [audio, boundaries, playing, update]);
  return [cursor, update] as const;
}
