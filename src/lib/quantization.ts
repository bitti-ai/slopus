import type { EnginePathId, GeneratorTemplate, WeightSource } from "./settings";

export const QUANTIZATIONS = ["FP32", "BF16", "FP16", "FP8", "NVFP4", "FP4", "INT8", "INT4", "W6A8", "W4A8"] as const;
export type Quantization = typeof QUANTIZATIONS[number];
export type QuantizationChoices = Partial<Record<EnginePathId, Quantization>>;

export function isQuantization(value: unknown): value is Quantization {
  return QUANTIZATIONS.some((type) => type === value);
}

// Repository names sometimes describe a different format than the file itself.
export function fileQuantization(path: string): Quantization | undefined {
  const file = path.split(/[?#]/, 1)[0].split(/[\\/]/).at(-1) ?? "";
  for (const token of file.toUpperCase().split(/[^A-Z0-9]+/)) {
    if (token === "FP8EXPERTS" || token === "MXFP8" || token === "FP8SCALED") return "FP8";
    if (isQuantization(token)) return token;
  }
}

export const sourceQuantization = (source: WeightSource) => source.quantization ?? fileQuantization(source.url);

export function matchingSources(sources: WeightSource[] = [], type?: Quantization) {
  if (type) {
    // Once explicitly selected, these files compete equally with user-added
    // sources of the same type in the downstream GPU and VRAM checks.
    return sources.filter((source) => sourceQuantization(source) === type)
      .map((source) => source.manualOnly ? { ...source, manualOnly: false } : source);
  }
  // If the user removed every Auto variant, keep the remaining files usable.
  if (!sources.some((source) => source.manualOnly)) return sources;
  const automatic = sources.filter((source) => !source.manualOnly);
  return automatic.length ? automatic : sources;
}

/** Reconcile saved choices with edits to download variants and shared components.
 * Keep every source so switching back can reuse a previous download. */
export function resolveQuantization(template: GeneratorTemplate): GeneratorTemplate {
  if (!template.quantization) return template;
  const paths = { ...template.paths };
  const choices: QuantizationChoices = {};
  for (const field of ["transformer", "textEncoder", "videoVae", "audioVae"] as const) {
    const type = template.quantization[field];
    if (!isQuantization(type)) continue;
    const variants = matchingSources(template.sources?.[field], type);
    if (!variants.length) continue;
    choices[field] = type;
    const current = variants.find((source) => source.downloadedPath === paths[field] || source.url === paths[field]);
    const source = current ?? variants[0];
    paths[field] = source.downloadedPath || source.url;
  }
  const { quantization: _old, ...rest } = template;
  return Object.keys(choices).length ? { ...rest, paths, quantization: choices } : rest;
}
