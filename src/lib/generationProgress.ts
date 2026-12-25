export const STARTUP_PROGRESS = 0.08;
const STARTUP_DURATION_MS = 10_000;

/** Drive the loading portion independently of native progress heartbeats. */
export function startProgressRamp(advance: (progress: number) => void) {
  const start = performance.now();
  const timer = window.setInterval(() => {
    const elapsed = performance.now() - start;
    if (elapsed >= STARTUP_DURATION_MS) window.clearInterval(timer);
    advance(STARTUP_PROGRESS * Math.min(1, elapsed / STARTUP_DURATION_MS));
  }, 200);
  return () => window.clearInterval(timer);
}

/** A planned total can arrive during loading, before any steps have run. */
export function generationStepFraction({ step, totalSteps }: { step: number; totalSteps: number }) {
  return step > 0 && totalSteps > 0 ? Math.min(1, step / totalSteps) : 0;
}
