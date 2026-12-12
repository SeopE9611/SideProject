const IDEM_TTL_MS = 15 * 60 * 1000;

type CheckoutAttempt = { key: string; sig: string; ts: number; guestProof?: string };
const attempts = new Map<string, CheckoutAttempt>();

export function getCheckoutIdempotencyHeaders(storeKey: string, sig: string, isGuest: boolean) {
  let saved = attempts.get(storeKey);
  try {
    const raw = window.sessionStorage.getItem(storeKey);
    if (raw) saved = JSON.parse(raw) as CheckoutAttempt;
  } catch {
    // Keep retries on the same page safe when storage is unavailable.
  }

  const attempt = saved && typeof saved.key === "string" && saved.key &&
    saved.sig === sig && Date.now() - saved.ts < IDEM_TTL_MS
    ? saved
    : { key: crypto.randomUUID(), sig, ts: Date.now() };

  if (isGuest && !attempt.guestProof) {
    attempt.guestProof = Array.from(crypto.getRandomValues(new Uint8Array(32)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  attempts.set(storeKey, attempt);
  try {
    window.sessionStorage.setItem(storeKey, JSON.stringify(attempt));
  } catch {
    // The in-memory attempt stays available until the page is unloaded.
  }

  return {
    "Idempotency-Key": attempt.key,
    ...(isGuest && attempt.guestProof ? { "Guest-Order-Recovery": attempt.guestProof } : {}),
  };
}

export function clearCheckoutIdempotency(storeKey: string) {
  attempts.delete(storeKey);
  try {
    window.sessionStorage.removeItem(storeKey);
  } catch {}
}
