import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { OTHER_WEIGHT_TEMPLATES, localOtherWeightPaths, otherWeightPaths, refreshOtherWeights, saveLocalOtherWeightPaths, subscribeOtherWeights } from "../lib/upscalers";
import { chooseEnginePath } from "../lib/runtime";
import { cancelQueuedWeightDownload, cancelWeightDownload, downloadOtherWeights, getQueuedWeightDownloads, getWeightDownloadState, subscribeWeightDownloads, weightDownloadProgress } from "../lib/weightDownloads";
import { ContentDialog, InfoBar, ProgressBar, SettingsGroup } from "./ui";
import { OpenableCard } from "./OpenableCard";
import { Audio16, Image20 } from "./ui/icons";
import "../styles/loras.css";

export function OtherWeightsSettings({ desktop }: { desktop: boolean }) {
  const [, refresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => subscribeOtherWeights(() => refresh((value) => value + 1)), []);
  useEffect(() => { void refreshOtherWeights().catch((reason) => setError(String(reason))); }, []);
  const paths = otherWeightPaths();
  const local = localOtherWeightPaths();
  const download = useSyncExternalStore(subscribeWeightDownloads, getWeightDownloadState);
  const queued = useSyncExternalStore(subscribeWeightDownloads, getQueuedWeightDownloads);
  return <SettingsGroup heading="Other weights">
    <div className="settings-card-list" role="list" aria-label="Other weights">
    {OTHER_WEIGHT_TEMPLATES.map((template) => {
      const ready = template.files.every((file) => paths[file.url]);
      const active = download?.active && download.otherWeightId === template.id;
      const waiting = queued.find((item) => item.otherWeightId === template.id);
      const label = waiting || active ? "Cancel" : !ready ? "Download"
        : template.files.some((file) => local[file.url]) ? "Available" : "Downloaded";
      return <OpenableCard key={template.id} icon={["sheetsage2", "htdemucs", "whisper"].includes(template.id) ? <Audio16 /> : <Image20 />} header={template.name}
        openLabel={`Edit ${template.name} weights`} onOpen={() => setEditing(template.id)}
        description={waiting ? "Queued for download" : active ? `Downloading ${download.currentFile ?? template.name}`
          : template.id === "htdemucs" ? "Isolate vocals for Lipsync references."
          : template.id === "whisper" ? "Transcribe Lipsync vocals with word timestamps."
          : template.id === "sheetsage2" ? "Transcribe imported songs to ABC locally. Includes four Refined models for noncommercial use (CC BY-NC 4.0)."
          : ready ? template.id === "taeh3" ? "Preview VAE available" : template.id === "latent-upscale" ? "Ready for scene generation" : "Ready for image and video export" : template.files.map((file) => file.name).join(" · ")}
        progress={active && <ProgressBar className="settings-progress" value={weightDownloadProgress(download)} aria-label={`Downloading ${template.name} weights`} />}
        actions={<button type="button" className="secondary-button settings-weight-action" disabled={!waiting && !active && (!desktop || ready)}
          onClick={() => {
            if (waiting) cancelQueuedWeightDownload(waiting.templateId);
            else if (active) void cancelWeightDownload().catch((reason) => setError(String(reason)));
            else void downloadOtherWeights(template.id);
          }}>{label}</button>} />;
    })}
    </div>
    {(error || (download?.otherWeightId && download.error)) && <InfoBar severity="error" title="Couldn’t download weights" message={error ?? download!.error!} />}
    {editing && <OtherWeightEditor key={editing} template={OTHER_WEIGHT_TEMPLATES.find((item) => item.id === editing)!} desktop={desktop}
      busy={Boolean(download?.active && download.otherWeightId === editing) || queued.some((item) => item.otherWeightId === editing)} onDone={() => setEditing(null)} />}
  </SettingsGroup>;
}

function OtherWeightEditor({ template, desktop, busy, onDone }: {
  template: typeof OTHER_WEIGHT_TEMPLATES[number]; desktop: boolean; busy: boolean; onDone: () => void;
}) {
  const [paths, setPaths] = useState(localOtherWeightPaths);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const browse = async (file: typeof template.files[number]) => {
    try {
      const picked = await chooseEnginePath({ id: "transformer", label: file.name, hint: "", directory: false, extensions: ["safetensors"], required: false });
      if (picked) setPaths((current) => ({ ...current, [file.url]: picked }));
    } catch (reason) { setError(String(reason)); }
  };
  const save = async () => {
    const selected = Object.fromEntries(template.files.map((file) => [file.url, (paths[file.url] ?? "").trim()]));
    const files = Object.values(selected).filter(Boolean);
    if (files.some((path) => !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) || path.includes("\0"))) {
      setError("Choose local weight files using their absolute paths."); return;
    }
    try {
      setSaving(true); setError(null);
      if (desktop && files.length) {
        const exists = await invoke<Record<string, boolean>>("check_weight_files", { paths: files });
        const missing = files.find((path) => !exists?.[path]);
        if (missing) throw new Error(`Weight file not found: ${missing}`);
      }
      saveLocalOtherWeightPaths(selected);
      onDone();
    } catch (reason) { setError(String(reason)); }
    finally { setSaving(false); }
  };
  return <ContentDialog title={`${template.name} weights`} width={560} primaryText="Save" onPrimary={() => void save()}
    primaryDisabled={saving || busy} closeText="Cancel" onClose={onDone} defaultButton="primary" disableEscape={saving}>
    <fieldset className="lora-manual" disabled={saving || busy}>
      <p>Choose local files, or leave paths empty to use downloaded weights.</p>
      {template.files.map((file) => <label key={file.id}>{file.name}<span className="lora-manual__path">
        <input className="text-field" aria-label={`${file.name} path`} value={paths[file.url] ?? ""} spellCheck={false}
          onChange={(event) => setPaths({ ...paths, [file.url]: event.target.value })} placeholder="Absolute path to a .safetensors file" />
        <button className="secondary-button" type="button" disabled={!desktop} aria-label={`Browse for ${file.name}`} onClick={() => void browse(file)}>Browse…</button>
      </span></label>)}
      {template.id === "latent-upscale" && <p>Upscale saved scene Takes from the Generate menu. Workers receive local files or download the standard weights.</p>}
      {template.id === "taeh3" && <p>A lightweight MiniMax H3 VAE for playable previews during generation. Enable Generation previews in Settings. Final videos use the Video VAE selected in the generator.</p>}
      {template.id === "imagesr" && <p>ImageSR restores each frame independently. Use the Kandinsky ImageSR 2.0 INT8 model and the FLUX.1 VAE. Workers download any weights without a local path.</p>}
      {template.id === "seedvr2" && <p>SeedVR2 runs locally or on the selected worker. Workers receive local files and download any weights without a local path.</p>}
      {error && <InfoBar severity="error" message={error} />}
    </fieldset>
  </ContentDialog>;
}
