import { ApiError, newIdempotencyKey } from './http';

/**
 * WC1: persisted idempotency slot per mutation intent.
 *
 * Previously every tap minted a fresh key, so retrying after a lost
 * response booked the operation twice server-side (duplicate COD
 * settlements, stock receipts, ...). The slot reuses the same key while
 * the outcome is uncertain (network error, 5xx, 408, 429) so the server
 * dedupes the retry; it clears on success or a definitive 4xx, and
 * rotates when the payload changed (a genuinely new operation).
 */
const PREFIX = '@dairydirect/mutation:';

function readSlot(intent: string): { fingerprint: string; key: string } | null {
  try {
    const raw = localStorage.getItem(PREFIX + intent);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fingerprint?: unknown; key?: unknown };
    if (typeof parsed.fingerprint === 'string' && typeof parsed.key === 'string' && parsed.key) {
      return { fingerprint: parsed.fingerprint, key: parsed.key };
    }
    return null;
  } catch {
    return null;
  }
}

export function stableMutationKey(intent: string, payload: unknown): string {
  const fingerprint = JSON.stringify(payload ?? null);
  const existing = readSlot(intent);
  if (existing && existing.fingerprint === fingerprint) return existing.key;
  const key = newIdempotencyKey();
  try {
    localStorage.setItem(PREFIX + intent, JSON.stringify({ fingerprint, key }));
  } catch {
    /* storage unavailable: fall back to fresh keys */
  }
  return key;
}

/** Clear the slot on success or definitive rejection; keep it while uncertain. */
export function settleMutationKey(intent: string, error?: unknown): void {
  const definitive =
    error === undefined ||
    (error instanceof ApiError &&
      error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429);
  if (!definitive) return;
  try {
    localStorage.removeItem(PREFIX + intent);
  } catch {
    /* storage unavailable */
  }
}
