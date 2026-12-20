import { useLayoutEffect, useRef, useState } from "react";
import { dialogueSettings, openDialogue, removeSpeaker, type Dialogue, type DialogueSpeaker } from "../../lib/dialogue";
import type { SpeechSettings } from "../../lib/music";
import { isProjectSpeaker, type ProjectReference } from "../../lib/project";
import { MINIMAX_H3_MODEL_TYPE, type GeneratorTemplate } from "../../lib/settings";
import { referenceTranscript, supportsVoiceReferences, voiceReference } from "../../lib/speech";
import { ComboBox, PropSection } from "../ui";
import { Add16, ArrowDown16, ArrowUp16, Delete16, Edit16 } from "../ui/icons";
import { SpeechTextField } from "./SpeechTextField";
import { VoicePreview } from "./VoicePreview";

function SpeakerBadge({ index }: { index: number }) {
  return <span aria-hidden="true" className="dialogue-badge" data-color={index % 6}>{index + 1}</span>;
}

function voiceFor(reference: ProjectReference) {
  return { referenceId: reference.id, transcript: referenceTranscript(reference) };
}

export function DialogueEditor({ speech, references, template, folderPath, disabled, onChange }: {
  speech: SpeechSettings; references: ProjectReference[]; template?: GeneratorTemplate; folderPath: string;
  disabled: boolean; onChange: (patch: Partial<SpeechSettings>) => void;
}) {
  const dialogue = openDialogue(speech);
  const { speakers, lines } = dialogue;
  const h3 = template?.modelType === MINIMAX_H3_MODEL_TYPE;
  const canReference = !template || supportsVoiceReferences(template);
  const available = references.filter(voiceReference);
  const projectSpeakers = available.filter(isProjectSpeaker).filter(ref => !speakers.some(s => s.voice?.referenceId === ref.id));
  const usage = speakers.map((_, speaker) => ({
    first: lines.findIndex(line => line.speaker === speaker),
    count: lines.filter(line => line.speaker === speaker).length,
  }));
  const [editing, setEditing] = useState<number>();
  const [nameDraft, setNameDraft] = useState<{ value: string; saved: string }>();
  const [error, setError] = useState("");
  const fields = useRef<(HTMLDivElement | null)[]>([]);
  const focusLine = useRef<number | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const addingSpeaker = useRef(false);
  useLayoutEffect(() => {
    if (focusLine.current !== null) fields.current[focusLine.current]?.focus();
    if (addingSpeaker.current) { nameInput.current?.focus(); nameInput.current?.select(); }
    focusLine.current = null;
    addingSpeaker.current = false;
  });
  const plain = !speech.speakerNames && lines.length === 1 && speakers.length === 1;
  const taggedLength = dialogueSettings(dialogue).text.length;
  function change(next: Dialogue) {
    const settings = dialogueSettings(next);
    if (settings.text.length > 30000) {
      setError("Shorten the script to make room for the speaker tags.");
      return;
    }
    setError("");
    onChange(settings);
  }
  function changeSpeaker(index: number, patch: Partial<DialogueSpeaker>) {
    change({ speakers: speakers.map((s, i) => i === index ? { ...s, ...patch } : s), lines });
  }
  function assign(index: number, value: string) {
    const old = lines[index].speaker;
    const updated = speakers.slice();
    // Keep a named local voice in the dropdown even while it has no lines.
    // Project voices can be picked again directly from References.
    const keep = !speakers[old].voice && speakers[old].name !== `Speaker ${old + 1}`;
    let speaker = Number(value);
    if (value === "new" || value.startsWith("ref:")) {
      const ref = projectSpeakers.find(item => value === "ref:" + item.id);
      const replace = usage[old].count === 1 && (!keep || speakers.length === 16);
      speaker = replace ? old : speakers.length;
      const base = ref?.name.trim().slice(0, 80) || `Speaker ${speaker + 1}`;
      let name = base, n = 2;
      while (speakers.some((s, i) => i !== speaker && s.name.toLowerCase() === name.toLowerCase())) {
        name = base.slice(0, 75) + " " + n++;
      }
      updated[speaker] = { name, voice: ref && voiceFor(ref) };
    }
    addingSpeaker.current = value === "new";
    setEditing(addingSpeaker.current ? index : undefined);
    const next = { speakers: updated, lines: lines.map((line, i) => i === index ? { ...line, speaker } : line) };
    change(keep ? next : removeSpeaker(next, old));
  }
  function insertLine(index: number) {
    const speaker = (lines[index].speaker + 1) % speakers.length;
    focusLine.current = index + 1;
    setEditing(undefined);
    change({ speakers, lines: [...lines.slice(0, index + 1), { speaker, text: "" }, ...lines.slice(index + 1)] });
  }
  function moveLine(index: number, offset: number) {
    const next = lines.slice();
    next.splice(index + offset, 0, ...next.splice(index, 1));
    focusLine.current = index + offset;
    setEditing(undefined);
    change({ speakers, lines: next });
  }
  const options = speakers.map(({ name }, i) => ({ value: String(i), label: name, icon: <SpeakerBadge index={i} /> }));
  return <div className="dialogue-layout">
    <PropSection title="Script" persistKey="audio.speech.script" summary={`${lines.length} ${lines.length === 1 ? "line" : "lines"}`}>
      {lines.map(({ speaker, text }, i) => {
        const { name, voice } = speakers[speaker];
        const ref = available.find(item => item.id === voice?.referenceId);
        const first = usage[speaker].first === i;
        const shared = usage[speaker].count > 1;
        const full = shared && speakers.length >= 16;
        const limit = h3 && speech.voices.length >= 3;
        const canAssign = canReference && (!limit || Boolean(voice && !shared));
        return <div key={i} className="dialogue-line">
          <div className="dialogue-row">
            <ComboBox aria-label={`Line ${i + 1} speaker`} disabled={disabled} value={String(speaker)}
              options={[...options, { value: "new", label: "New speaker", icon: <Add16 />, disabled: full },
                { label: "Project speakers", options: projectSpeakers.map(item => ({
                  value: "ref:" + item.id, label: item.name, disabled: full || !canAssign,
                })) }]} onChange={value => assign(i, value)} />
            <button type="button" className="icon-button" aria-label={`Edit line ${i + 1} speaker`} title="Edit speaker and voice reference"
              disabled={disabled} aria-expanded={editing === i} onClick={() => setEditing(editing === i ? undefined : i)}><Edit16 /></button>
            <button type="button" className="icon-button" aria-label={`Move line ${i + 1} up`} title="Move up"
              disabled={disabled || !i} onClick={() => moveLine(i, -1)}><ArrowUp16 /></button>
            <button type="button" className="icon-button" aria-label={`Move line ${i + 1} down`} title="Move down"
              disabled={disabled || i === lines.length - 1} onClick={() => moveLine(i, 1)}><ArrowDown16 /></button>
            <button type="button" className="icon-button" aria-label={`Insert line after ${i + 1}`} title="Insert line below"
              disabled={disabled} onClick={() => insertLine(i)}><Add16 /></button>
            <button type="button" className="icon-button" aria-label={`Delete line ${i + 1}`} title="Delete line"
              disabled={disabled || lines.length === 1} onClick={() => {
                setEditing(undefined);
                change(removeSpeaker({ speakers, lines: lines.filter((_, n) => i !== n) }, speaker));
              }}><Delete16 /></button>
          </div>
          {editing === i && <div className="dialogue-row dialogue-speaker">
            <input ref={nameInput} className="text-field" aria-label={`Speaker ${speaker + 1} name`} maxLength={80}
              disabled={disabled} value={nameDraft?.saved === name ? nameDraft.value : name} onBlur={() => setNameDraft(undefined)}
              onChange={event => {
                const value = event.target.value;
                const saved = value.trim() || `Speaker ${speaker + 1}`;
                setNameDraft({ value, saved });
                changeSpeaker(speaker, { name: saved });
              }} />
            <ComboBox aria-label={`Speaker ${speaker + 1} voice reference`} value={voice?.referenceId ?? ""}
              disabled={disabled || (!voice && (!canReference || !available.length || limit))}
              placeholder="Missing reference" options={[{ value: "", label: "No reference" },
                ...available.map(item => ({ value: item.id, label: item.name, disabled: !canReference,
                  description: isProjectSpeaker(item) ? "Project speaker" : item.kind === "lipsync" ? "Lipsync" : item.kind === "video" ? "Video" : "Audio" }))]}
              onChange={id => {
                if (id === voice?.referenceId) return;
                const selected = available.find(item => item.id === id);
                changeSpeaker(speaker, { voice: selected && voiceFor(selected) });
              }} />
            {ref && <VoicePreview key={ref.id} folderPath={folderPath} reference={ref} h3={h3} name={name} />}
          </div>}
          {first && voice && !ref && <span className="dialogue-warning">Edit this speaker to replace or clear the missing recording.</span>}
          {first && voice && !h3 && <label className="dialogue-field">Reference transcript
            <textarea className="text-field" aria-label={`Speaker ${speaker + 1} reference transcript`} rows={2}
              disabled={disabled} maxLength={10000} placeholder="Exact words spoken in the clip" value={voice.transcript}
              onChange={event => changeSpeaker(speaker, { voice: { ...voice, transcript: event.target.value } })} />
          </label>}
          <SpeechTextField inputRef={node => { fields.current[i] = node; }} rows={lines.length === 1 ? 4 : 2}
            aria-label={plain ? "Speech script" : `Dialogue line ${i + 1}`} placeholder="Enter the words to speak…" value={text}
            disabled={disabled} maxLength={plain ? 30000 : 30000 - taggedLength + text.length}
            onChange={value => {
              if (plain) { setError(""); onChange({ text: value }); }
              else change({ speakers, lines: lines.map((line, n) => n === i ? { ...line, text: value } : line) });
            }} onCtrlEnter={() => insertLine(i)} />
        </div>;
      })}
      <button type="button" className="secondary-button" disabled={disabled} onClick={() => insertLine(lines.length - 1)}><Add16 />Add line</button>
      {speakers.map((speaker, index) => !usage[index].count && <div key={index} className="dialogue-row">
        <span className="dialogue-caption">{speaker.name} has no lines.</span>
        <button type="button" className="icon-button" disabled={disabled} aria-label={`Remove speaker ${index + 1}`}
          onClick={() => change(removeSpeaker(dialogue, index))}><Delete16 /></button>
      </div>)}
      {error && <span className="dialogue-warning" role="alert">{error}</span>}
      <span className="dialogue-caption">Ctrl+Enter inserts a line below</span>
      {!canReference && <p className="dialogue-caption">Choose MiniMax H3 · References to use recordings.</p>}
      {canReference && h3 && speech.voices.length > 0 && <p className="dialogue-caption">Use up to 3 recordings, at least 2 seconds each and 15 seconds total.</p>}
    </PropSection>
  </div>;
}
