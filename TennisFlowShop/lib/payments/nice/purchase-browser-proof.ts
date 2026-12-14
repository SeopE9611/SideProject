"use client";

import { useEffect } from "react";
import type { NicePurchaseFlow as Flow } from "@/lib/payments/nice/purchase-intent";

const STORAGE_KEY = "nice.purchase-browser-proof.v1";

export async function getNicePurchaseBrowserProof() {
  function readOrCreate() {
    const previous = window.localStorage.getItem(STORAGE_KEY);
    if (previous && /^[a-f0-9]{64}$/.test(previous)) return previous;
    const created = Array.from(crypto.getRandomValues(new Uint8Array(32)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
    window.localStorage.setItem(STORAGE_KEY, created);
    return created;
  }
  try {
    return navigator.locks ? await navigator.locks.request(STORAGE_KEY, readOrCreate) : readOrCreate();
  } catch {
    // 회원은 서버 인증으로 연결된다. 비회원은 자격 증명 없이는 Prepare가 거절된다.
    return "";
  }
}

const attemptKey = (flow: Flow) => `nice.purchase-attempt.v1.${flow}`;

function readAttempt(flow: Flow): { scope?: string; revision: string } | null {
  const raw = window.sessionStorage.getItem(attemptKey(flow));
  return raw ? JSON.parse(raw) : null;
}

export function getNicePurchaseAttemptHeaders(flow: Flow) {
  const current = readAttempt(flow);
  return { "Nice-Purchase-Start": "1", "Nice-Purchase-Revision": current?.revision ?? "", "Nice-Purchase-Scope": current?.scope ?? "" };
}

export function rememberNicePurchase(flow: Flow, scope?: string, revision?: string) {
  if (!scope || !revision) throw new Error("결제 준비 정보를 확인할 수 없습니다. 다시 결제하기 전에 주문 내역을 확인해주세요.");
  window.sessionStorage.setItem(attemptKey(flow), JSON.stringify({ scope, revision }));
}

export function ClearNicePurchaseOnSuccess({ flow, intent }: { flow: Flow; intent?: { scope: string; revision: string } }) {
  useEffect(() => {
    if (!intent) return;
    try {
      const current = readAttempt(flow);
      if (current?.revision === intent.revision && (!current.scope || current.scope === intent.scope)) {
        window.sessionStorage.removeItem(attemptKey(flow));
      }
    } catch {
      // 저장소 오류 시 이전 결제 상태를 임의로 바꾸지 않는다.
    }
  }, [flow, intent]);
  return null;
}
