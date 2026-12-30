import { getCurrentAdmin } from "@/features/admin-auth/admin-auth.service";
import { hasAdminPermission } from "@/features/admin-auth/admin-authorization";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { AdminFormPageHeader } from "@/components/admin/admin-form-page-header";
import { AdminProgramDraftForm } from "@/components/admin/admin-program-draft-form";
import { withProgramReturn } from "@/components/admin/program-return";
import { getAdminListReturnHref } from "@/lib/admin-list-return";
import { findAdminProgramPostById, normalizeAdminProgramPage } from "@/features/programs/program.admin-repository";
import { getProgramPublicationStatusLabel } from "@/features/programs/program.types";

export const metadata: Metadata = {
  title: "프로그램 수정",
  robots: { index: false, follow: false },
};

export default async function AdminProgramEditPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const returnTo = getAdminListReturnHref("/admin/programs", (await searchParams).returnTo, normalizeAdminProgramPage);
  const { id } = await params;
  const post = await findAdminProgramPostById(id);
  if (!post) notFound();
  const admin = await getCurrentAdmin();
  if (!admin || !hasAdminPermission(admin, "content.update")) redirect("/admin?forbidden=1");
  const isPendingReview = post.publicationStatus === "review" && post.approvalStatus === "pending";
  const isRejectedDraft = post.publicationStatus === "draft" && post.approvalStatus === "rejected";

  return (
    <div className="admin-editor-layout">
      <AdminFormPageHeader
        backHref={withProgramReturn(`/admin/programs/${post.id}`, returnTo)}
        backLabel="프로그램 상세로 돌아가기"
        eyebrow="프로그램 · 수정"
        title={post.requiresReapproval && post.isEditable ? "수정용 초안 편집" : "프로그램 수정"}
        description={
          <>
            현재 게시 상태는 {getProgramPublicationStatusLabel(post.publicationStatus)}입니다.
          </>
        }
      />

      {!post.isEditable || post.bodyDocumentInvalid ? (
        <aside className="admin-notice">
          {post.bodyDocumentInvalid ? (
            <p role="alert">저장된 본문 서식을 확인할 수 없어 편집을 중단했습니다. 기존 본문은 상세 화면에서 확인할 수 있습니다.</p>
          ) : isPendingReview ? (
            <>
              <p className="font-semibold">검토 중인 프로그램은 내용을 수정할 수 없습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">상세 화면에서 검토 결과를 처리해 주세요.</p>
            </>
          ) : (
            <>
              <p className="font-semibold">현재 게시 상태에서는 내용을 수정할 수 없습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                현재 게시·승인 상태를 상세 화면에서 확인해 주세요.
              </p>
            </>
          )}
          <Link
            href={withProgramReturn(`/admin/programs/${post.id}`, returnTo)}
            className="mt-4 inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            프로그램 상세 보기
          </Link>
        </aside>
      ) : (
        <>
          {isRejectedDraft ? (
            <aside className="max-w-3xl admin-notice">
              <p className="font-semibold">이 프로그램은 검토에서 반려됐습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                내용을 수정해 저장한 뒤 상세 화면에서 재검토를 요청해 주세요.
              </p>
            </aside>
          ) : null}
          <aside aria-labelledby="admin-program-edit-safety-heading" className="max-w-3xl admin-notice">
            <h2 id="admin-program-edit-safety-heading" className="text-heading font-bold">
              저장 전 안전 확인
            </h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-small">
              <li>개인정보·민감정보·내부 행정자료 저장 금지</li>
              <li>공개 권한이 확인되지 않은 정보 저장 금지</li>
              <li>저장 후에도 자동 공개되지 않음</li>
            </ul>
          </aside>
          <section aria-labelledby="admin-program-edit-form-heading">
            <h2 id="admin-program-edit-form-heading" className="sr-only">
              프로그램 초안 수정
            </h2>
            <AdminProgramDraftForm
              requiresReapproval={post.requiresReapproval}
              returnTo={returnTo}
              key={post.updatedAt}
              initialBody={post.body}
              bodyDocument={post.bodyDocument}
              mode="edit"
              programId={post.id}
              expectedUpdatedAt={post.updatedAt}
              pdfEditable={post.isEditable}
              attachment={post.attachment ? {
                label: post.attachment.label,
                byteSize: post.attachment.byteSize,
                originalFileName: post.attachment.originalFileName,
              } : null}
              initialValue={{
                category: post.category,
                slug: post.slug,
                title: post.title,
                summary: post.summary,
                purpose: post.purpose,
                body: post.body.join("\n\n"),
                operationStatusLabel: post.operationStatusLabel ?? "",
                sortOrder: post.sortOrder,
              }}
            />
          </section>
        </>
      )}
    </div>
  );
}
