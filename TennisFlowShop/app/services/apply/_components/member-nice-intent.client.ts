import type { MemberCardRecoveryItem } from "@/app/features/stringing-applications/api/member-card-recovery";

const INTENT_URL = "/api/applications/stringing/intents";

export type MemberNiceIntent = {
  id: string;
  status: "editing" | "submitted" | "discarded";
  applicationId: string | null;
};

type IntentState = { owner: string; version: number; intent: MemberNiceIntent | null };

export type MemberNiceSnapshot =
  | { owner: string; mode: "legacy" }
  | (IntentState & { mode: "enabled" | "paused"; applications: MemberCardRecoveryItem[]; hasMore: boolean });

function validateState(value: IntentState, owner: string) {
  if (value.owner !== owner || !Number.isSafeInteger(value.version) || value.version < 0 ||
      (value.intent && !/^[a-f\d]{24}$/i.test(value.intent.id))) {
    throw new Error("APPLICATION_ACCESS_REQUIRED");
  }
}

export async function readMemberNiceSnapshot(owner: string, signal: AbortSignal): Promise<MemberNiceSnapshot> {
  const response = await fetch(`${INTENT_URL}?recovery=1`, { credentials: "include", cache: "no-store", signal });
  if (response.status === 401 || response.status === 403) throw new Error("APPLICATION_ACCESS_REQUIRED");
  const data = await response.json();
  if (response.status === 404 && data?.code === "INTENT_DISABLED") return { owner, mode: "legacy" };
  if (!response.ok || (data.mode !== "enabled" && data.mode !== "paused") || !Array.isArray(data.applications)) {
    throw new Error("PAYMENT_CHECK_REQUIRED");
  }
  validateState(data, owner);
  return data;
}

export async function startMemberNiceIntent(owner: string, version: number, signal: AbortSignal) {
  const response = await fetch(INTENT_URL, {
    method: "POST", credentials: "include", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner, expectedVersion: version }),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error("APPLICATION_ACCESS_REQUIRED");
    const error = await response.json().catch(() => null);
    throw new Error(error?.code === "PAYMENT_DISABLED" ? "PAYMENT_DISABLED" : "APPLICATION_LOOKUP_FAILED");
  }
  const data: IntentState & { started: boolean } = await response.json();
  validateState(data, owner);
  if (data.version < version || data.started !== (response.status === 201) ||
      (data.started && (data.version !== version + 1 || data.intent?.status !== "editing"))) {
    throw new Error("PAYMENT_CHECK_REQUIRED");
  }
  return data;
}

export async function readSavedMemberIntent(owner: string, id: string, signal: AbortSignal) {
  const response = await fetch(`${INTENT_URL}?intentId=${encodeURIComponent(id)}`, {
    credentials: "include", cache: "no-store", signal,
  });
  if (!response.ok) throw new Error("PAYMENT_CHECK_REQUIRED");
  const data: IntentState = await response.json();
  validateState(data, owner);
  if (data.intent?.id !== id) throw new Error("APPLICATION_ACCESS_REQUIRED");
  return data.intent;
}
