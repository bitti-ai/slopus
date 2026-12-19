// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parseMusicScore } from "../../lib/musicScore";
import { usePlayhead, useScoreCursor } from "./musicPlayback";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("moves playheads on the compositor, corrects drift gently and repositions on seek", () => {
  const media = document.createElement("audio");
  const audio = { current: media };
  Object.defineProperties(media, { paused: { value: false }, readyState: { value: 4 } });
  media.currentTime = 9;
  const animation = { currentTime: 0, playbackRate: 1, playState: "running",
    play: vi.fn(), pause: vi.fn(), cancel: vi.fn(), updatePlaybackRate: vi.fn() };
  const animate = vi.fn(() => animation);
  function Grid() {
    const { cursor } = usePlayhead(audio, true, 8, 16);
    return <i ref={node => { cursor.current = node && Object.assign(node, { animate }); }} />;
  }
  const { unmount } = render(<Grid />);
  expect(animate).toHaveBeenCalledWith(expect.any(Array), { duration: 8000, fill: "both" });
  expect(animation.currentTime).toBe(1000);
  expect(animation.play).toHaveBeenCalledOnce();
  animation.currentTime = 1040;
  fireEvent.timeUpdate(media);
  expect(animation.currentTime).toBe(1040);
  expect(animation.updatePlaybackRate.mock.calls[0][0]).toBeLessThan(1);
  media.currentTime = 11;
  fireEvent.seeked(media);
  expect(animation.currentTime).toBe(3000);
  fireEvent.waiting(media);
  expect(animation.pause).toHaveBeenCalledOnce();
  media.currentTime = 7.9999995;
  animation.play.mockClear();
  fireEvent.seeked(media);
  expect(animation.currentTime).toBe(0);
  expect(animation.play).toHaveBeenCalledOnce();
  unmount();
  expect(animation.cancel).toHaveBeenCalledOnce();
  media.currentTime = 12;
  fireEvent.timeUpdate(media);
  expect(animation.currentTime).toBe(0);
});

it("skips React renders between score changes and follows rests, bars and backward seeks", () => {
  vi.useFakeTimers();
  const audio = { current: document.createElement("audio") };
  const score = parseMusicScore("X:1\nM:4/4\nL:1/4\nK:C\nC2 z2|D4|")!;
  const renderCursor = vi.fn(() => useScoreCursor(score, 2, audio, true));
  const { result, unmount } = renderHook(renderCursor);
  const initial = renderCursor.mock.calls.length;
  for (const time of [0.2, 0.4, 0.6, 0.8]) {
    audio.current.currentTime = time;
    act(() => vi.advanceTimersByTime(200));
  }
  expect(renderCursor).toHaveBeenCalledTimes(initial);
  audio.current.currentTime = 1.1;
  act(() => vi.advanceTimersByTime(20));
  expect(result.current[0]).toBe(0.5);
  audio.current.currentTime = 2.2;
  fireEvent.timeUpdate(audio.current);
  expect(result.current[0]).toBe(1);
  audio.current.currentTime = 0.3;
  fireEvent.seeking(audio.current);
  expect(result.current[0]).toBe(0);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("finishes the last note and pins the cursor even when the audio clock rounds down", () => {
  const media = document.createElement("audio");
  const audio = { current: media };
  const score = parseMusicScore("X:1\nM:4/4\nL:1/4\nK:C\nC4|D4|")!;
  Object.defineProperty(media, "duration", { value: 5 });
  media.currentTime = 4.99999;
  const animation = { currentTime: 0, pause: vi.fn(), cancel: vi.fn() };
  function LastBar() {
    const [position] = useScoreCursor(score, 2.5, audio, false);
    const { cursor } = usePlayhead(audio, false, 2.5, 5);
    return <i ref={node => { cursor.current = node && Object.assign(node, { animate: () => animation }); }}>{position}</i>;
  }
  const { container } = render(<LastBar />);
  expect(container.textContent).toBe("1");
  Object.defineProperty(media, "ended", { value: true });
  fireEvent.ended(media);
  expect(container.textContent).toBe("2");
  expect(animation.currentTime).toBe(2500);
});
