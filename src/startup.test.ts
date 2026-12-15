// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { showSplash } from "./lib/splash";
import { startWeightDiscovery } from "./lib/weightDiscovery";

const mounted = vi.hoisted(() => vi.fn());
const prepareApp = vi.hoisted(() => vi.fn(async () => mounted));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./lib/splash", () => ({ showSplash: vi.fn() }));
vi.mock("./lib/weightDiscovery", () => ({ startWeightDiscovery: vi.fn() }));
vi.mock("./main", () => ({ prepareApp }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  document.body.innerHTML = '<div class="splash"><span class="splash__version"></span></div>';
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("only runs the visible timer in the poster window", async () => {
  vi.stubGlobal("__SLOPUS_SPLASH__", true);
  let finish!: () => void;
  vi.mocked(showSplash).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await import("./startup");
  expect(document.querySelector(".splash--window")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("splash_finished"));
  expect(startWeightDiscovery).not.toHaveBeenCalled();
  expect(prepareApp).not.toHaveBeenCalled();
  expect(mounted).not.toHaveBeenCalled();
});

it("starts the search in the hidden workspace and shows it only after the poster and React are ready", async () => {
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(undefined); }));
  await import("./startup");
  await vi.waitFor(() => expect(startWeightDiscovery).toHaveBeenCalledOnce());
  expect(prepareApp).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith("wait_for_splash");
  expect(document.querySelector<HTMLElement>(".splash")!.hidden).toBe(true);
  expect(showSplash).not.toHaveBeenCalled();
  expect(mounted).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("show_main_window"));
  expect(mounted.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(invoke).mock.invocationCallOrder[1]);
});

it("keeps the splash visible when projects take longer than the minimum", async () => {
  let ready!: () => void;
  prepareApp.mockImplementationOnce(() => new Promise((resolve) => { ready = () => resolve(mounted); }));
  await import("./startup");
  await vi.waitFor(() => expect(prepareApp).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("wait_for_splash");
  expect(mounted).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith("show_main_window");
  ready();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("show_main_window"));
  expect(mounted).toHaveBeenCalledOnce();
});
