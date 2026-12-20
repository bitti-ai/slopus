import { fileQuantization, matchingSources, sourceQuantization, type Quantization } from "../lib/quantization";
import { isDownloadUrl, type WeightGpu, type WeightSource } from "../lib/settings";
import { chooseDownloadSource } from "../lib/weightDownloads";
import { ComboBox } from "./ui";

export function WeightQuantization({ label, path, sources, autoSources = sources, devices, value, disabled, onChange }: {
  label: string; path: string; sources: WeightSource[]; devices: WeightGpu[]; value?: Quantization;
  autoSources?: WeightSource[]; disabled: boolean; onChange: (choice?: Quantization) => void;
}) {
  const types = [...new Set(sources.map(sourceQuantization).filter((type) => type !== undefined))];
  const local = path && !isDownloadUrl(path);
  const active = local ? sources.find((source) => source.downloadedPath === path) : chooseDownloadSource(autoSources, devices);
  const current = active ? sourceQuantization(active) : fileQuantization(path);
  const name = `${label} quantization`;
  if (!value && (types.length === 0 || types.length === 1 && sources.every((source) => sourceQuantization(source) === current))) {
    return current ? <span className="weight-precision" aria-label={name} data-tooltip={name}>{current}</span> : null;
  }
  const auto = !value && local && !active ? "Local" : "Auto";
  return <ComboBox<Quantization | "auto"> aria-label={name} data-tooltip={name} disabled={disabled}
    value={value ?? "auto"} onChange={(choice) => onChange(choice === "auto" ? undefined : choice)}
    options={[
      { value: "auto", label: !value && current ? `${auto} · ${current}` : auto, description: "Choose by GPU and VRAM" },
      ...types.map((type) => {
        const variants = matchingSources(sources, type);
        const source = chooseDownloadSource(variants, devices) ?? variants[0];
        const status = source.downloadedPath ? "Downloaded" : "Download";
        const memory = source.minVramGb ? ` · ${source.minVramGb} GB VRAM` : "";
        return { value: type, label: type, description: status + memory };
      }),
    ]} />;
}
