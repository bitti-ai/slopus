import { dialogueLines, openDialogue, type Dialogue } from "../../lib/dialogue";
import { H3_SPEECH_MAX_SECONDS, type MusicSong, type SpeechSettings } from "../../lib/music";
import { isTauri } from "../../lib/persistence";
import type { ProjectReference } from "../../lib/project";
import { MINIMAX_H3_MODEL_TYPE, type GeneratorTemplate } from "../../lib/settings";
import { referenceTranscript, speechGeneratorName, speechProblem, speechTemplateReady, supportsVoiceReferences, voiceReference } from "../../lib/speech";
import type { WorkItem } from "../../lib/workQueue";
import { ComboBox, PropRow, PropSection } from "../ui";
import { Delete16, Edit16, Sparkle16, Stop14 } from "../ui/icons";
import { DialogueEditor, SpeakerBadge } from "./DialogueEditor";
import { GeneratorSelector } from "./GeneratorSelector";
import { SliderNumberInput } from "./SliderNumberInput";
import { UsedGenerator, UsedSeed } from "./UsedGeneration";

export function SpeechInspector({ song, templates, references, folderPath, work, edit, generate, onCancel, onError, dialogue, onDialogueChange }: {
  dialogue?: Dialogue; onDialogueChange: (dialogue?: Dialogue) => void;
  song: MusicSong; templates: GeneratorTemplate[]; references: ProjectReference[]; folderPath: string; work?: WorkItem;
  edit: (patch: Partial<MusicSong>) => void; generate: (template: GeneratorTemplate) => void;
  onCancel: (id: string) => void; onError: (message: string) => void;
}) {
  const speech = song.speech!;
  const { voices, result, speakerNames } = speech;
  const lines = speakerNames && dialogueLines(speech.text);
  const busy = Boolean(work);
  const template = templates.find(item => item.id === song.generatorId);
  const h3 = template?.modelType === MINIMAX_H3_MODEL_TYPE;
  const canReference = !template || supportsVoiceReferences(template);
  const available = references.filter(voiceReference);
  const update = (patch: Partial<SpeechSettings>) => edit({ speech: { ...speech, ...patch, result: undefined } });
  if (dialogue && !busy) return <DialogueEditor key={song.id} title={song.title} dialogue={dialogue} setDialogue={onDialogueChange}
    speech={speech} references={references} template={template} folderPath={folderPath}
    onClose={() => onDialogueChange()} onSave={patch => { update(patch); onDialogueChange(); }} />;
  const chooseVoice = (index: number, id: string) => {
    const reference = available.find(item => item.id === id);
    const next = voices.slice();
    if (reference) next[index] = { referenceId: id, transcript: referenceTranscript(reference) };
    else next.splice(index, 1);
    update({ voices: next });
  };
  const problem = !isTauri() ? "Open the Slopus desktop app to generate speech."
    : !template ? "Select a speech generator." : speechProblem(speech, references, template);
  return <>
    <div className="music-inspector__fields">
      <PropSection title="Speech" persistKey="audio.speech">
        <PropRow label="Title"><input className="text-field" aria-label="Speech title" value={song.title} maxLength={200}
          disabled={busy} onChange={event => edit({ title: event.target.value || "New speech" })} /></PropRow>
        {lines && speakerNames ? <div className="dialogue-preview">
          <strong>{speakerNames.length} {speakerNames.length === 1 ? "speaker" : "speakers"} · {lines.length} {lines.length === 1 ? "line" : "lines"}</strong>
          {lines.slice(0, 4).map(({ speaker, text }, i) => <div key={i}>
            <SpeakerBadge index={speaker} /><strong>{speakerNames[speaker]}</strong><span>{text || "Empty line"}</span>
          </div>)}
          {lines.length > 4 && <span>+{lines.length - 4} more</span>}
        </div> : <label className="music-prompt">Script
          <textarea className="text-field" aria-label="Speech script" placeholder={h3 ? "Enter the script to speak." : "Enter the words to speak. Add cues like [laughs] for delivery."}
            value={speech.text} disabled={busy} maxLength={30000} rows={7} onChange={event => update({ text: event.target.value })} />
        </label>}
        <button type="button" className="secondary-button inspector-action dialogue-open" disabled={busy}
          onClick={() => onDialogueChange(openDialogue(speech))}><Edit16 />{lines ? "Edit dialogue" : "Dialogue editor"}</button>
        {lines && speakerNames?.length === 1 && <button type="button" className="secondary-button inspector-action dialogue-open"
          disabled={busy} onClick={() => update({ speakerNames: undefined, text: lines.map(line => line.text).join("\n"),
            voices: voices.map(({ referenceId, transcript }) => ({ referenceId, transcript })) })}>Use plain script</button>}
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
      {!lines && <PropSection title="Voice references" persistKey="audio.speech.voices">
        {voices.map((voice, index) => <div key={index} className="speech-voice">
          <PropRow label={`Speaker ${index}`}>
            <ComboBox aria-label={`Speaker ${index} reference`} disabled={busy} value={voice.referenceId}
              placeholder="Missing reference" options={available.map(ref => ({ value: ref.id, label: ref.name }))}
              onChange={value => chooseVoice(index, value)} />
            <button type="button" className="icon-button" disabled={busy} aria-label={`Remove speaker ${index}`}
              onClick={() => chooseVoice(index, "")}><Delete16 /></button>
          </PropRow>
          {!h3 && <label className="music-prompt">Transcript
            <textarea className="text-field" rows={3} disabled={busy} maxLength={10000} aria-label={`Speaker ${index} transcript`}
              placeholder="Exact words spoken in the clip" value={voice.transcript}
              onChange={event => update({ voices: voices.map((item, i) => i === index ? { ...item, transcript: event.target.value } : item) })} />
          </label>}
        </div>)}
        {canReference && voices.length < (h3 ? 3 : 16) && <PropRow label={voices.length ? "Add voice" : "Reference"}>
          <ComboBox aria-label="Voice reference" disabled={busy || !available.length} value="" placeholder={voices.length ? "Add speaker" : "None"}
            options={available.map(ref => ({ value: ref.id, label: ref.name, description: ref.kind === "lipsync" ? "Lipsync" : ref.kind === "video" ? "Video" : "Audio" }))}
            onChange={value => chooseVoice(voices.length, value)} />
        </PropRow>}
        {h3 && <p className="speech-note">{canReference
          ? "Optional. Use 2 to 15 seconds of speech per voice, up to 15 seconds total. No transcript needed."
          : "Choose MiniMax H3 · References to guide the voice with a recording."}</p>}
        {(voices.length > 1 || !h3) && <p className="speech-note">{voices.length > 1 ? "Use the dialogue editor to assign lines to these speakers."
          : available.length ? "Optional. Use the words from the selected clip, up to 30 seconds. Only use voices you have permission to use."
          : "Optional. Add an audio, video with sound or Lipsync reference in References to guide the voice."}</p>}
      </PropSection>}
      <PropSection title="Generation" persistKey="audio.speech.generation">
        <PropRow label="Generator">
          <GeneratorSelector showLabel={false} aria-label="Speech generator" value={template?.id ?? ""}
            placeholder="Choose a generator" disabled={busy || !templates.length}
            options={templates.map(item => ({ value: item.id, label: speechGeneratorName(item), description: !speechTemplateReady(item) ? "Download in Settings"
              : item.modelType !== MINIMAX_H3_MODEL_TYPE ? "Local CUDA" : supportsVoiceReferences(item) ? "Local with voice references" : "Local, script only" }))}
            onChange={generatorId => edit({ generatorId })} />
        </PropRow>
        <PropRow label="Seed" tooltip="Use -1 for a random seed.">
          <input className="text-field" aria-label="Speech seed" type="number" min={-1} max={Number.MAX_SAFE_INTEGER} step={1} value={song.seed} disabled={busy}
            onChange={event => { const seed = event.target.valueAsNumber; if (Number.isSafeInteger(seed) && seed >= -1) edit({ seed }); }} />
        </PropRow>
        {result && <>
          <UsedSeed id="speech-used-seed" seed={result.seed} onError={onError} />
          <UsedGenerator id="speech-used-generator" name={result.generatorName} />
          {result.truncated && <p className="speech-note">Speech reached the frame limit. Increase Max frames or shorten the script.</p>}
        </>}
        <p className="speech-note">{problem || (h3 ? "Runs locally with MiniMax H3." : "Runs locally on CUDA.")}</p>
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
      {work ? <button type="button" className="primary-button" disabled={work.cancelling || work.status === "encoding"}
        onClick={() => onCancel(work.id)}><Stop14 />{work.cancelling ? "Cancelling…" : "Cancel"}</button>
        : <button type="button" className="primary-button" disabled={Boolean(problem)} data-tooltip={problem}
          onClick={() => template && generate(template)}><Sparkle16 />Generate</button>}
    </div>
  </>;
}
