import { hasAdminPermission } from "@/features/admin-auth/admin-authorization";
import { getCurrentAdmin } from "@/features/admin-auth/admin-auth.service";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { AdminFormPageHeader } from "@/components/admin/admin-form-page-header";
import { AdminNewsDraftForm } from "@/components/admin/admin-news-draft-form";
import { withListReturn } from "@/components/admin/with-list-return";
import { getAdminListReturnHref } from "@/lib/admin-list-return";
import { normalizeAdminNewsPage } from "@/features/news/news.pagination";
import { findAdminNewsPostById } from "@/features/news/news.admin-repository";
import { getNewsPublicationStatusLabel, getNewsManagementStatusLabel } from "@/features/news/news.types";

export const metadata: Metadata = {
  title: "소식 수정",
  robots: { index: false, follow: false },
};

export default async function AdminNewsEditPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const returnTo = getAdminListReturnHref("/admin/news", (await searchParams).returnTo, normalizeAdminNewsPage);
  const { id } = await params;
  const post = await findAdminNewsPostById(id);
  if (!post) notFound();
  const admin = await getCurrentAdmin();
  if (!admin || !hasAdminPermission(admin, "content.update")) redirect("/admin?forbidden=1");
  const simpleManagement = admin.role === "admin";
  const editable = !post.bodyDocumentInvalid && post.isEditable;
  const isPendingReview = post.publicationStatus === "review" && post.approvalStatus === "pending";
  const isRejectedDraft = post.publicationStatus === "draft" && post.approvalStatus === "rejected";

  return (
    <div className="admin-editor-layout">
      <AdminFormPageHeader
        backHref={withListReturn(`/admin/news/${post.id}`, returnTo)}
        backLabel="게시물 상세로 돌아가기"
        eyebrow="소식 · 수정"
        title="소식 수정"
        description={
          <>
            현재 게시 상태는 {simpleManagement ? getNewsManagementStatusLabel(post.publicationStatus) : getNewsPublicationStatusLabel(post.publicationStatus)}입니다.
          </>
        }
      />

      {!editable ? (
        <aside className="admin-notice">
          {post.bodyDocumentInvalid ? (
            <p role="alert">저장된 본문 서식을 확인할 수 없어 편집을 중단했습니다. 기존 본문은 상세 화면에서 확인할 수 있습니다.</p>
          ) : isPendingReview ? (
            <>
              <p className="font-semibold">검토 중인 게시물은 내용을 수정할 수 없습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">상세 화면에서 검토 결과를 처리해 주세요.</p>
            </>
          ) : (
            <>
              <p className="font-semibold">현재 게시 상태에서는 내용을 수정할 수 없습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                공개 중인 소식은 먼저 비공개로 전환한 뒤 상세 화면에서 수정용 초안으로 전환해 주세요.
              </p>
            </>
          )}
          <Link
            href={withListReturn(`/admin/news/${post.id}`, returnTo)}
            className="mt-4 inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            게시물 상세 보기
          </Link>
        </aside>
      ) : (
        <>
          {!simpleManagement && isRejectedDraft ? (
            <aside className="max-w-3xl admin-notice">
              <p className="font-semibold">이 게시물은 검토에서 반려됐습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                내용을 수정해 저장한 뒤 상세 화면에서 재검토를 요청해 주세요.
              </p>
            </aside>
          ) : null}
          <aside aria-labelledby="admin-news-edit-safety-heading" className="max-w-3xl admin-notice">
            <h2 id="admin-news-edit-safety-heading" className="text-heading font-bold">
              저장 전 안전 확인
            </h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-small">
              <li>개인정보·민감정보·내부 행정자료 저장 금지</li>
              <li>공개 권한이 확인되지 않은 정보 저장 금지</li>
              <li>{post.isRevision ? "수정용 초안입니다. 기존 주소는 유지되며 저장 후 재승인을 받아야 공개할 수 있습니다." : "내용 수정만으로 공개되지 않습니다."}</li>
            </ul>
          </aside>
          <section aria-labelledby="admin-news-edit-form-heading">
            <h2 id="admin-news-edit-form-heading" className="sr-only">
              소식 초안 수정
            </h2>
            <AdminNewsDraftForm
              isRevision={post.isRevision}
              returnTo={returnTo}
              key={post.updatedAt}
              mode="edit"
              simpleManagement={simpleManagement}
              postId={post.id}
              expectedUpdatedAt={post.updatedAt}
              pdfEditable={post.isEditable}
              attachment={post.attachment ? {
                label: post.attachment.label,
                byteSize: post.attachment.byteSize,
                originalFileName: post.attachment.originalFileName,
              } : null}
              initialBody={post.body}
              bodyDocument={post.bodyDocument}
              initialValues={{
                category: post.category,
                slug: post.slug,
                title: post.title,
                summary: post.summary,
                body: post.body.join("\n\n"),
              }}
            />
          </section>
        </>
      )}
    </div>
  );
}
