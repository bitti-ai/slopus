import { ReferenceMediaControls } from "./ReferenceMediaControls";
import { useEffect, useRef, useState } from "react";
import { videoHasAudio } from "../../lib/lipsync";
import { readMediaFileUrl } from "../../lib/persistence";
import type { ProjectAsset, ProjectReference } from "../../lib/project";
import { referenceTime } from "../../lib/referenceVideoTrim";
import { isWorkActive, type WorkItem } from "../../lib/workQueue";
import { InfoBar, PropSection } from "../ui";
import { Sparkle16, Stop14 } from "../ui/icons";

export function LipsyncAction({ reference, folderPath, assets, work, onGenerate, onCancel, onCreated, audioTracks }: {
  reference: ProjectReference;
  folderPath: string;
  assets: ProjectAsset[];
  work: readonly WorkItem[];
  onGenerate: (id: string) => string;
  onCancel?: (id: string) => void;
  onCreated: (id: string) => void;
  audioTracks: Map<string, boolean>;
}) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<string>();
  const active = work.find(item => item.sceneId === reference.id && isWorkActive(item));
  const result = pending ? work.find(item => item.id === pending) : undefined;
  const path = reference.sourcePath || reference.relativePath!;
  const [hasAudio, setHasAudio] = useState(() => reference.kind === "audio" || (audioTracks.get(path) ??
    assets.find(asset => (asset.kind === "video" || asset.kind === "generated") && (reference.sourcePath ? asset.sourcePath === reference.sourcePath : asset.relativePath === reference.relativePath))?.hasAudio));
  useEffect(() => {
    if (hasAudio != null) return;
    let disposed = false;
    void videoHasAudio(folderPath, reference).then(found => {
      if (!disposed) { audioTracks.set(path, found); setHasAudio(found); }
    }).catch(() => { if (!disposed) setHasAudio(false); });
    return () => { disposed = true; };
  }, [folderPath, path, hasAudio]);
  useEffect(() => {
    if (result?.status === "completed" || result?.needsSave) onCreated(result.id);
  }, [result?.status, result?.needsSave]);
  if (!hasAudio && !active) return null;
  const message = error || result?.error;
  return <div className="inspector-actions">
    {message && <InfoBar severity="error" title="Couldn’t generate Lipsync" message={message} onClose={() => { setError(undefined); setPending(undefined); }} />}
    {active ? <button type="button" className="primary-button" disabled={active.cancelling || active.status === "encoding"}
      onClick={() => onCancel?.(active.id)}><Stop14 aria-hidden="true" />{active.cancelling ? "Cancelling…" : "Cancel"}</button> :
      <button type="button" className="primary-button image-generate-button"
        data-tooltip={reference.video ? "Generate Lipsync from the selected video clip" : "Generate Lipsync from the entire audio file"}
        onClick={() => {
          setError(undefined); setPending(undefined);
          try { setPending(onGenerate(reference.id)); }
          catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
        }}><Sparkle16 aria-hidden="true" />Generate Lipsync</button>}
  </div>;
}

export function LipsyncPreview({ reference, folderPath }: { reference: ProjectReference; folderPath: string }) {
  const data = reference.lipsync!;
  const player = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [position, setPosition] = useState(-1);
  useEffect(() => {
    let owned: string | null = null;
    let disposed = false;
    void readMediaFileUrl(folderPath, reference, "audio/wav").then(value => {
      if (!value) { if (!disposed) setError("The vocal track is unavailable."); return; }
      if (disposed) URL.revokeObjectURL(value);
      else { owned = value; setUrl(value); }
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; if (owned) URL.revokeObjectURL(owned); };
  }, [folderPath, reference.relativePath]);
  return <>
    <PropSection title="Vocal track" persistKey="references.vocals" summary={referenceTime(data.durationSeconds)}>
      {error && <InfoBar severity="error" title="Couldn’t play vocals" message={error} />}
      <audio ref={player} src={url} preload="metadata" aria-label="Vocal track"
        onTimeUpdate={event => setPosition(event.currentTarget.currentTime)} onEnded={() => setPosition(-1)} />
      {url && <ReferenceMediaControls media={player} onError={setError} />}
    </PropSection>
    <PropSection title="Transcript" persistKey="references.transcript" summary={data.language.toUpperCase()}>
      <div className="lipsync-cues" aria-label="Timed words">
        {data.cues.map(({ startSeconds, endSeconds, text }, index) =>
          <button type="button" key={index} disabled={!url}
            aria-current={position >= startSeconds && position < endSeconds ? "true" : undefined}
            onClick={() => {
              if (!player.current) return;
              player.current.currentTime = startSeconds;
              setPosition(startSeconds);
              void player.current.play().catch(reason => setError(String(reason)));
            }}>
            <span>{referenceTime(startSeconds)} – {referenceTime(endSeconds)}</span>{text}
          </button>)}
      </div>
    </PropSection>
  </>;
}
