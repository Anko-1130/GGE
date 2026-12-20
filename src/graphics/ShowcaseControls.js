/**
 * Keeps the showcase's slow idle orbit cinematic without fighting direct input.
 * User interaction pauses auto-rotation; it resumes after a short idle interval.
 */
export function configureIdleAutoOrbit(controls, { resumeDelayMs = 1800 } = {}) {
  if (!controls || typeof controls.addEventListener !== "function" ||
      typeof controls.removeEventListener !== "function" ||
      typeof controls.dispose !== "function") {
    throw new TypeError("Idle auto-orbit requires OrbitControls-compatible controls.");
  }
  if (!Number.isSafeInteger(resumeDelayMs) || resumeDelayMs < 0 || resumeDelayMs > 30000) {
    throw new RangeError("Idle auto-orbit resume delay must be an integer in [0, 30000].");
  }

  const originalDispose = controls.dispose.bind(controls);
  let resumeHandle = 0;
  let disposed = false;

  const pause = () => {
    if (disposed) return;
    controls.autoRotate = false;
    if (resumeHandle) clearTimeout(resumeHandle);
    resumeHandle = 0;
  };
  const scheduleResume = () => {
    if (disposed) return;
    if (resumeHandle) clearTimeout(resumeHandle);
    resumeHandle = setTimeout(() => {
      resumeHandle = 0;
      if (!disposed) controls.autoRotate = true;
    }, resumeDelayMs);
  };

  controls.addEventListener("start", pause);
  controls.addEventListener("end", scheduleResume);
  controls.dispose = () => {
    if (disposed) return;
    disposed = true;
    if (resumeHandle) clearTimeout(resumeHandle);
    resumeHandle = 0;
    controls.removeEventListener("start", pause);
    controls.removeEventListener("end", scheduleResume);
    originalDispose();
  };

  return controls;
}
