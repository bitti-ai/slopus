import { useLayoutEffect, useRef, useState } from "react";
import { dialogueSettings, openDialogue, removeSpeaker, type DialogueSpeaker } from "../../lib/dialogue";
import type { SpeechSettings } from "../../lib/music";
import type { ProjectReference } from "../../lib/project";
import { MINIMAX_H3_MODEL_TYPE, type GeneratorTemplate } from "../../lib/settings";
import { referenceTranscript, speechGeneratorName, speechInputProblem, supportsVoiceReferences, voiceReference } from "../../lib/speech";
import { ComboBox, ContentDialog } from "../ui";
import { Add16, ArrowDown16, ArrowUp16, Delete16 } from "../ui/icons";
import { VoicePreview } from "./VoicePreview";

export function SpeakerBadge({ index }: { index: number }) {
  return <span aria-hidden="true" className="dialogue-badge" data-color={index % 6}>{index + 1}</span>;
}

export function DialogueEditor({ speech, references, template, folderPath, onSave, onClose }: {
  speech: SpeechSettings; references: ProjectReference[]; template?: GeneratorTemplate; folderPath: string;
  onSave: (patch: Partial<SpeechSettings>) => void; onClose: () => void;
}) {
  const [initial] = useState(() => openDialogue(speech));
  const [dialogue, setDialogue] = useState(initial);
  const { speakers, lines } = dialogue;
  const h3 = template?.modelType === MINIMAX_H3_MODEL_TYPE;
  const canReference = !template || supportsVoiceReferences(template);
  const available = references.filter(voiceReference);
  const settings = dialogueSettings(dialogue);
  const names = settings.speakerNames;
  const used = new Set(lines.map(line => line.speaker));
  const invalid = names.some(name => !name) ? "Name each speaker."
    : new Set(names.map(name => name.toLowerCase())).size !== speakers.length ? "Give each speaker a different name."
    : lines.some(line => line.text.includes("<|")) ? "Choose a speaker above each line instead of typing speaker tags."
    : !h3 && speakers.some(s => s.voice?.transcript.includes("<|")) ? "Remove speaker tags from the reference transcripts."
    : settings.text.length > 30000 ? "Shorten the dialogue to 30,000 characters including speaker tags." : "";
  const warning = template && lines.some(line => line.text.trim()) && speechInputProblem({ ...speech, ...settings }, references, template);
  const fields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const focusLine = useRef<number | null>(null);
  const focusSpeaker = useRef<HTMLInputElement>(null);
  const addingSpeaker = useRef(false);
  useLayoutEffect(() => {
    if (focusLine.current !== null) fields.current[focusLine.current]?.focus();
    if (addingSpeaker.current) focusSpeaker.current?.select();
    focusLine.current = null;
    addingSpeaker.current = false;
  }, [dialogue]);
  function changeSpeaker(index: number, patch: Partial<DialogueSpeaker>) {
    setDialogue({ speakers: speakers.map((s, i) => i === index ? { ...s, ...patch } : s), lines });
  }
  function addSpeaker() {
    let n = speakers.length + 1;
    while (names.includes(`Speaker ${n}`)) n++;
    addingSpeaker.current = true;
    setDialogue({ speakers: [...speakers, { name: `Speaker ${n}` }], lines });
  }
  function insertLine(index: number) {
    const speaker = (lines[index].speaker + 1) % speakers.length;
    focusLine.current = index + 1;
    setDialogue({ speakers, lines: [...lines.slice(0, index + 1), { speaker, text: "" }, ...lines.slice(index + 1)] });
  }
  function moveLine(index: number, offset: number) {
    const next = lines.slice();
    next.splice(index + offset, 0, ...next.splice(index, 1));
    focusLine.current = index + offset;
    setDialogue({ speakers, lines: next });
  }
  const options = names.map((name, i) => ({ value: i, label: name || `Speaker ${i + 1}`, icon: <SpeakerBadge index={i} /> }));
  const referenceLimit = h3 && settings.voices.length >= 3;
  function save() {
    // Auditioning a reference on a completed take must not fork a new draft.
    if (speech.speakerNames && JSON.stringify(settings) === JSON.stringify(dialogueSettings(initial))) onClose();
    else onSave(settings);
  }
  return <ContentDialog title="Dialogue editor" width={940} className="dialogue-editor"
    primaryText="Save dialogue" primaryDisabled={Boolean(invalid)} onPrimary={save}
    closeText="Cancel" onClose={onClose} defaultButton="primary">
    <div className="dialogue-layout">
      <section aria-label="Speakers">
        <header><h3>Speakers</h3><button type="button" className="secondary-button" disabled={speakers.length >= 16}
          onClick={addSpeaker}><Add16 />Add speaker</button></header>
        <div className="dialogue-list">
          {speakers.map(({ name, voice }, i) => {
            const ref = available.find(item => item.id === voice?.referenceId);
            const duration = ref?.audio?.durationSeconds ?? ref?.video?.durationSeconds ?? ref?.lipsync?.durationSeconds;
            return <div key={i} className="dialogue-speaker">
              <div className="dialogue-row">
                <SpeakerBadge index={i} />
                <input className="text-field" aria-label={`Speaker ${i + 1} name`} maxLength={80} data-autofocus={i === 0 || undefined}
                  ref={i === speakers.length - 1 ? focusSpeaker : undefined}
                  value={name} onChange={event => changeSpeaker(i, { name: event.target.value })} />
                <button type="button" className="icon-button" aria-label={`Remove speaker ${i + 1}`}
                  title={used.has(i) ? "Reassign or delete this speaker’s lines first" : "Remove speaker"}
                  disabled={used.has(i) || speakers.length === 1}
                  onClick={() => setDialogue(removeSpeaker(dialogue, i))}><Delete16 /></button>
              </div>
              <div className="dialogue-field">Voice reference
                <ComboBox aria-label={`Speaker ${i + 1} voice reference`} value={voice?.referenceId ?? ""}
                  disabled={!voice && (!canReference || !available.length || referenceLimit)}
                  placeholder="Missing reference" options={[{ value: "", label: "No reference" },
                    ...available.map(item => ({ value: item.id, label: item.name, disabled: !canReference,
                      description: item.kind === "lipsync" ? "Lipsync" : item.kind === "video" ? "Video" : "Audio" }))]}
                  onChange={id => {
                    if (id === voice?.referenceId) return;
                    const selected = available.find(item => item.id === id);
                    changeSpeaker(i, { voice: selected ? { referenceId: id, transcript: referenceTranscript(selected) } : undefined });
                  }} />
              </div>
              {voice && !ref && <span className="dialogue-warning">Choose another recording or clear this reference.</span>}
              {ref && <div className="dialogue-audition">
                <VoicePreview key={ref.id} folderPath={folderPath} reference={ref} h3={h3} name={name} />
                <span className="dialogue-caption">{duration === undefined ? "Preview recording" : `${Number(Math.min(duration, h3 ? 15 : 30).toFixed(2))} s of audio`}</span>
              </div>}
              {voice && !h3 && <label className="dialogue-field">Transcript
                <textarea className="text-field" aria-label={`Speaker ${i + 1} reference transcript`} rows={2}
                  maxLength={10000} placeholder="Exact words spoken in the clip" value={voice.transcript}
                  onChange={event => changeSpeaker(i, { voice: { ...voice, transcript: event.target.value } })} />
              </label>}
            </div>;
          })}
          <p className="dialogue-caption">{!canReference ? "Choose MiniMax H3 · References to use recordings."
            : !available.length ? "Add recordings in References to guide individual voices."
            : h3 ? "Use up to 3 recordings, at least 2 seconds each and 15 seconds total."
            : "Drama 3 needs the exact words in each recording. Lipsync clips fill in the transcript."}</p>
        </div>
      </section>
      <section aria-label="Dialogue lines">
        <header><h3>Script</h3><span className="dialogue-caption">{lines.length} {lines.length === 1 ? "line" : "lines"}</span></header>
        <div className="dialogue-list">
          {lines.map(({ speaker, text }, i) => {
            const patch = (change: Partial<typeof lines[number]>) =>
              setDialogue({ speakers, lines: lines.map((line, n) => n === i ? { ...line, ...change } : line) });
            return <div key={i} className="dialogue-line">
              <div className="dialogue-row">
                <ComboBox aria-label={`Line ${i + 1} speaker`} value={speaker} options={options} onChange={value => patch({ speaker: value })} />
                <button type="button" className="icon-button" aria-label={`Move line ${i + 1} up`} title="Move up"
                  disabled={!i} onClick={() => moveLine(i, -1)}><ArrowUp16 /></button>
                <button type="button" className="icon-button" aria-label={`Move line ${i + 1} down`} title="Move down"
                  disabled={i === lines.length - 1} onClick={() => moveLine(i, 1)}><ArrowDown16 /></button>
                <button type="button" className="icon-button" aria-label={`Insert line after ${i + 1}`} title="Insert line below"
                  onClick={() => insertLine(i)}><Add16 /></button>
                <button type="button" className="icon-button" aria-label={`Delete line ${i + 1}`} title="Delete line"
                  disabled={lines.length === 1} onClick={() => setDialogue({ speakers, lines: lines.filter((_, n) => i !== n) })}><Delete16 /></button>
              </div>
              <textarea ref={node => { fields.current[i] = node; }} className="text-field" rows={2} maxLength={30000}
                aria-label={`Dialogue line ${i + 1}`} placeholder="Enter dialogue…" value={text} onChange={event => patch({ text: event.target.value })}
                onKeyDown={event => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault(); insertLine(i);
                  }
                }} />
            </div>;
          })}
          <div className="dialogue-row">
            <button type="button" className="secondary-button" onClick={() => insertLine(lines.length - 1)}><Add16 />Add line</button>
            <span className="dialogue-caption">Ctrl+Enter inserts a line below</span>
          </div>
        </div>
      </section>
    </div>
    {invalid ? <div role="alert" className="dialogue-warning">{invalid}</div>
      : warning ? <div role="status" className="dialogue-warning">{warning} You can still save the draft.</div>
      : <div className="dialogue-caption">{template ? speechGeneratorName(template) : "No generator selected"} · {h3 ? `About ${speech.duration ?? 4.5} seconds` : "One take for the whole script"}</div>}
  </ContentDialog>;
}
