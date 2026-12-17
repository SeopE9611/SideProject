"use client";

import { useEffect } from "react";
import type { NicePurchaseFlow as Flow } from "@/lib/payments/nice/purchase-intent";

const STORAGE_KEY = "nice.purchase-browser-proof.v1";
const PROOF_STORE = "browser-proof";
const PROOF_TIMEOUT_MS = 5_000;
const guestFlows: Flow[] = ["checkout_order", "racket_order", "rental_order"];
const attemptKey = (flow: Flow) => `nice.purchase-attempt.v1.${flow}`;

function isBrowserProof(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function getNicePurchaseBrowserProof(): Promise<string> {
  return new Promise((resolve) => {
    let db: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    let finished = false;
    const timeout = setTimeout(fail, PROOF_TIMEOUT_MS);

    function finish(proof: string) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      db?.close();
      // 회원은 서버 인증으로 연결되고, 비회원의 빈 증명은 Prepare에서 거절된다.
      resolve(proof);
    }

    function fail() {
      try {
        transaction?.abort();
      } catch {
        // 이미 종료됐거나 결과를 확인할 수 없는 트랜잭션이다.
      }
      finish("");
    }

    try {
      const open = window.indexedDB.open(STORAGE_KEY, 1);
      open.onblocked = open.onerror = fail;
      open.onupgradeneeded = () => {
        if (finished) {
          open.transaction?.abort();
          return;
        }
        try {
          open.result.createObjectStore(PROOF_STORE);
        } catch {
          open.transaction?.abort();
          fail();
        }
      };
      open.onsuccess = () => {
        db = open.result;
        if (finished) {
          db.close();
          return;
        }

        try {
          const tx = transaction = db.transaction(PROOF_STORE, "readwrite");
          const store = tx.objectStore(PROOF_STORE);
          let proof = "";
          tx.onabort = tx.onerror = fail;
          tx.oncomplete = () => {
            if (finished) return;
            try {
              // 전환 중 구버전 탭이 기록한 다른 유효 증명은 덮어쓰지 않는다.
              const legacy = window.localStorage.getItem(STORAGE_KEY);
              if (isBrowserProof(legacy) && legacy !== proof) return finish("");
              if (legacy !== proof) window.localStorage.setItem(STORAGE_KEY, proof);
              finish(proof);
            } catch {
              finish("");
            }
          };

          const request = store.get(STORAGE_KEY);
          request.onerror = fail;
          request.onsuccess = () => {
            if (finished) return;
            try {
              const stored: unknown = request.result;
              const legacy = window.localStorage.getItem(STORAGE_KEY);
              if (isBrowserProof(stored)) {
                if (isBrowserProof(legacy) && legacy !== stored) return fail();
                proof = stored;
                return;
              }

              if (isBrowserProof(legacy)) {
                proof = legacy;
              } else {
                if (stored !== undefined || legacy !== null ||
                  guestFlows.some((flow) => window.sessionStorage.getItem(attemptKey(flow)) !== null)) return fail();
                proof = Array.from(crypto.getRandomValues(new Uint8Array(32)),
                  (byte) => byte.toString(16).padStart(2, "0")).join("");
              }
              // 요청 콜백 안에서 바로 쓰기를 등록해 같은 트랜잭션에서 확정한다.
              store.put(proof, STORAGE_KEY).onerror = fail;
            } catch {
              fail();
            }
          };
        } catch {
          fail();
        }
      };
    } catch {
      fail();
    }
  });
}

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
