import { showSplash } from "./lib/splash";

// React replaces the splash inside #root on its first commit, preserving
// the saved window geometry and avoiding a blank frame during the handoff.
const splash = document.querySelector<HTMLElement>(".splash")!;
splash.querySelector(".splash__version")!.textContent = `v${__APP_VERSION__}`;

if ("__TAURI_INTERNALS__" in window) {
  void import("./lib/weightDiscovery").then(({ startWeightDiscovery }) => startWeightDiscovery())
    .catch((error) => console.error("Could not start local weight search", error));
}

showSplash(splash)
  .then(() => import("./main"))
  .catch((error) => {
    console.error("Slopus failed to start", error);
    splash.querySelector('[role="status"]')!.textContent = "Could not start Slopus";
    splash.querySelector(".splash__track")!.remove();
    const retry = document.createElement("button");
    retry.className = "secondary-button";
    retry.textContent = "Retry";
    retry.onclick = () => window.location.reload();
    splash.querySelector(".splash__identity")!.append(retry);
  });
