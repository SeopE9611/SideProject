const STORAGE_KEY = "dokkaebi:stringing-nice-submission";

export function readNiceSubmission(): { key: string; applicationId?: string } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    return typeof saved?.key === "string" ? saved : null;
  } catch {
    return null;
  }
}

export async function getNiceSubmissionKey() {
  if (!navigator.locks) return readNiceSubmission()?.key ?? null;
  return navigator.locks.request(STORAGE_KEY, () => {
    const saved = readNiceSubmission();
    if (saved) return saved.key;
    const key = crypto.randomUUID();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ key }));
    return key;
  });
}

export function rememberNiceSubmission(key: string, applicationId: string) {
  if (readNiceSubmission()?.key !== key) return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ key, applicationId }));
}

export function clearCompletedNiceSubmission(applicationId: string) {
  if (readNiceSubmission()?.applicationId === applicationId) localStorage.removeItem(STORAGE_KEY);
}
