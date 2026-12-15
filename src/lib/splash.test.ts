// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showSplash } from "./splash";

let art: HTMLImageElement;
let splash: HTMLElement;
let fill: HTMLElement;
let hidden: boolean;
let next: FrameRequestCallback | undefined;

function paint(time: number) {
  const callback = next;
  next = undefined;
  callback?.(time);
}

beforeEach(() => {
  splash = document.createElement("div");
  splash.innerHTML = '<img class="splash__art"><div class="splash__fill"></div>';
  art = splash.querySelector("img")!;
  art.decode = vi.fn().mockResolvedValue(undefined);
  fill = splash.querySelector(".splash__fill")!;
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { next = callback; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { next = undefined; });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("waits for the decoded poster to paint before counting two seconds", async () => {
  let decoded!: () => void;
  art.decode = () => new Promise<void>((resolve) => { decoded = resolve; });
  const started = vi.fn();
  const launch = showSplash(splash).then(started);
  paint(3000);
  expect(next).toBeUndefined();
  decoded();
  await Promise.resolve();
  paint(3100);
  paint(3200);
  paint(4200);
  expect(fill.style.transform).toBe("scaleX(0.5)");
  paint(5199);
  await Promise.resolve();
  expect(started).not.toHaveBeenCalled();
  paint(5200);
  await launch;
  expect(started).toHaveBeenCalledOnce();
  expect(fill.style.transform).toBe("scaleX(1)");
  expect(next).toBeUndefined();
});

it("pauses while hidden and still launches if the illustration fails to decode", async () => {
  art.decode = vi.fn().mockRejectedValue(new Error("Missing image"));
  const launch = showSplash(splash);
  await Promise.resolve();
  expect(art.hidden).toBe(true);
  paint(0);
  paint(10);
  paint(510);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(next).toBeUndefined();
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  paint(5000);
  paint(5010);
  expect(fill.style.transform).toBe("scaleX(0.25)");
  paint(6510);
  await launch;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(next).toBeUndefined();
});
