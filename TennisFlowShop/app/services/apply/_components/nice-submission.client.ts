const STORAGE_KEY = "dokkaebi:stringing-nice-submission";
const storageKey = (owner: string) => `${STORAGE_KEY}:${owner}`;

export async function getNiceSubmissionOwner(signal?: AbortSignal): Promise<string | null> {
  const response = await fetch("/api/users/me", { credentials: "include", cache: "no-store", signal });
  if (response.status === 401) return "guest";
  if (!response.ok) return null;
  const user = await response.json();
  return typeof user?.id === "string" ? `member:${user.id}` : null;
}

export function readNiceSubmission(owner?: string): { key: string; applicationId?: string } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(owner ? storageKey(owner) : STORAGE_KEY) ?? "null");
    return typeof saved?.key === "string" ? saved : null;
  } catch {
    return null;
  }
}

export async function getNiceSubmissionKey(owner: string) {
  if (!navigator.locks) return null;
  return navigator.locks.request(storageKey(owner), () => {
    const saved = readNiceSubmission(owner);
    if (saved) return saved.applicationId ? null : saved.key;
    const key = crypto.randomUUID();
    localStorage.setItem(storageKey(owner), JSON.stringify({ key }));
    return key;
  });
}

export async function rememberNiceSubmission(owner: string, key: string, applicationId: string, legacy = false) {
  if (!navigator.locks) return false;
  return navigator.locks.request(storageKey(owner), () => {
    const pending = readNiceSubmission(owner);
    if (pending?.key !== key && !(legacy && !pending && readNiceSubmission()?.key === key)) return false;
    localStorage.setItem(storageKey(owner), JSON.stringify({ key, applicationId }));
    return true;
  });
}

export async function clearCompletedNiceSubmission(owner: string, applicationId: string) {
  if (!navigator.locks) return;
  await navigator.locks.request(storageKey(owner), () => {
    const pending = readNiceSubmission(owner);
    if (pending?.applicationId === applicationId) localStorage.removeItem(storageKey(owner));
    // 이전 버전의 단일 키도 검증된 동일 신청의 종료에 한해 정리한다.
    if (readNiceSubmission()?.applicationId === applicationId ||
        (pending?.applicationId === applicationId && readNiceSubmission()?.key === pending.key)) {
      localStorage.removeItem(STORAGE_KEY);
    }
  });
}
