"use client";

import { getSuccessMessage } from "@/components/admin/admin-success-toast";
import { Button } from "@/components/ui/button";
import { showSuccessToast } from "@/lib/toast";

const examples = [
  ["소식 임시저장", "/admin/news", "created=1"],
  ["소식 게시", "/admin/news/test1", "directPublished=1"],
  ["프로그램 초안 저장", "/admin/programs", "created=1"],
  ["활동사진 초안 저장", "/admin/gallery/test1", "created=1"],
  ["자료공개 초안 저장", "/admin/transparency/test1", "created=1"],
  ["변경 사항 저장", "/admin/news/test1", "updated=1"],
  ["문의 처리 정보 저장", "/admin/inquiries/test1", "updated=1"],
  ["문의 답변 이메일 설정 저장", "/admin/site-content/inquiry-email-settings", "saved=1"],
] as const;

export function AdminFeedbackPreview() {
  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
      <h1 className="text-2xl font-bold">관리자 성공 알림 미리보기</h1>
      <p>버튼을 선택하면 디자인 검토용 알림이 표시됩니다. 실제 저장이나 게시 요청은 전송되지 않습니다.</p>
      <div className="flex flex-wrap gap-3">
        {examples.map(([label, pathname, query]) => (
          <Button
            key={label}
            type="button"
            variant="outline"
            onClick={() => {
              const message = getSuccessMessage(pathname, new URLSearchParams(query));
              if (message) showSuccessToast(message);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
    </main>
  );
}
