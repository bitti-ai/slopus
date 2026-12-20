import type { SpeechSettings } from "./music";

export type DialogueSpeaker = {
  name: string;
  voice?: Pick<SpeechSettings["voices"][number], "referenceId" | "transcript">;
};
export type DialogueLine = { speaker: number; text: string };
export type Dialogue = { speakers: DialogueSpeaker[]; lines: DialogueLine[] };

// Keep the existing tagged script as the single source of truth for line order.
// Untagged introductions and old scripts belong to speaker zero by default.
export function dialogueLines(text: string, editing = false): DialogueLine[] {
  const lines: DialogueLine[] = [];
  // In the editor only strip the separators written by dialogueSettings.
  const partText = (part: string, tagged: boolean, last: boolean) => {
    if (!editing) return part.trim();
    if (tagged && part.startsWith(" ")) part = part.slice(1);
    if (!last && part.endsWith("\n")) part = part.slice(0, -1);
    return part;
  };
  let speaker = 0, start = 0;
  for (const tag of text.matchAll(/<\|speaker:(\d|1[0-5])\|>/g)) {
    const part = partText(text.slice(start, tag.index), start > 0, false);
    if (start || part.trim()) lines.push({ speaker, text: part });
    speaker = Number(tag[1]);
    start = tag.index + tag[0].length;
  }
  lines.push({ speaker, text: partText(text.slice(start), start > 0, true) });
  return lines;
}

export function openDialogue(speech: SpeechSettings): Dialogue {
  const lines = dialogueLines(speech.text, true);
  const count = Math.max(speech.speakerNames?.length ?? 1, speech.voices.length,
    ...lines.map(line => line.speaker + 1));
  const speakers: DialogueSpeaker[] = Array.from({ length: count }, (_, i) => ({
    name: speech.speakerNames?.[i] ?? `Speaker ${i + 1}`,
  }));
  speech.voices.forEach(({ speaker, referenceId, transcript }, i) => {
    speakers[speaker ?? i].voice = { referenceId, transcript };
  });
  return { speakers, lines };
}

export function dialogueSettings({ speakers, lines }: Dialogue) {
  return {
    speakerNames: speakers.map(speaker => speaker.name.trim()),
    text: lines.map(line => `<|speaker:${line.speaker}|> ${line.text}`).join("\n"),
    voices: speakers.flatMap(({ voice }, speaker) => voice ? [{ ...voice, speaker }] : []),
  };
}

export function removeSpeaker(dialogue: Dialogue, index: number): Dialogue {
  if (dialogue.speakers.length <= 1 || dialogue.lines.some(line => line.speaker === index)) return dialogue;
  return {
    speakers: dialogue.speakers.filter((_, i) => i !== index),
    lines: dialogue.lines.map(line => line.speaker > index ? { ...line, speaker: line.speaker - 1 } : line),
  };
}

export function speechPreview(speech: SpeechSettings) {
  return speech.text.replace(/<\|speaker:\d+\|>/g, " ").trim();
}
