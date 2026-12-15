const MINIMUM_MS = 2_000;

/** Count only visible time after the artwork has had a chance to paint. */
export async function showSplash(splash: HTMLElement): Promise<void> {
  const art = splash.querySelector<HTMLImageElement>(".splash__art")!;
  const fill = splash.querySelector<HTMLElement>(".splash__fill")!;
  try {
    await art.decode();
  } catch {
    // The title and loading bar still work if the image is unavailable.
    art.hidden = true;
  }

  await new Promise<void>((resolve) => {
    let elapsed = 0;
    let previous: number | undefined;
    let frame: number | undefined;
    function tick(now: number) {
      if (previous !== undefined) elapsed += now - previous;
      previous = now;
      fill.style.transform = `scaleX(${Math.min(1, elapsed / MINIMUM_MS)})`;
      if (elapsed < MINIMUM_MS) {
        frame = requestAnimationFrame(tick);
      } else {
        document.removeEventListener("visibilitychange", resume);
        splash.classList.add("splash--starting");
        resolve();
      }
    }
    function resume() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      previous = undefined;
      if (!document.hidden) {
        // The first callback runs before paint. Start timing on the next one.
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(tick); });
      }
    }
    document.addEventListener("visibilitychange", resume);
    resume();
  });
}
