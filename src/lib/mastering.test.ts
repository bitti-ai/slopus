import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { masterSong } from "./mastering";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([1, 2])("sends interleaved %i-channel samples and wraps the response as a preview WAV", async (channels) => {
  const pcm = [new Float32Array([0.25, 0.5]), new Float32Array([-0.25, -0.5])];
  vi.stubGlobal("OfflineAudioContext", class {
    constructor(_channels: number, _frames: number, rate: number) { expect(rate).toBe(48000); }
    async decodeAudioData() { return { length: 2, numberOfChannels: channels, getChannelData: (i: number) => pcm[i] }; }
  });
  const url = URL.createObjectURL(new Blob(["original"]));
  vi.mocked(invoke).mockResolvedValue(new TextEncoder().encode("RIFF").buffer);
  try {
    const wav = await masterSong(url, "D:/Music", "fire", new AbortController().signal);
    const interleaved = channels === 1 ? pcm[0] : new Float32Array([0.25, -0.25, 0.5, -0.5]);
    expect(invoke).toHaveBeenCalledWith("master_song", new Uint8Array(interleaved.buffer), {
      headers: expect.objectContaining({ "x-generated-job": expect.stringMatching(/^master-/), "x-channels": String(channels), "x-mastering": "fire" }),
    });
    expect(wav.type).toBe("audio/wav");
    expect(await wav.text()).toBe("RIFF");
  } finally { URL.revokeObjectURL(url); }
});
