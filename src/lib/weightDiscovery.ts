import { Channel, invoke } from "@tauri-apps/api/core";
import { loadLoras } from "./loras";
import { loadGeneratorTemplateSettings } from "./settings";
import { OTHER_WEIGHT_TEMPLATES } from "./upscalers";
import { refreshAfterDiscovery } from "./weightDownloads";
import { findAvailableWeights, linkWeights } from "./weightLinks";

interface Scan {
  indexing: boolean;
  folders: number;
  files: number;
  verifying: boolean;
  matches: Record<string, string>;
  cancelled: boolean;
}

interface SearchJob {
  indexing: boolean;
  status: "running" | "completed" | "cancelled" | "failed";
  cancelling: boolean;
  folders: number;
  files: number;
  found: number;
  verifying: boolean;
  error?: string;
}

const COMPLETED_KEY = "slopus.weight-discovery-completed.v1";
let job: SearchJob | null = null;
const listeners = new Set<() => void>();
export const subscribeWeightDiscovery = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const getWeightDiscovery = () => job;
export const weightDiscoveryActive = () => job?.status === "running";
function publish(next: SearchJob | null) {
  job = next;
  listeners.forEach((listener) => listener());
}
export function clearWeightDiscovery() {
  if (!weightDiscoveryActive()) publish(null);
}

function templateUrls() {
  const { templates, h3Components } = loadGeneratorTemplateSettings();
  const urls = new Set<string>();
  for (const template of templates) {
    for (const sources of Object.values(template.sources ?? {})) {
      for (const source of sources) urls.add(source.url);
    }
    for (const file of template.additionalSafetensors ?? []) urls.add(file.url);
  }
  for (const entry of h3Components?.templates ?? []) {
    for (const source of entry.sources) urls.add(source.url);
  }
  for (const lora of loadLoras()) if (lora.url) urls.add(lora.url);
  for (const template of OTHER_WEIGHT_TEMPLATES) for (const file of template.files) urls.add(file.url);
  return [...urls];
}

export async function cancelWeightDiscovery() {
  if (job?.status !== "running" || job.cancelling) return;
  publish({ ...job, cancelling: true });
  try {
    await invoke("cancel_weight_discovery");
  } catch (reason) {
    if (job.status === "running") publish({ ...job, cancelling: false, error: String(reason) });
  }
}

/** Only a completed search suppresses the next startup scan, even after a manual rerun. */
export async function startWeightDiscovery(trigger: "startup" | "manual" = "startup") {
  if (weightDiscoveryActive()) return;
  const initial: SearchJob = { status: "running", folders: 0, files: 0, indexing: false, verifying: false, found: 0, cancelling: false };
  try {
    if (trigger === "startup" && localStorage.getItem(COMPLETED_KEY) === "true") return;
    // Clear the previous success before starting so cancellation, failure or
    // closing Slopus mid-search leaves the next launch eligible to retry.
    localStorage.removeItem(COMPLETED_KEY);
    publish(initial);
    const all = templateUrls();
    const available = await findAvailableWeights(all);
    const urls = all.filter((url) => !available[url]);
    const seen = new Set<string>();
    let refreshError: string | undefined;
    let refresh = Promise.resolve();
    const update = (scan: Scan) => {
      if (!job || job.status !== "running") return;
      // The channel reports cumulative results. Only apply new matches so
      // a removal during a long scan stays removed.
      const additions = Object.entries(scan.matches).filter(([url]) => !seen.has(url));
      if (additions.length) {
        for (const [url] of additions) seen.add(url);
        refresh = refresh.then(async () => {
          linkWeights(Object.fromEntries(additions));
          await refreshAfterDiscovery();
        }).catch((reason) => { refreshError = String(reason); });
      }
      publish({ ...job, folders: scan.folders, files: scan.files, indexing: scan.indexing, verifying: scan.verifying,
        found: new Set(Object.values(scan.matches)).size });
    };
    if (urls.length && !job!.cancelling) {
      const progress = new Channel<Scan>();
      progress.onmessage = update;
      const result = await invoke<Scan>("discover_weights", { urls, progress });
      progress.onmessage = () => {};
      update(result);
      if (result.cancelled) publish({ ...job!, cancelling: true });
    }
    await refresh;
    if (refreshError) throw new Error(refreshError);
    if (!seen.size && !job!.cancelling) await refreshAfterDiscovery();
    if (!job!.cancelling) localStorage.setItem(COMPLETED_KEY, "true");
    publish({ ...job!, status: job!.cancelling ? "cancelled" : "completed", cancelling: false });
  } catch (reason) {
    publish({ ...(job ?? initial), status: "failed", error: String(reason), cancelling: false });
  }
}
