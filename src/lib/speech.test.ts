// @vitest-environment jsdom
import { expect, it } from "vitest";
import { dialogueSettings, openDialogue, removeSpeaker, speechPreview } from "./dialogue";
import { newSpeech, speechSettingsSchema } from "./music";
import type { ProjectReference } from "./project";
import { drama3Template, generatorModel, minimaxOriginalTemplate, minimaxReferencesTemplate, newH3Templates, saveInferenceBackend } from "./settings";
import { h3SpeechSteps, prepareSpeech, speechGenerators, speechInputProblem, speechProblem, speechTemplateReady } from "./speech";
import { dramaScript, speechCues } from "./speechCues";

function voice(id: string, durationSeconds: number): ProjectReference {
  return { id, kind: "audio", name: id, relativePath: id + ".wav", createdAt: new Date().toISOString(),
    description: "", intendedUse: [], audio: { startSeconds: 0, durationSeconds } };
}

const paths = { transformer: "D:/ref2va.safetensors", textEncoder: "D:/encoder.safetensors",
  videoVae: "D:/video.safetensors", audioVae: "D:/audio.safetensors", tokenizer: "" };

it("offers Drama 3 on Vulkan and snapshots the backend at queue time", () => {
  const template = drama3Template();
  expect(generatorModel(template.modelType).cudaOnly).toBe(false);
  saveInferenceBackend("vulkan");
  const queued = prepareSpeech(newSpeech(template.id), template);
  saveInferenceBackend("cuda");
  expect(queued.vulkan).toBe(true);
  expect(prepareSpeech(newSpeech(template.id), template).vulkan).toBe(false);
});

it("uses the embedded tokenizer and skips the video VAE for plain H3 speech", () => {
  const template = { ...minimaxOriginalTemplate(), paths: { ...paths, transformer: "D:/fl2va.safetensors", videoVae: "" } };
  const song = newSpeech(template.id);
  song.speech!.text = "Bonjour.";
  song.speech!.language = "French";
  expect(speechTemplateReady(template)).toBe(true);
  const { h3 } = prepareSpeech(song, template);
  expect(h3?.prompt).toContain("<d>[French] Bonjour.</d>");
  expect(h3?.provider.options.videoVae).toBeUndefined();
  expect(h3?.duration).toBe(4.5);
  expect(speechTemplateReady({ ...template, paths: { ...template.paths, audioVae: "" } })).toBe(false);
  expect(speechGenerators(newH3Templates()).some(t => t.mode?.startsWith("remake"))).toBe(false);
});

it("uses H3 speech defaults, per-clip steps and fixed adapter schedules", () => {
  const template = { ...minimaxReferencesTemplate(), paths };
  const song = newSpeech(template.id);
  expect(prepareSpeech(song, template).h3?.steps).toBe(9);
  expect(prepareSpeech(song, { ...template, id: "custom", defaultSteps: 14 }).h3?.steps).toBe(14);
  for (const steps of [2, 17, 100]) {
    song.speech = speechSettingsSchema.parse({ steps, text: "Hello." });
    expect(prepareSpeech(song, template).h3?.steps).toBe(steps);
  }
  for (const steps of [1, 2.5, 101]) expect(speechSettingsSchema.safeParse({ steps }).success).toBe(false);
  const fixed = newH3Templates().find(item => item.id === "pi-h3-4step")!;
  expect(h3SpeechSteps(song.speech!, fixed)).toMatchObject({ value: 4, fixed: true });
  expect(prepareSpeech(song, drama3Template()).h3).toBeUndefined();
});

it("passes up to three minutes of speech through draft validation and generation", () => {
  const template = { ...minimaxReferencesTemplate(), paths };
  const song = newSpeech(template.id);
  for (const duration of [2, 15.5, 179.5, 180]) {
    song.speech = speechSettingsSchema.parse({ text: "Hello.", duration });
    expect(prepareSpeech(song, template).h3?.duration).toBe(duration);
  }
  for (const duration of [1.5, 180.5]) {
    expect(speechSettingsSchema.safeParse({ duration }).success).toBe(false);
  }
});

it("keeps Drama 3 tags inline and puts H3 directions between spoken segments for the correct speaker", () => {
  const song = newSpeech("drama3");
  const text = "<|speaker:1|> [excited] Bonjour ! [laughs] [whispering] Salut.\n<|speaker:0|> Ah [pause] bon ? [sighs]";
  song.speech = speechSettingsSchema.parse({ text, language: "French", speakerNames: ["Roy", "Mia"],
    voices: [{ speaker: 1, referenceId: "mia", transcript: "Bonjour." }] });
  song.style = "Clear voices.";
  const h3 = prepareSpeech(song, { ...minimaxReferencesTemplate(), paths }).h3!;
  expect(h3.prompt).toContain("Speaker (S2) has the voice characteristics of <Audio 1>. Clear voices.");
  expect(h3.prompt).toContain("(S2) says with an excited tone <d>[French] Bonjour !</d> (S2) laughs. (S2) says in a whisper <d>[French] Salut.</d>");
  expect(h3.prompt).toContain("(S1) says <d>[French] Ah</d> (S1) pauses briefly. (S1) says <d>[French] bon ?</d> (S1) sighs.");
  const drama = prepareSpeech(song, drama3Template());
  expect(drama.settings.text).toBe(text);
  expect(dramaScript(drama.settings.text)).toBe(text.replace("[pause]", "[break]"));
  expect(song.speech.text).toBe(text);
  expect(song.speech.voices[0].transcript).toBe("Bonjour.");
});

it("translates every offered tag for H3 and leaves unrelated bracketed words alone", () => {
  const template = { ...minimaxOriginalTemplate(), paths };
  const song = newSpeech(template.id);
  for (const { id } of speechCues) {
    song.speech!.text = `[${id}] Hello [Alex]!`;
    const prompt = prepareSpeech(song, template).h3!.prompt;
    expect(prompt).not.toContain(`[${id}]`);
    expect(prompt).toContain("<d>[English] Hello [Alex]!</d>");
  }
  song.speech!.text = "[sad] [soft tone] Goodbye.";
  expect(prepareSpeech(song, template).h3!.prompt).toContain("with a sad tone, softly <d>[English] Goodbye.</d>");
  song.speech!.text = "<|speaker:0|> Hello [sad]\n<|speaker:1|> Hi.";
  expect(speechInputProblem(song.speech!, [], template)).toMatch(/before the words/);
});

it("checks reference compatibility and clip limits before queuing H3 speech", () => {
  const template = { ...minimaxReferencesTemplate(), paths };
  const speech = newSpeech(template.id).speech!;
  speech.text = "Hello.";
  speech.voices = [{ referenceId: "a", transcript: "" }];
  const refs = [voice("a", 9), voice("b", 7)];
  expect(speechProblem(speech, refs, template)).toBeUndefined();
  expect(speechProblem(speech, refs, { ...template, paths: { ...paths, videoVae: "" } })).toMatch(/video VAE/);
  expect(speechProblem(speech, refs, { ...template, paths: { ...paths, transformer: "D:/fl2va.safetensors" } })).toMatch(/References/);
  expect(speechProblem(speech, [voice("a", 1)], template)).toMatch(/two seconds/);
  speech.voices.push({ referenceId: "b", transcript: "" });
  expect(speechProblem(speech, refs, template)).toMatch(/15 seconds total/);
});

it("keeps speaker assignments when editing a legacy tagged script and removing an unused speaker", () => {
  const speech = speechSettingsSchema.parse({
    text: "Hello.\n<|speaker:2|> Good morning.\n<|speaker:0|> Welcome!",
    voices: ["host", "unused", "guest"].map(referenceId => ({ referenceId, transcript: referenceId })),
  });
  const original = openDialogue(speech);
  expect(removeSpeaker(original, 0)).toBe(original);
  const edited = removeSpeaker(original, 1);
  expect(edited.lines.map(line => line.speaker)).toEqual([0, 1, 0]);
  const saved = speechSettingsSchema.parse(dialogueSettings(edited));
  expect(openDialogue(saved)).toEqual(edited);
  expect(saved.voices.map(v => [v.speaker, v.referenceId])).toEqual([[0, "host"], [1, "guest"]]);
  expect(speechPreview(saved)).not.toContain("<|");
});

it("uses the correct H3 audio numbers when some speakers have no reference", () => {
  const template = { ...minimaxReferencesTemplate(), paths };
  const song = newSpeech(template.id);
  song.speech = speechSettingsSchema.parse({
    speakerNames: ["Host", "Guest", "Caller"],
    text: "<|speaker:2|> Wait!\n<|speaker:0|> Hello.\n<|speaker:1|> Welcome.",
    voices: [{ speaker: 1, referenceId: "guest", transcript: "" }, { speaker: 2, referenceId: "caller", transcript: "" }],
  });
  const refs = [voice("guest", 5), voice("caller", 6)];
  expect(speechProblem(song.speech, refs, template)).toBeUndefined();
  const prompt = prepareSpeech(song, template).h3!.prompt;
  expect(prompt).toContain("Speaker (S2) has the voice characteristics of <Audio 1>.");
  expect(prompt).toContain("Speaker (S3) has the voice characteristics of <Audio 2>.");
  expect(prompt).toContain("(S3) says <d>[English] Wait!</d> (S1) says <d>[English] Hello.</d> (S2) says <d>[English] Welcome.</d>");
  expect(speechProblem({ ...song.speech, text: "<|speaker:0|> Hi" }, refs, template)).toMatch(/referenced speaker/);
  expect(speechProblem({ ...song.speech, text: "<|speaker:0|> Hi\n<|speaker:1|>" }, refs, template)).toMatch(/empty dialogue/);
  expect(speechSettingsSchema.safeParse({ ...song.speech, speakerNames: ["Host"] }).success).toBe(false);
  expect(speechSettingsSchema.safeParse({ ...song.speech, voices: Array(2).fill(song.speech.voices[0]) }).success).toBe(false);
});
