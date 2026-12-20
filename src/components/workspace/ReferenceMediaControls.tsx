import { useEffect, useState, type RefObject } from "react";
import { notifyPreviewPlayback } from "../../lib/mediaPlayback";
import { referenceTime } from "../../lib/referenceVideoTrim";
import { Slider } from "../ui";
import { Mute14Filled, Pause16, Play16, Speaker14 } from "../ui/icons";

export function ReferenceMediaControls({ media, sound = true, showSeek = true, disabled, onSeek, onError }: {
  media: RefObject<HTMLMediaElement | null>;
  sound?: boolean;
  showSeek?: boolean;
  disabled?: boolean;
  onSeek?: () => void;
  onError: (message: string) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  useEffect(() => {
    const element = media.current;
    if (!element) return;
    const sync = () => {
      setPlaying(!element.paused && !element.ended);
      setPosition(element.currentTime);
      setDuration(Number.isFinite(element.duration) ? element.duration : 0);
      setVolume(element.muted ? 0 : element.volume);
    };
    const events = ["play", "pause", "ended", "loadedmetadata", "durationchange", "timeupdate", "seeking", "volumechange"];
    sync();
    events.forEach(event => element.addEventListener(event, sync));
    element.addEventListener("play", notifyPreviewPlayback);
    return () => {
      events.forEach(event => element.removeEventListener(event, sync));
      element.removeEventListener("play", notifyPreviewPlayback);
      if (!element.paused) element.pause();
    };
  }, [media]);
  function toggle() {
    const element = media.current;
    if (!element) return;
    if (!element.paused) element.pause();
    else void element.play().catch(reason => {
      if (reason.name !== "AbortError") onError(String(reason));
    });
  }
  return <div className="reference-player" role="group" aria-label="Reference playback">
    {showSeek && <Slider aria-label="Playback position" min={0} max={duration || 1} step={0.01} value={position}
      disabled={disabled || !duration} onChange={value => {
        if (!media.current) return;
        onSeek?.();
        media.current.currentTime = value;
        setPosition(value);
      }} />}
    <div className="reference-player__controls">
      <button type="button" className="primary-button" disabled={disabled} onClick={toggle}
        aria-label={playing ? "Pause preview" : "Play preview"}>{playing ? <Pause16 /> : <Play16 />}</button>
      <span>{referenceTime(position)} / {referenceTime(duration)}</span>
      {sound && <>
        <button type="button" className="icon-button" aria-label={volume ? "Mute preview" : "Unmute preview"}
          onClick={() => {
            const element = media.current;
            if (!element) return;
            if (!element.volume) element.volume = 1;
            element.muted = Boolean(volume);
          }}>{volume ? <Speaker14 /> : <Mute14Filled />}</button>
        <Slider aria-label="Preview volume" min={0} max={1} step={0.01} value={volume} onChange={value => {
          if (!media.current) return;
          media.current.muted = false;
          media.current.volume = value;
        }} />
      </>}
    </div>
  </div>;
}
