"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { showSuccessToast } from "@/lib/toast";

const feedbackKeys = [
  "created",
  "updated",
  "saved",
  "deleted",
  "restored",
  "reviewRequested",
  "published",
  "directPublished",
  "mediaUpdated",
  "decision",
  "approved",
  "rejected",
  "archived",
  "decided",
  "reviewed",
  "unpublished",
  "transition",
  "sessionsRevoked",
] as const;

const contentMessages = {
  news: { created: "소식을 임시저장했습니다.", subject: "소식", object: "소식을" },
  programs: { created: "프로그램 초안을 저장했습니다.", subject: "프로그램", object: "프로그램을" },
  gallery: { created: "활동사진 초안을 저장했습니다.", subject: "활동사진", object: "활동사진을" },
  transparency: { created: "자료공개 문서의 초안을 저장했습니다.", subject: "자료공개 문서", object: "자료공개 문서를" },
};

const siteContentSavedMessages = new Map([
  ["greeting", "시설장 인사말을 저장했습니다."],
  ["facility-overview", "시설 안내를 저장했습니다."],
  ["contact-information", "시설 연락처 정보를 저장했습니다."],
  ["donation-guidance", "후원 안내를 저장했습니다."],
  ["inquiry-email-settings", "문의 답변 이메일 설정을 저장했습니다."],
]);

export function getSuccessMessage(pathname: string, query: URLSearchParams): string | null {
  const [, , section, item, detailId] = pathname.split("/");
  const content = Object.hasOwn(contentMessages, section)
    ? contentMessages[section as keyof typeof contentMessages]
    : undefined;
  const subject = content?.subject ?? "게시물";
  const subjectObject = content?.object ?? "게시물을";
  const isContentDetail = /^\/admin\/(news|programs)\/[^/]+$/.test(pathname);

  if (query.get("deleted") === "1") return "콘텐츠를 휴지통으로 이동했습니다.";
  if (query.get("restored") === "1") return "콘텐츠를 안전한 초안으로 복구했습니다.";
  if (section === "admin-users") {
    if (query.get("created") === "1") return "관리자 계정을 생성했습니다.";
    if (query.get("updated") === "1") return "관리자 계정 정보를 저장했습니다.";
    if (query.get("sessionsRevoked") === "1") return "관리자 계정의 로그인 세션을 해제했습니다.";
  }
  if (section === "inquiries" && query.get("updated") === "1") return "문의 처리 정보를 저장했습니다.";
  if (section === "donations" && query.get("saved") === "1") return "후원금 기록을 저장했습니다.";
  if (section === "donors" && query.get("saved") === "1") return "후원자 정보를 저장했습니다.";
  if (section === "site-content" && query.get("saved") === "1") {
    if (item === "spaces" && detailId) return "시설 공간 정보를 저장했습니다.";
    if (item === "people" && detailId) return "구성원 정보를 저장했습니다.";
    return siteContentSavedMessages.get(item) ?? "공식 콘텐츠를 저장했습니다.";
  }
  if (query.get("mediaUpdated") === "1") return "대표 이미지 또는 첨부파일을 저장했습니다.";
  if (query.get("created") === "1") return content?.created ?? "새 게시물을 저장했습니다.";
  if (query.get("updated") === "1") return `${subject}의 변경 사항을 저장했습니다.`;
  if (query.get("reviewRequested") === "1" || query.get("reviewed") === "1" || query.get("transition") === "review") return "검토 요청을 완료했습니다.";
  if (query.get("decision") === "approved") return "검토를 승인했습니다.";
  if (query.get("decision") === "rejected") return "검토를 반려했습니다.";
  if (query.get("approved") === "1") return "검토를 승인했습니다.";
  if (query.get("rejected") === "1") return "검토를 반려했습니다.";
  if (query.get("decided") === "1" || query.get("transition") === "decision") return "검토 결과를 저장했습니다.";
  if (query.get("directPublished") === "1" || query.get("published") === "1" || query.get("transition") === "publish") {
    return `${subjectObject} 게시했습니다.`;
  }
  if ((isContentDetail && query.get("publication") === "unpublished") || query.get("unpublished") === "1") {
    return section === "news" ? "소식을 비공개로 전환했습니다." : `${subject}의 게시를 중단했습니다.`;
  }
  if ((isContentDetail && query.get("publication") === "archived") || query.get("archived") === "1") {
    return `${subjectObject} 보관 상태로 전환했습니다.`;
  }
  if (query.get("transition") === "publication") return "게시 상태를 변경했습니다.";
  if (query.get("transition") === "withdraw-consent") return "공개 동의 철회를 반영했습니다.";
  return null;
}

export function AdminSuccessToast() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const lastHandled = useRef("");

  useEffect(() => {
    const signature = `${pathname}?${searchParams.toString()}`;
    if (signature === lastHandled.current) return;

    const query = new URLSearchParams(searchParams.toString());
    const message = getSuccessMessage(pathname, query);
    if (!message) return;

    lastHandled.current = signature;
    showSuccessToast(message);
    feedbackKeys.forEach((key) => query.delete(key));
    if (/^\/admin\/(news|programs)\/[^/]+$/.test(pathname)) query.delete("publication");
    const cleanUrl = query.size > 0 ? `${pathname}?${query.toString()}` : pathname;
    window.history.replaceState(window.history.state, "", cleanUrl);
  }, [pathname, searchParams]);

  return null;
}
