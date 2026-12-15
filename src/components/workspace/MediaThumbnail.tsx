import { MotionCanvas } from "./MotionCanvas";
import { Audio22, Image22, Video22, Warning22 } from "../ui/icons";
import { useEffect, useRef, useState } from "react";
import { readMediaFileUrl } from "../../lib/persistence";
import type { ProjectAsset } from "../../lib/project";

/* A real picture of the media, not a striped placeholder — and, from the same
 * decode, the file's real length and size.
 *
 * Project files live outside the webview's reach, so the bytes come back
 * through a Tauri command as a blob URL. That blob is the whole file — a
 * 300 MB clip is 300 MB of memory — so it is decoded ONCE, drawn into a small
 * canvas, and revoked immediately. What survives is a ~320px JPEG data URL,
 * which is what the panel actually shows.
 *
 * The same <video> that gives up the frame already knows `duration`,
 * `videoWidth`, and `videoHeight`, so measuring the asset costs nothing beyond
 * the read this component was already doing. Nothing else in Slopus has
 * decoded these files yet, so this is where an imported asset stops being
 * `durationMs: null` and becomes a number — and a clip dropped from it stops
 * being a stand-in five seconds long.
 *
 * No FFmpeg and no WebCodecs here on purpose: the <video> element already owns
 * a hardware decoder, and one still frame is all this needs. */

const THUMB_WIDTH = 320;
const DEFAULT_JPEG_QUALITY = 0.72;
/* Frame zero of a shot that fades in is a black rectangle, which reads as a
   broken thumbnail. Half a second in is past the fade and still cheap to seek. */
const POSTER_TIME_SECONDS = 0.5;

/* Switching panel tabs unmounts these, and re-decoding a folder of video every
   time would be felt. Bounded, because a data URL is small but not free. */
const POSTER_CACHE = new Map<string, string>();
const CACHE_LIMIT = 64;
/* Files the browser opened but could tell us nothing about — a stream with no
   declared duration, a container it half-understands. Without this the asset
   stays unmeasured, "unmeasured" reads as "try again", and every remount reads
   the whole file back for the same silence. */
const UNMEASURABLE = new Set<string>();

/** What the webview actually measured. A field is null when it was not
 *  measured — never a plausible stand-in. Milliseconds and pixels. */
export interface MeasuredMedia {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean | null;
}

const measuredSomething = (measured: MeasuredMedia) =>
  measured.durationMs !== null || measured.width !== null || measured.height !== null || measured.hasAudio !== null;

type AudioAwareVideo = HTMLVideoElement & {
  mozHasAudio?: boolean;
  webkitAudioDecodedByteCount?: number;
  audioTracks?: { length: number };
};

/** Browser engines expose audio-stream presence through different optional
 * properties. Unknown stays null; guessing false would hide real sound. */
const videoHasAudio = (element: HTMLVideoElement): boolean | null => {
  const video = element as AudioAwareVideo;
  if (typeof video.mozHasAudio === "boolean") return video.mozHasAudio;
  if (video.audioTracks) return video.audioTracks.length > 0;
  if (typeof video.webkitAudioDecodedByteCount === "number" && video.webkitAudioDecodedByteCount > 0) return true;
  return null;
};

/* A media element reports `duration` as NaN before metadata arrives and
   Infinity for a live or unseekable stream. Neither is a length. */
const durationMsOf = (element: HTMLMediaElement): number | null =>
  Number.isFinite(element.duration) && element.duration > 0 ? Math.round(element.duration * 1000) : null;

const pixelsOf = (value: number): number | null => (Number.isFinite(value) && value > 0 ? value : null);

function cachePoster(key: string, poster: string) {
  if (POSTER_CACHE.size >= CACHE_LIMIT) {
    const oldest = POSTER_CACHE.keys().next().value;
    if (oldest !== undefined) POSTER_CACHE.delete(oldest);
  }
  POSTER_CACHE.set(key, poster);
}

function drawPoster(source: CanvasImageSource, width: number, height: number, jpegQuality: number): string {
  if (!width || !height) throw new Error("The frame has no size.");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, THUMB_WIDTH / width);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This computer gave no 2D canvas.");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", jpegQuality);
}

const settled = (element: HTMLMediaElement, event: string) =>
  new Promise<void>((resolve, reject) => {
    element.addEventListener(event, () => resolve(), { once: true });
    element.addEventListener("error", () => reject(new Error("This file could not be decoded.")), { once: true });
  });

/* A seek that neither lands nor errors settles nothing, and the await on it
   would never return: no picture, no measurement, a spinner for the life of
   the panel. Waiting is worth a few seconds and no more. */
const SEEK_LIMIT_MS = 4_000;
const orGiveUp = (promise: Promise<void>, limitMs: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, limitMs);
    const done = () => { clearTimeout(timer); resolve(); };
    promise.then(done, done);
  });

/* Drawing is the part that can fail on its own — a computer with no 2D canvas,
   a frame the decoder will not hand over. The length and size were already read
   by then, and throwing them away over a missing picture would leave the asset
   unmeasured for a reason that has nothing to do with measuring it. */
const tryDraw = (source: CanvasImageSource, width: number, height: number, jpegQuality: number): string | null => {
  try {
    return drawPoster(source, width, height, jpegQuality);
  } catch {
    return null;
  }
};

/* Hand the file back: the decoder and the whole blob go with it. Not worth
   losing a finished measurement over, so a shell that will not release stays
   the browser's problem. */
const release = (element: HTMLMediaElement) => {
  try {
    element.removeAttribute("src");
    element.load();
  } catch {
    /* nothing to do about it */
  }
};

async function videoPoster(url: string, posterTimeSeconds: number, jpegQuality: number): Promise<{ poster: string | null; measured: MeasuredMedia }> {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.playsInline = true;
  video.src = url;
  await settled(video, "loadeddata");
  // Read the numbers before the seek: this is the one moment the whole file is
  // open, and a failed seek must not cost the measurement too.
  const measured: MeasuredMedia = {
    durationMs: durationMsOf(video),
    width: pixelsOf(video.videoWidth),
    height: pixelsOf(video.videoHeight),
    hasAudio: videoHasAudio(video),
  };
  const target = Number.isFinite(video.duration)
    ? Math.min(Math.max(0, video.duration - 0.05), Math.max(0, posterTimeSeconds))
    : 0;
  // Frame zero is a perfectly good fallback, so a seek that fails — or one that
  // simply never arrives — costs the half-second offset and nothing else.
  if (target > 0) {
    const seeked = settled(video, "seeked");
    video.currentTime = target;
    await orGiveUp(seeked, SEEK_LIMIT_MS);
  }
  const poster = tryDraw(video, video.videoWidth, video.videoHeight, jpegQuality);
  // Detach the source so the decoder and the blob are released now.
  release(video);
  return { poster, measured };
}

async function imagePoster(url: string, jpegQuality: number): Promise<{ poster: string | null; measured: MeasuredMedia }> {
  const image = new Image();
  image.src = url;
  await image.decode();
  // A still has a size and no length. Leaving durationMs null is the whole
  // point: how long a still is on screen is the cut's decision, not the file's.
  return {
    poster: tryDraw(image, image.naturalWidth, image.naturalHeight, jpegQuality),
    measured: { durationMs: null, width: pixelsOf(image.naturalWidth), height: pixelsOf(image.naturalHeight), hasAudio: false },
  };
}

/* Sound has no picture to draw, but it has the length the timeline needs, and
   `preload="metadata"` is enough to read it. */
async function measureAudio(url: string): Promise<MeasuredMedia> {
  const audio = document.createElement("audio");
  audio.preload = "metadata";
  audio.src = url;
  await settled(audio, "loadedmetadata");
  const measured: MeasuredMedia = { durationMs: durationMsOf(audio), width: null, height: null, hasAudio: true };
  release(audio);
  return measured;
}

/** Whether this asset still has something worth measuring. A still never gets
 *  a duration, so asking for one forever would re-read the file on every
 *  mount; sound never gets a size. */
const wantsMeasuring = (asset: ProjectAsset) =>
  asset.kind === "image"
    ? !asset.width || !asset.height
    : !asset.durationMs || (asset.kind === "video" && asset.hasAudio == null);

interface ThumbnailRequest {
  folderPath: string;
  asset: ProjectAsset;
  posterTimeSeconds: number;
  jpegQuality: number;
}

const mediaKey = (folder: string, asset: ProjectAsset) => `${folder}::${asset.sourcePath ?? asset.relativePath}`;
const thumbnailKey = (file: string, time: number, quality: number) => `${file}::${Math.max(0, time)}::${quality}`;

async function readThumbnail({ folderPath, asset, posterTimeSeconds, jpegQuality }: ThumbnailRequest, key: string) {
  const url = await readMediaFileUrl(folderPath, { relativePath: asset.relativePath, sourcePath: asset.sourcePath }, asset.mimeType);
  if (!url) return null;
  try {
    if (asset.kind === "audio") return { poster: null, measured: await measureAudio(url) };
    const result = asset.kind === "image" ? await imagePoster(url, jpegQuality) : await videoPoster(url, posterTimeSeconds, jpegQuality);
    if (result.poster) cachePoster(key, result.poster);
    return result;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const pendingCovers = new Map<string, ReturnType<typeof readThumbnail>>();

/** Each read holds the entire source clip. Limit startup to two at a time,
 * and let the cards pick up any pending reads if a decoder is slow. */
export async function preloadMediaPosters(requests: ThumbnailRequest[]) {
  const queue = requests.filter(({ asset }) => !asset.motion && asset.kind !== "audio");
  async function loadNext() {
    while (queue.length) {
      const request = queue.shift()!;
      const key = thumbnailKey(mediaKey(request.folderPath, request.asset), request.posterTimeSeconds, request.jpegQuality);
      if (POSTER_CACHE.has(key) || pendingCovers.has(key)) continue;
      const pending = readThumbnail(request, key);
      pendingCovers.set(key, pending);
      try {
        await pending;
      } catch {
        // A missing cover cannot prevent the project from opening.
      } finally {
        pendingCovers.delete(key);
      }
    }
  }
  await orGiveUp(Promise.all([loadNext(), loadNext()]).then(() => {}), SEEK_LIMIT_MS);
  // The mounted cards take over any reads that have not yet started.
  queue.length = 0;
}

function FileMediaThumbnail({ folderPath, asset, onMeasured, posterTimeSeconds = POSTER_TIME_SECONDS, jpegQuality = DEFAULT_JPEG_QUALITY }: {
  folderPath: string;
  asset: ProjectAsset;
  /** Called once with whatever the decode could measure, so the project can
   *  record the file's real length instead of carrying nulls. Omit it and this
   *  component only draws. */
  onMeasured?: (measured: MeasuredMedia) => void;
  /** Video time to draw. Media cards avoid fade-in black; project covers use
   *  the exact first source frame present in the edit. */
  posterTimeSeconds?: number;
  /** Project covers use a less compressed JPEG than compact media cards. */
  jpegQuality?: number;
}) {
  const fileKey = mediaKey(folderPath, asset);
  const posterKey = thumbnailKey(fileKey, posterTimeSeconds, jpegQuality);
  const [poster, setPoster] = useState<string | null>(() => POSTER_CACHE.get(posterKey) ?? null);
  const [failed, setFailed] = useState(false);
  /* Held in a ref because the parent passes a fresh closure on every render,
     and a callback in the dependency list would re-read the file each time. */
  const report = useRef(onMeasured);
  report.current = onMeasured;

  const needsPoster = asset.kind !== "audio" && !POSTER_CACHE.has(posterKey);
  const needsMeasuring = Boolean(onMeasured) && !UNMEASURABLE.has(fileKey) && wantsMeasuring(asset);
  /* One read of the file per mount, however often this effect re-runs.
     Measuring the asset changes it, and that change re-runs the effect — so
     without this, a file that gave up its numbers but no drawable frame would
     be read from disk a second time for the same missing picture. */
  const readOnce = useRef<string | null>(null);

  useEffect(() => {
    // Nothing to draw and nothing left to learn: sound has no picture, a cached
    // poster is already the answer, and a measured asset stays measured.
    if (!needsPoster && !needsMeasuring) return;
    if (readOnce.current === posterKey && !pendingCovers.has(posterKey)) return;
    readOnce.current = posterKey;
    let live = true;
    setFailed(false);
    void (async () => {
      try {
        const value = await (pendingCovers.get(posterKey) ?? readThumbnail({ folderPath, asset, posterTimeSeconds, jpegQuality }, posterKey));
        if (!value) return;
        const { poster, measured } = value;
        if (asset.kind !== "audio" && live) {
          if (poster) setPoster(poster);
          else setFailed(true);
        }
        // Only ever hand up numbers something read off the file. When the file
        // gave none, remember that rather than reading it again next mount.
        if (measuredSomething(measured)) report.current?.(measured);
        else UNMEASURABLE.add(fileKey);
      } catch {
        UNMEASURABLE.add(fileKey);
        if (live) setFailed(true);
      }
    })();
    return () => { live = false; };
  }, [posterKey, fileKey, folderPath, asset.relativePath, asset.sourcePath, asset.mimeType, asset.kind, posterTimeSeconds, jpegQuality, needsPoster, needsMeasuring]);

  if (poster) {
    return <span className="media-thumb media-thumb--poster">
      <img src={poster} alt={`Frame from ${asset.name}`} loading="lazy" />
    </span>;
  }
  /* Three states, said plainly: sound never has a picture, a file the project
     points at but cannot read is a problem worth seeing, and everything else
     is the placeholder that was always here. */
  const icon = asset.kind === "audio" ? <Audio22 />
    : failed ? <Warning22 />
      : asset.kind === "image" ? <Image22 /> : <Video22 />;
  return <span
    className="media-thumb"
    role="img"
    aria-label={failed ? `${asset.name} — preview unavailable` : asset.name}
    data-tooltip={failed ? "Couldn’t read this file" : undefined}
  >{icon}</span>;
}

export function MediaThumbnail(props: React.ComponentProps<typeof FileMediaThumbnail>) {
  return props.asset.motion ? <span className="media-thumb media-thumb--motion">
    <MotionCanvas motion={props.asset.motion} time={0} />
  </span> : <FileMediaThumbnail {...props} />;
}
