import { useState } from "react";
import { Add16, Delete16 } from "./ui/icons";
import { isDownloadUrl, type WeightSource } from "../lib/settings";
import { ComboBox, Expander, InfoBar } from "./ui";
import { fileQuantization, QUANTIZATIONS, type Quantization } from "../lib/quantization";

export function WeightSourcesEditor({ label, sources, disabled, onChange, tokenizer }: {
  label: string; sources: WeightSource[]; disabled: boolean; onChange: (sources: WeightSource[]) => void; tokenizer?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const update = (index: number, patch: Partial<WeightSource>) => onChange(sources.map((source, i) => i === index ? { ...source, ...patch } : source));
  return <Expander className="weight-sources" header={`Download variants${sources.length > 0 ? ` (${sources.length})` : ""}`}
    description="Auto chooses the highest VRAM tier that fits. A quantization choice limits the eligible files.">
    <p className="settings-caption">If no variant fits the detected VRAM, downloading asks for confirmation. Zero leaves a variant unrestricted.</p>
    <p className="settings-caption">GPU model matches part of the device name, such as “RTX 5090”. Leave it blank for any GPU.</p>
    {sources.map((source, index) => <div className="weight-source" key={`${index}-${source.url}`}>
      <label>Download URL{source.manualOnly && " (manual selection only)"}<input className="text-field" aria-label={`${label} variant ${index + 1} URL`} defaultValue={source.url} disabled={disabled} onBlur={(event) => {
        const value = event.target.value.trim();
        if (!isDownloadUrl(value)) { setError("Enter an HTTP or HTTPS download URL."); return; }
        setError(null);
        if (value !== source.url) update(index, { url: value, downloadedPath: undefined, quantization: undefined, manualOnly: undefined });
      }} /></label>
      {!tokenizer && <label>Quantization<ComboBox<Quantization | "auto"> aria-label={`${label} variant ${index + 1} quantization`}
        value={source.quantization ?? "auto"} disabled={disabled}
        options={[{ value: "auto", label: `Auto${fileQuantization(source.url) ? " · " + fileQuantization(source.url) : ""}`, description: "Detect from filename" },
          ...QUANTIZATIONS.map((type) => ({ value: type, label: type }))]}
        onChange={(choice) => update(index, { quantization: choice === "auto" ? undefined : choice })} /></label>}
      <label>GPU model<input className="text-field" aria-label={`${label} variant ${index + 1} GPU model`} defaultValue={source.gpuModel} placeholder="Any GPU" disabled={disabled} onBlur={(event) => update(index, { gpuModel: event.target.value })} /></label>
      <label>Minimum VRAM (GB)<input className="text-field" aria-label={`${label} variant ${index + 1} minimum VRAM`} type="number" min={0} step={1} value={source.minVramGb} disabled={disabled} onChange={(event) => update(index, { minVramGb: Math.max(0, Number(event.target.value) || 0) })} /></label>
      <button type="button" className="icon-button" disabled={disabled} onClick={() => onChange(sources.filter((_, i) => i !== index))} aria-label={`Remove ${label} variant ${index + 1}`} data-tooltip="Remove variant"><Delete16 /></button>
    </div>)}
    <div className="weight-source-add">
      <input className="text-field" aria-label={`Add ${label} download URL`} value={url} disabled={disabled} placeholder="https://…" onChange={(event) => setUrl(event.target.value)} />
      <button type="button" className="secondary-button" disabled={disabled || !isDownloadUrl(url) || sources.some((source) => source.url === url.trim())} onClick={() => {
        onChange([...sources, { url: url.trim(), gpuModel: "", minVramGb: 0 }]); setUrl("");
      }}><Add16 /> Add URL</button>
    </div>
    {error && <InfoBar severity="error" message={error} onClose={() => setError(null)} />}
  </Expander>;
}
