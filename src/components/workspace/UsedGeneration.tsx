import { PropRow } from "../ui";
import { Copy16, Reset16 } from "../ui/icons";

export function UsedSeed({ id, seed, onError }: { id: string; seed?: number; onError: (message: string) => void }) {
  return <PropRow label="Used seed" htmlFor={id}>
    <input id={id} className="text-field" readOnly value={seed ?? "Not recorded"} />
    <button type="button" className="icon-button" aria-label="Copy used seed" data-tooltip="Copy used seed" disabled={seed === undefined} onClick={async () => {
      try { await navigator.clipboard.writeText(String(seed)); }
      catch { onError("Could not copy the seed. Select and copy it from the field."); }
    }}><Copy16 aria-hidden="true" /></button>
  </PropRow>;
}

export function UsedGenerator({ id, name, onUse, kind = "generator" }: {
  id: string; name?: string; onUse?: () => void; kind?: "generator" | "composer" | "renderer";
}) {
  const action = `Use this ${kind}`;
  return <PropRow label={`Used ${kind}`} htmlFor={id}>
    <input id={id} className="text-field" readOnly value={name ?? "Not recorded"} title={name} />
    <button type="button" className="icon-button" aria-label={action} disabled={!onUse}
      data-tooltip={onUse ? action : `${kind[0].toUpperCase()}${kind.slice(1)} unavailable`} onClick={onUse}><Reset16 aria-hidden="true" /></button>
  </PropRow>;
}
