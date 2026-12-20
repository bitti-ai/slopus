import { useEffect, useState, useSyncExternalStore } from "react";
import { musicPrompt, type MusicSong } from "../../lib/music";
import { loadDebugOptionsEnabled, MINIMAX_H3_MODEL_TYPE, subscribeDebugOptions, type GeneratorTemplate } from "../../lib/settings";
import { dramaSpeechPrompt, h3SpeechPrompt, speechGeneratorName } from "../../lib/speech";
import { SelectorBar } from "../ui";
import { DebugPromptDialog } from "./DebugPromptDialog";

type View = "generate" | "abc" | "recorded";

function promptFields(song: MusicSong, template: GeneratorTemplate, renderer: string | undefined, view: View) {
  if (song.speech) {
    if (template.modelType === MINIMAX_H3_MODEL_TYPE) {
      return [{ label: "Speech prompt", value: h3SpeechPrompt(song.speech, song.style) }];
    }
    const { text, transcripts } = dramaSpeechPrompt(song.speech);
    return [{ label: "Speech prompt", value: text },
      ...transcripts.map((value, i) => ({ label: `Voice ${i + 1} transcript`, value }))];
  }
  const { prompt, music } = view === "recorded" && song.generation
    ? { prompt: song.generation.style, music: song.generation.settings }
    : musicPrompt(song, template.modelType, renderer, view === "abc");
  return [
    { label: "Style prompt", value: prompt },
    ...(music.lyrics ? [{ label: "Lyrics", value: music.lyrics }] : []),
    ...(music.abc ? [{ label: "ABC score", value: music.abc }] : []),
  ];
}

export function AudioDebugPrompt({ song, template, renderer, supportsScore }: {
  song: MusicSong; template?: GeneratorTemplate; renderer?: string; supportsScore?: boolean;
}) {
  const enabled = useSyncExternalStore(subscribeDebugOptions, loadDebugOptionsEnabled);
  const [view, setView] = useState<View>();
  useEffect(() => setView(undefined), [enabled, song.id]);
  if (!enabled) return null;
  const [main, ...additionalFields] = view && template ? promptFields(song, template, renderer, view) : [];
  const generator = view === "recorded" ? song.generation?.composerName ?? song.generation?.generatorId
    : song.speech && template ? speechGeneratorName(template) : template?.name;
  return <>
    <button type="button" className="secondary-button debug-prompt__toggle" aria-haspopup="dialog"
      aria-expanded={Boolean(view)} disabled={!template} onClick={() => setView("generate")}>Debug prompt</button>
    {view && main && <DebugPromptDialog sceneTitle={`${song.title} · ${generator}`} promptLabel={main.label}
      segments={[{ kind: "brief", value: main.value }]} additionalFields={additionalFields} onClose={() => setView(undefined)}
      controls={!song.speech && (supportsScore || song.generation) && <SelectorBar<View> aria-label="Audio prompt"
        value={view} onChange={setView} items={[
          { value: "generate", label: "Generate" },
          ...(supportsScore ? [{ value: "abc" as const, label: "Generate ABC" }] : []),
          ...(song.generation ? [{ value: "recorded" as const, label: "Last generation" }] : []),
        ]} />} />}
  </>;
}
