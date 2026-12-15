import { invoke } from "@tauri-apps/api/core";
import { showSplash } from "./lib/splash";

const desktop = "__TAURI_INTERNALS__" in window;
const posterWindow = "__SLOPUS_SPLASH__" in window;
const splash = document.querySelector<HTMLElement>(".splash")!;
splash.querySelector(".splash__version")!.textContent = `v${__APP_VERSION__}`;

async function launch() {
  if (posterWindow) {
    splash.classList.add("splash--window");
    await showSplash(splash);
    await invoke("splash_finished");
    return;
  }
  if (desktop) {
    // The hidden workspace owns the queue so closing the poster cannot
    // interrupt discovery or discard the running job.
    splash.hidden = true;
    void import("./lib/weightDiscovery").then(({ startWeightDiscovery }) => startWeightDiscovery())
      .catch((error) => console.error("Could not start local weight search", error));
  }
  const [mount] = await Promise.all([
    import("./main").then(({ prepareApp }) => prepareApp()),
    desktop ? invoke("wait_for_splash") : showSplash(splash),
  ]);
  mount();
  if (desktop) await invoke("show_main_window");
}

void launch().catch((error) => {
  console.error("Slopus failed to start", error);
  splash.hidden = false;
  splash.querySelector('[role="status"]')!.textContent = "Could not start Slopus";
  splash.querySelector(".splash__track")!.remove();
  const retry = document.createElement("button");
  retry.className = "secondary-button";
  retry.textContent = "Retry";
  retry.onclick = () => window.location.reload();
  splash.querySelector(".splash__identity")!.append(retry);
  if (desktop && !posterWindow) void invoke("show_main_window");
});
