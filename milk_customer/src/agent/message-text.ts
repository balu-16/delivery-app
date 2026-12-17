/**
 * Shared streamed-delta join for chat bubbles (agent screen + VoiceOverlay).
 * The server also normalizes spacing at persist time; this repairs the live
 * streaming window so "now.Thanks" never shows mid-stream either.
 */
export function joinMessageDelta(prev: string, delta: string): string {
  if (!prev || !delta) return prev + delta;
  const last = prev[prev.length - 1]!;
  const first = delta[0]!;
  if (!/[.!?।]/.test(last) || !/[A-Z0-9]/.test(first)) return prev + delta;
  // Decimal guard: digit '.' digit (55.00) is not a sentence boundary.
  if (last === '.' && /\d/.test(prev[prev.length - 2] ?? '') && /\d/.test(first)) {
    return prev + delta;
  }
  return `${prev} ${delta}`;
}
