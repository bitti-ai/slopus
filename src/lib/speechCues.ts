import type { ActionPart } from "./project";

// Keep Drama 3's native bracket cues in the script. H3 needs directions
// outside <d>, so both the editor and the H3 compiler use the same vocabulary.
type Cue = { id: string; detail: "Emotion" | "Delivery" | "Action" | "Timing"; direction: string };
const emotions = [
  "happy", "sad", "angry", "excited", "calm", "nervous", "confident", "surprised", "scared",
  "worried", "frustrated", "curious", "sarcastic", "relaxed", "embarrassed", "disappointed",
  "hopeful", "confused", "grateful", "bored", "determined", "proud", "anxious", "nostalgic",
  "satisfied", "delighted", "upset", "depressed", "empathetic", "disgusted", "moved", "disdainful",
  "unhappy", "hysterical", "indifferent", "uncertain", "doubtful", "regretful", "guilty", "ashamed",
  "jealous", "envious", "optimistic", "pessimistic", "lonely", "contemptuous", "sympathetic",
  "compassionate", "resigned",
];
const cues: Cue[] = [
  ...emotions.map(id => ({ id, detail: "Emotion" as const, direction: `with a${/^[aeiou]/.test(id) ? "n" : ""} ${id} tone` })),
  { id: "whispering", detail: "Delivery", direction: "in a whisper" },
  { id: "shouting", detail: "Delivery", direction: "in a loud shout" },
  { id: "screaming", detail: "Delivery", direction: "in a scream" },
  { id: "soft tone", detail: "Delivery", direction: "softly" },
  { id: "emphasis", detail: "Delivery", direction: "with strong emphasis" },
  { id: "in a hurry tone", detail: "Delivery", direction: "at a hurried pace" },
  { id: "laughs", detail: "Action", direction: "laughs" },
  { id: "sighs", detail: "Action", direction: "sighs" },
  { id: "chuckling", detail: "Action", direction: "chuckles" },
  { id: "gasping", detail: "Action", direction: "gasps" },
  { id: "sobbing", detail: "Action", direction: "sobs" },
  { id: "groaning", detail: "Action", direction: "groans" },
  { id: "panting", detail: "Action", direction: "pants for breath" },
  { id: "yawning", detail: "Action", direction: "yawns" },
  { id: "clear throat", detail: "Action", direction: "clears their throat" },
  { id: "pause", detail: "Timing", direction: "pauses briefly" },
  { id: "long pause", detail: "Timing", direction: "pauses for a long moment" },
];
export const speechCues = cues.map(({ id, detail }) => ({ id, detail, name: id[0].toUpperCase() + id.slice(1) }));
const byId = new Map(cues.map(cue => [cue.id, cue]));

// Use Fish's break markers only in the outgoing request. The saved script
// keeps readable pause tags when the user changes generators.
export function dramaScript(text: string) {
  return text.replaceAll("[pause]", "[break]").replaceAll("[long pause]", "[long-break]");
}

export function splitSpeechCues(text: string): ActionPart[] {
  const parts: ActionPart[] = [];
  let start = 0;
  for (const match of text.matchAll(/\[([a-z ]+)\]/g)) {
    if (!byId.has(match[1])) continue;
    if (match.index > start) parts.push({ kind: "text", value: text.slice(start, match.index) });
    parts.push({ kind: "reference", value: match[1] });
    start = match.index + match[0].length;
  }
  if (start < text.length) parts.push({ kind: "text", value: text.slice(start) });
  return parts;
}

export function speechSegments(text: string) {
  const segments: { words?: string; direction: string }[] = [];
  const delivery: string[] = [];
  // Also recognize native spellings in existing or pasted Drama scripts.
  const script = text.replaceAll("[break]", "[pause]").replaceAll("[long-break]", "[long pause]")
    .replaceAll("[laughing]", "[laughs]").replaceAll("[sighing]", "[sighs]");
  for (const part of splitSpeechCues(script)) {
    if (part.kind === "text") {
      const words = part.value.trim();
      if (words) {
        segments.push({ words, direction: delivery.join(", ") });
        delivery.length = 0;
      }
    } else {
      const cue = byId.get(part.value)!;
      if (cue.detail === "Action" || cue.detail === "Timing") segments.push({ direction: cue.direction });
      else delivery.push(cue.direction);
    }
  }
  return { segments, unfinished: delivery.length > 0 };
}
