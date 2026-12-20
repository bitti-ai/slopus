import { H3_SPEECH_MAX_SECONDS, type MusicSong, type SpeechSettings } from "../../lib/music";
import { isTauri } from "../../lib/persistence";
import type { ProjectReference } from "../../lib/project";
import { MINIMAX_H3_MODEL_TYPE, type GeneratorTemplate } from "../../lib/settings";
import { h3SpeechSteps, speechGeneratorName, speechProblem, speechTemplateReady, supportsVoiceReferences } from "../../lib/speech";
import type { WorkItem } from "../../lib/workQueue";
import { PropRow, PropSection } from "../ui";
import { Sparkle16, Stop14 } from "../ui/icons";
import { DialogueEditor } from "./DialogueEditor";
import { AudioDebugPrompt } from "./AudioDebugPrompt";
import { GeneratorSelector } from "./GeneratorSelector";
import { GENERATION_STEPS_RANGE, SliderNumberInput } from "./SliderNumberInput";
import { UsedGenerator, UsedSeed } from "./UsedGeneration";

export function SpeechInspector({ song, templates, references, folderPath, work, edit, generate, onCancel, onError }: {
  song: MusicSong; templates: GeneratorTemplate[]; references: ProjectReference[]; folderPath: string; work?: WorkItem;
  edit: (patch: Partial<MusicSong>) => void; generate: (template: GeneratorTemplate) => void;
  onCancel: (id: string) => void; onError: (message: string) => void;
}) {
  const speech = song.speech!;
  const { result } = speech;
  const busy = Boolean(work);
  const template = templates.find(item => item.id === song.generatorId);
  const h3 = template?.modelType === MINIMAX_H3_MODEL_TYPE;
  const steps = h3 ? h3SpeechSteps(speech, template) : undefined;
  const update = (patch: Partial<SpeechSettings>) => edit({ speech: { ...speech, ...patch, result: undefined } });
  const problem = !isTauri() ? "Open the Slopus desktop app to generate speech."
    : !template ? "Select a speech generator." : speechProblem(speech, references, template);
  return <>
    <div className="music-inspector__fields">
      <PropSection title="Speech" persistKey="audio.speech">
        <PropRow label="Title"><input className="text-field" aria-label="Speech title" value={song.title} maxLength={200}
          disabled={busy} onChange={event => edit({ title: event.target.value || "New speech" })} /></PropRow>
        {h3 && <>
          <PropRow label="Language">
            <input className="text-field" aria-label="Speech language" placeholder="English" disabled={busy}
              maxLength={80} value={speech.language ?? ""} onChange={event => update({ language: event.target.value })} />
          </PropRow>
          <label className="music-prompt">Voice and delivery
            <textarea className="text-field" rows={3} disabled={busy} maxLength={10000} aria-label="Voice and delivery"
              placeholder="A warm, low voice with a gentle Irish accent, speaking slowly." value={song.style}
              onChange={event => edit({ style: event.target.value })} />
          </label>
          <PropRow label="Duration" tooltip="H3 rounds to the nearest supported clip length. Allow time for pauses so the script fits.">
            <SliderNumberInput aria-label="Speech duration" minimum={2} maximum={H3_SPEECH_MAX_SECONDS} step={0.5} disabled={busy}
              value={speech.duration ?? 4.5} onCommit={duration => update({ duration })} />
          </PropRow>
          <p className="speech-note">The script has about {speech.duration ?? 4.5} seconds, including pauses.</p>
        </>}
      </PropSection>
      <DialogueEditor speech={speech} references={references} template={template} folderPath={folderPath}
        disabled={busy} onChange={update} />
      <PropSection title="Generation" persistKey="audio.speech.generation">
        <PropRow label="Generator">
          <GeneratorSelector showLabel={false} aria-label="Speech generator" value={template?.id ?? ""}
            placeholder="Choose a generator" disabled={busy || !templates.length}
            options={templates.map(item => ({ value: item.id, label: speechGeneratorName(item), description: !speechTemplateReady(item) ? "Download in Settings"
              : supportsVoiceReferences(item) ? "Local with voice references" : "Local, script only" }))}
            onChange={generatorId => edit({ generatorId })} />
        </PropRow>
        {steps && <PropRow label="Steps" htmlFor="speech-steps"
          tooltip={steps.fixed ? "Set by active LoRAs." : `Speech generation steps. Default for this generator: ${steps.defaultSteps}.`}
          modified={!steps.fixed && speech.steps !== undefined} resetLabel="Reset speech steps"
          onReset={busy || steps.fixed ? undefined : () => update({ steps: undefined })}>
          <SliderNumberInput id="speech-steps" aria-label="Speech steps" {...GENERATION_STEPS_RANGE}
            value={steps.value} disabled={busy || steps.fixed}
            onCommit={value => {
              if (value !== steps.value) update({ steps: value === steps.defaultSteps ? undefined : value });
            }} />
        </PropRow>}
        <PropRow label="Seed" tooltip="Use -1 for a random seed.">
          <input className="text-field" aria-label="Speech seed" type="number" min={-1} max={Number.MAX_SAFE_INTEGER} step={1} value={song.seed} disabled={busy}
            onChange={event => { const seed = event.target.valueAsNumber; if (Number.isSafeInteger(seed) && seed >= -1) edit({ seed }); }} />
        </PropRow>
        {result && <>
          <UsedSeed id="speech-used-seed" seed={result.seed} onError={onError} />
          <UsedGenerator id="speech-used-generator" name={result.generatorName} />
          {result.truncated && <p className="speech-note">Speech reached the frame limit. Increase Max frames or shorten the script.</p>}
        </>}
        <p className="speech-note" role="status">{problem || (h3 ? "Runs locally with MiniMax H3." : "Runs locally with Drama 3.")}</p>
      </PropSection>
      {!h3 && <PropSection title="Advanced" persistKey="audio.speech.advanced" defaultOpen={false}>
        {([["temperature", "Temperature", 0, 10, 0.05], ["topK", "Top K", 1, 4096, 1],
          ["topP", "Top P", 0.01, 1, 0.01], ["maxFrames", "Max frames", 1, 8192, 1]] as const).map(([key, label, minimum, maximum, step]) =>
          <PropRow key={key} label={label} tooltip={key === "maxFrames" ? "2048 frames allow about 95 seconds of speech." : undefined}>
            <SliderNumberInput aria-label={`Speech ${label}`} minimum={minimum} maximum={maximum} step={step} disabled={busy}
              value={speech[key]} onCommit={value => update({ [key]: value })} />
          </PropRow>)}
      </PropSection>}
    </div>
    <div className="inspector-actions">
      <AudioDebugPrompt song={song} template={template} />
      {work ? <button type="button" className="primary-button" disabled={work.cancelling || work.status === "encoding"}
        onClick={() => onCancel(work.id)}><Stop14 />{work.cancelling ? "Cancelling…" : "Cancel"}</button>
        : <button type="button" className="primary-button" disabled={Boolean(problem)} data-tooltip={problem}
          onClick={() => template && generate(template)}><Sparkle16 />Generate</button>}
    </div>
  </>;
}
