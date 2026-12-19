/**
 * Returns the browser's actual device-pixel ratio without imposing an
 * artificial render-scale ceiling. Callers may validate the value, but must
 * not silently clamp it to reduce the framebuffer pixel count.
 */
export function getNativePixelRatio(value = globalThis.window?.devicePixelRatio) {
  return Number.isFinite(value) && value > 0 ? value : 1;
}
