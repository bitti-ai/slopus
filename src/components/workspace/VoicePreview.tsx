import { useEffect, useRef, useState } from "react";
import { notifyPreviewPlayback, PREVIEW_PLAYBACK_STARTED } from "../../lib/mediaPlayback";
import type { ProjectReference } from "../../lib/project";
import { voicePcm } from "../../lib/speech";
import { Play16, Stop14 } from "../ui/icons";

/** Audition the exact trimmed, downmixed clip the generator will receive. */
export function VoicePreview({ folderPath, reference, h3, name }: {
  folderPath: string; reference: ProjectReference; h3: boolean; name: string;
}) {
  const active = useRef<AbortController | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  function stop() {
    active.current?.abort();
    active.current = null;
    setPlaying(false);
  }
  useEffect(() => {
    window.addEventListener(PREVIEW_PLAYBACK_STARTED, stop);
    return () => {
      window.removeEventListener(PREVIEW_PLAYBACK_STARTED, stop);
      active.current?.abort();
    };
  }, []);
  async function toggle() {
    if (active.current) return stop();
    notifyPreviewPlayback();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError("");
    setPlaying(true);
    try {
      const context = new AudioContext();
      signal.addEventListener("abort", () => { void context.close(); }, { once: true });
      const samples = await voicePcm(folderPath, reference, signal, h3);
      if (signal.aborted) return;
      const buffer = context.createBuffer(1, samples.length, h3 ? 32000 : 44100);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => { if (!signal.aborted) stop(); };
      source.start();
    } catch (reason) {
      if (!signal.aborted) {
        stop();
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    }
  }
  return <>
    <button className="icon-button" type="button" aria-label={`${playing ? "Stop" : "Play"} ${name} reference`}
      title={playing ? "Stop" : "Play voice reference"} onClick={() => void toggle()}>{playing ? <Stop14 /> : <Play16 />}</button>
    {error && <span className="dialogue-warning" role="alert">{error}</span>}
  </>;
}
