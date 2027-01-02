"use client";

import { createContext, useContext, useRef, useState } from "react";

export const AdminEditor = createContext<string | null>(null);

export function AdminLoginLink() {
  return <a className="font-bold underline" href="/admin/login" target="_blank" rel="noopener noreferrer">다시 로그인(새 탭)</a>;
}

export function useAdminFormRequest() {
  const editor = useContext(AdminEditor);
  const [originalEditor] = useState(editor);
  const [status, setStatus] = useState<number | null>(null);
  const submittingRef = useRef(false);
  const submitting = {
    isActive: () => submittingRef.current,
    begin() {
      submittingRef.current = true;
    },
    end() {
      submittingRef.current = false;
    },
  };

  async function send(url: string, init: RequestInit) {
    if (!originalEditor || !url.startsWith("/api/admin/")) throw new Error("관리자 요청을 확인할 수 없습니다.");
    const headers = new Headers(init.headers);
    headers.set("X-Admin-Editor", originalEditor);
    return fetch(url, { ...init, headers });
  }

  async function request(url: string, init: RequestInit) {
    setStatus(null);
    const response = await send(url, init);
    return checkStatus(response) ? response : null;
  }

  function checkStatus(response: Response) {
    const blocked = [401, 403, 404].includes(response.status);
    setStatus(blocked ? response.status : null);
    return !blocked;
  }

  const notice = status && (
    <p role="alert" className="text-safe-wrap border-l-4 border-danger bg-danger-soft p-4 font-semibold text-danger">
      {status === 401 ? <>로그인이 만료되어 이번 요청이 처리되지 않았습니다. 이 화면을 유지한 채 같은 계정으로 <AdminLoginLink /> 후 여기서 다시 시도해 주세요.</>
        : status === 403 ? <>권한이 없거나 로그인 계정이 바뀌어 이번 요청이 거부됐습니다. 기존 계정과 권한을 확인해 주세요. <AdminLoginLink /></>
        : "저장할 대상을 찾을 수 없습니다. 다른 탭에서 현재 상태를 확인해 주세요."}
    </p>
  );
  return { request, send, notice, submitting, checkStatus };
}
