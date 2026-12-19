import { describe, expect, it } from "vitest";
import { createProjectConfig, parseProjectConfig, type ProjectAsset } from "./project";
import { albumCoverPrompt, moveSong, musicFolderLabel, musicSettingsForModel, musicSettingsSchema, newMusicFolder, newSong, songReference } from "./music";

describe("music projects", () => {
  it("defaults new YuE2 songs to six DPM++ 2M steps and preserves explicit baselines", () => {
    expect(newSong()).toMatchObject({ steps: 6, settings: { flow_sampler: "dpmpp_2m" } });
    expect(newSong("minimax_music3")).toMatchObject({ steps: 30, settings: { flow_sampler: "default" } });
    expect(newSong("yue2", 32).steps).toBe(32);
    expect(musicSettingsForModel(musicSettingsSchema.parse({}), "yue2").flow_sampler).toBe("dpmpp_2m");
    const baseline = musicSettingsSchema.parse({ flow_sampler: "midpoint" });
    expect(musicSettingsForModel(baseline, "yue2").flow_sampler).toBe("midpoint");
    expect(musicSettingsForModel(baseline, "minimax_music3").flow_sampler).toBe("default");
    expect(musicSettingsSchema.safeParse({ flow_sampler: "dpm_2" }).success).toBe(false);
  });
  it("persists folders and song moves without moving or rewriting generated audio", () => {
    const parent = newMusicFolder("Jazz", null), child = newMusicFolder("Piano", parent.id);
    const song = { ...newSong("yue2", 32, parent.id), assetId: "audio-1" };
    const config = { ...createProjectConfig({ name: "Music", prompt: "", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 }), musicFolders: [parent, child], musicSongs: [song] };
    const moved = moveSong(config, song.id, child.id);
    const saved = parseProjectConfig(JSON.parse(JSON.stringify(moved)));
    expect(saved.musicFolders).toEqual([parent, child]);
    expect(saved.musicSongs![0]).toMatchObject({ folderId: child.id, assetId: "audio-1" });
    expect(musicFolderLabel(saved.musicFolders!, child.id)).toBe("Jazz / Piano");
    expect(moveSong(saved, song.id, "missing")).toBe(saved);
    expect(moveSong(saved, song.id, null).musicSongs![0].folderId).toBeNull();
  });
  it("round-trips songs and preserves older projects without songs", () => {
    const config = createProjectConfig({ name: "Music", prompt: "", aspectRatio: "16:9", resolution: "416p", targetDurationSeconds: 30 });
    expect(parseProjectConfig(JSON.parse(JSON.stringify(config))).musicSongs).toBeUndefined();
    const song = { ...newSong(), style: "Jazz", coverRelativePath: "media/generated/cover.jpg", settings: { ...musicSettingsSchema.parse({}), lyrics: "[Verse]\nHome again" } };
    const generation = { generatorId: "studio-yue", composerName: "Studio YuE2", rendererId: "studio-ace", rendererName: "Studio ACE",
      seed: Number.MAX_SAFE_INTEGER, style: song.style, settings: song.settings, steps: 16 };
    const generated = { ...song, status: "completed", generation };
    expect(parseProjectConfig(JSON.parse(JSON.stringify({ ...config, musicSongs: [song, generated] })))).toMatchObject({ musicSongs: [song, generated] });
  });
  it("builds covers from the recorded song and uses the H3 prompt format only for H3", () => {
    const song = { ...newSong(), title: "Evening", style: "Changed draft", generation: { generatorId: "music", style: "Soft jazz", settings: musicSettingsSchema.parse({ lyrics: "Home again" }), steps: 32, seed: 42 } };
    for (const model of ["minimax-h3", "krea2", "fibo2", "moss"]) {
      const prompt = albumCoverPrompt(song, model);
      expect(prompt).toContain("Evening");
      expect(prompt).toContain("Soft jazz");
      expect(prompt).toContain("Home again");
      expect(prompt).not.toContain("Changed draft");
      expect(prompt.includes("integrated_multimodal_description:")).toBe(model === "minimax-h3");
    }
  });
  it("removes incompatible controls when switching generators", () => {
    const source = musicSettingsSchema.parse({ lyrics: "Sing", duration: 12, planning: "off", temperature: 0.7, top_p: 0.8, top_k: 80, semantic_guidance: 2, flow_guidance: 1.8 });
    expect(musicSettingsForModel(source, "minimax_music3")).toMatchObject({ lyrics: "Sing", duration: 12, planning: "full", temperature: 1, top_p: 0.95, top_k: 80, semantic_guidance: 2, flow_guidance: 1.8 });
    expect(musicSettingsForModel(source, "yue2").flow_guidance).toBe(0);
  });
  it("creates an audio reference trimmed to the supported length", () => {
    const asset: ProjectAsset = { id: "audio", kind: "audio", name: "Song", relativePath: "media/generated/song.wav", durationMs: 30000, mimeType: "audio/wav", createdAt: new Date().toISOString() };
    expect(songReference(newSong(), asset)).toMatchObject({ kind: "audio", relativePath: asset.relativePath, intendedUse: ["audio"], audio: { startSeconds: 0, durationSeconds: 15 } });
    expect(() => songReference(newSong(), { ...asset, durationMs: 1000 })).toThrow(/two seconds/);
  });
});
