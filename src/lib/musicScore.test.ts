import { expect, it } from "vitest";
import { parseMusicScore } from "./musicScore";

it("keeps the vocal rests, harmony, sections and meter changes in a generated score", () => {
  const score = parseMusicScore(`X:1
T:
M:4/4
L:1/32
Q:1/4=76
V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
V: Ins clef=treble name="Ins Melody" snm="Inst."
K:Bb
% intro
V: Vocal
"Eb"z32|"F"z32|
V: Ins
g16z4g2a2b4c'2a2-|a8-a2z2f16f2g2-|
% verse
V: Vocal
M:9/8
"F"z32z4|
V: Ins
M:9/8
a8-a3z3f16-f6-|`);
  expect(score).toMatchObject({ voices: ["Vocal", "Instrument"], key: "Bb", bpm: 76, meter: "4/4",
    bars: [{ start: 0, section: "intro", chord: "E♭" }, { start: 1, chord: "F" }, { start: 2, section: "verse" }], duration: 3.125 });
  expect(score?.notes[0]).toMatchObject({ voice: 1, start: 0, pitch: 79, end: 0.5 });
});

it("expands multimeasure rests, accidentals and chords without adding accompaniment", () => {
  const score = parseMusicScore("X:1\nM:4/4\nL:1/4\nK:F\nZ2|[BD]2 ^F2|");
  expect(score?.bars.map(bar => bar.start)).toEqual([0, 1, 2]);
  expect(score?.notes.map(note => [note.start, note.pitch])).toEqual([[2, 70], [2, 62], [2.5, 66]]);
  expect(score?.bpm).toBeUndefined();
});

it("shows chord changes during vocal passages and defers to the written instrument across ties", () => {
  const score = parseMusicScore(`X:1
M:4/4
L:1/4
V: Vocal
V: Ins
K:C
% intro
V: Vocal
"C"z4|
V: Ins
C2 E2|
% verse
V: Vocal
"Dm"F2"G"G2|"Bbmaj7"A4|"C"G4|G4|"N.C."A4|
V: Ins
Z2|G4-|G2z2|Z|`)!;
  expect(score.voices).toEqual(["Vocal", "Instrument", "Chord guide"]);
  const guide = score.notes.filter(note => note.guideChord);
  expect(guide.map(note => [note.guideChord, note.start, note.end, note.pitch % 12])).toEqual([
    ["Dm", 1, 1.5, 2], ["Dm", 1, 1.5, 5], ["Dm", 1, 1.5, 9],
    ["G", 1.5, 2, 7], ["G", 1.5, 2, 11], ["G", 1.5, 2, 2],
    ["B♭maj7", 2, 3, 10], ["B♭maj7", 2, 3, 2], ["B♭maj7", 2, 3, 5], ["B♭maj7", 2, 3, 9],
  ]);
  expect(score.notes.find(note => note.voice === 1 && note.start === 3)).toMatchObject({ end: 4.5 });
});

it("allows a text-only preview for unplayable scores", () => {
  expect(parseMusicScore("X:1\nK:C\nz4|")).toBeNull();
  expect(parseMusicScore("")).toBeNull();
});

it("preserves the written pulse for compound meters and maps rests back to ABC", () => {
  const abc = "X:1\nM:6/8\nL:1/8\nQ:1/4=120\nK:C\nz6|D6|";
  const score = parseMusicScore(abc)!;
  expect(score.secondsPerWhole).toBe(2);
  expect(score.notes[0].start * score.secondsPerWhole!).toBe(1.5);
  expect(abc.slice(score.rests[0].startChar, score.rests[0].endChar)).toBe("z6");
});
