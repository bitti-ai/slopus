import { invoke } from "@tauri-apps/api/core";

// Keep provenance separate from downloadedPath. Templates can use the normal
// source/VRAM/worker logic, but removing a link must never delete a user's file.
const KEY = "slopus.discovered-weights.v1";
type Links = Record<string, string>;

export function weightLinks(): Links {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return Object.fromEntries(Object.entries(saved).filter(([, path]) => typeof path === "string" && path)) as Links;
  } catch { return {}; }
}

export function linkWeights(matches: Links) {
  localStorage.setItem(KEY, JSON.stringify({ ...weightLinks(), ...matches }));
}

export async function findAvailableWeights(urls: string[]): Promise<Links> {
  const links = weightLinks();
  const paths = [...new Set(urls.map((url) => links[url]).filter(Boolean))];
  const [cached, exists] = await Promise.all([
    invoke<Links>("find_downloaded_weights", { urls }),
    paths.length ? invoke<Record<string, boolean>>("check_weight_files", { paths }) : undefined,
  ]);
  const found = { ...cached };
  for (const url of urls) {
    if (!found[url] && exists?.[links[url]]) found[url] = links[url];
  }
  return found;
}

export async function removeOrUnlinkWeights(paths: string[]) {
  const linked = new Set(Object.values(weightLinks()));
  await invoke("remove_downloaded_weights", { paths: paths.filter((path) => !linked.has(path)) });
  if (paths.some((path) => linked.has(path))) {
    const links = weightLinks();
    for (const [url, path] of Object.entries(links)) if (paths.includes(path)) delete links[url];
    localStorage.setItem(KEY, JSON.stringify(links));
  }
}
