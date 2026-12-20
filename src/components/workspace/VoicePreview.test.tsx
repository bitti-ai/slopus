// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectReference } from "../../lib/project";
import { voicePcm } from "../../lib/speech";
import { VoicePreview } from "./VoicePreview";

vi.mock("../../lib/speech", () => ({ voicePcm: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("plays one selected clip at a time and cancels pending decoding on close", async () => {
  const start = vi.fn(), close = vi.fn(), copyToChannel = vi.fn();
  const createBuffer = vi.fn(() => ({ copyToChannel }));
  vi.stubGlobal("AudioContext", class {
    createBuffer = createBuffer;
    createBufferSource = () => ({ connect: vi.fn(), start });
    close = close;
  });
  const first: ProjectReference = { id: "a", name: "First", kind: "audio", relativePath: "a.wav", createdAt: "", description: "", intendedUse: [] };
  const second = { ...first, id: "b", name: "Second" };
  const samples = new Float32Array([0.25, 0.5]);
  let resolve!: (data: typeof samples) => void;
  vi.mocked(voicePcm).mockResolvedValueOnce(samples).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const view = render(<>
    <VoicePreview name="Leah" folderPath="D:/test" h3 reference={first} />
    <VoicePreview name="Jasper" folderPath="D:/test" h3 reference={second} />
  </>);
  fireEvent.click(screen.getByLabelText("Play Leah reference"));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(createBuffer).toHaveBeenCalledWith(1, 2, 32000);
  expect(copyToChannel).toHaveBeenCalledWith(samples, 0);
  fireEvent.click(screen.getByLabelText("Play Jasper reference"));
  expect(close).toHaveBeenCalledOnce();
  expect(vi.mocked(voicePcm).mock.calls[0][2].aborted).toBe(true);
  view.unmount();
  expect(vi.mocked(voicePcm).mock.calls[1][2].aborted).toBe(true);
  resolve(samples);
  await Promise.resolve();
  expect(start).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledTimes(2);
});
