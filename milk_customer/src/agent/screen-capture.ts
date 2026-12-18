/**
 * Screen-capture registry (Phase 2 hybrid agent).
 *
 * AuthGate (the signed-in shell) registers a capture implementation that
 * photographs the app root view via react-native-view-shot. The screen
 * agent loop calls it once per step and attaches the JPEG to the
 * screen-step request for visual verification. Injection pattern mirrors
 * setAgentNavigator: this module never imports native capture itself, so
 * screens/tests stay loadable without the native module. Any failure
 * (no impl, capture error, empty result) degrades to snapshot-only —
 * capture must never break the loop.
 */

let captureImpl: (() => Promise<string | null>) | null = null;

export function setScreenCapture(fn: (() => Promise<string | null>) | null): void {
  captureImpl = fn;
}

export async function captureScreenJpegBase64(): Promise<string | null> {
  if (!captureImpl) return null;
  try {
    const out = await captureImpl();
    // Floor: garbage/empty frames are useless. Ceiling: the server's
    // 800k-char cap — over-cap frames degrade to snapshot-only here
    // instead of failing the whole step with a 400.
    return out && out.length >= 100 && out.length <= 800000 ? out : null;
  } catch {
    return null;
  }
}
