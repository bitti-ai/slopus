import { useEffect, useState } from "react";
import { masterSong, masteringTemplates, type MasteringTemplate } from "../../lib/mastering";
import { isTauri } from "../../lib/persistence";

interface Preview {
  source: string;
  template: string;
  blob: Blob;
  url: string;
}

export function useSongMastering(folderPath: string, source: string | null) {
  const [templates, setTemplates] = useState<MasteringTemplate[]>([]);
  const [templateError, setTemplateError] = useState<string>();
  const [template, setTemplate] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [failure, setFailure] = useState<string>();
  const ready = preview?.source === source && preview.template === template ? preview : undefined;

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    void masteringTemplates().then((items) => {
      if (!disposed) setTemplates(items);
    }).catch((reason) => { if (!disposed) setTemplateError(String(reason)); });
    return () => { disposed = true; };
  }, []);

  // Keep the finished master for instant comparisons until the song or preset changes.
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  useEffect(() => {
    setFailure(undefined);
    if (ready) return;
    setPreview(undefined);
    if (!enabled || !source) return;
    const controller = new AbortController();
    const { signal } = controller;
    void masterSong(source, folderPath, template, signal).then((blob) => {
      if (!signal.aborted) setPreview({ source, template, blob, url: URL.createObjectURL(blob) });
    }).catch((reason) => { if (!signal.aborted) setFailure(String(reason)); });
    return () => controller.abort();
  }, [enabled, folderPath, ready, source, template]);

  const select = (name: string) => {
    if (name) setTemplate(name);
    setEnabled(Boolean(name));
  };
  return {
    templates, enabled, select, value: enabled ? template : "",
    defaultTemplate: template || templates.find((item) => item.name === "universal")?.name || templates[0]?.name,
    url: enabled ? ready?.url : source,
    mastered: enabled ? ready?.blob : undefined,
    pending: enabled && !ready && !failure,
    error: templateError ?? (enabled ? failure : undefined),
  };
}
