import { NewsRichBody } from "@/components/news/news-rich-body";
import { formatAdminDate } from "@/lib/format-admin-date";
import { AdminContentDetailLayout } from "@/components/admin/admin-content-detail-layout";
import { withProgramReturn } from "@/components/admin/program-return";
import { getAdminListReturnHref } from "@/lib/admin-list-return";
import { AdminSectionNavigation } from "@/components/admin/admin-section-navigation";
import { SemanticStatusBadge, type SemanticStatusTone } from "@/components/ui/semantic-status-badge";
import type { ProgramPublicationStatus, ProgramApprovalStatus } from "@/features/programs/program.types";
import { AdminAuditHistory } from "@/components/admin/admin-audit-history";
import { AdminContentDeleteForm } from "@/components/admin/admin-content-delete-form";
import { AdminDirectPublishForm } from "@/components/admin/admin-direct-publish-form";
import { AdminDetailHeader } from "@/components/admin/admin-detail-header";
import { AdminStatusSummary } from "@/components/admin/admin-status-summary";
import { AdminWorkflowPanel } from "@/components/admin/admin-workflow-panel";
import { getCurrentAdmin } from "@/features/admin-auth/admin-auth.service";
import { hasAdminPermission } from "@/features/admin-auth/admin-authorization";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminProgramPublicationStateForm } from "@/components/admin/admin-program-publication-state-form";
import { AdminProgramPublishForm } from "@/components/admin/admin-program-publish-form";
import { AdminProgramReviewDecisionForm } from "@/components/admin/admin-program-review-decision-form";
import { AdminProgramMediaForm } from "@/components/admin/admin-program-media-form";
import { listAdminPublicGalleryCoverOptions } from "@/features/gallery/gallery.admin-repository";
import { findPublicGalleryCoverById } from "@/features/gallery/gallery.repository";
import { ObjectId } from "mongodb";
import { AdminProgramReviewRequestForm } from "@/components/admin/admin-program-review-request-form";
import { findAdminProgramPostById, normalizeAdminProgramPage } from "@/features/programs/program.admin-repository";
import { listAdminProgramAuditHistory } from "@/features/programs/program.audit-repository";
import {
  getProgramApprovalStatusLabel,
  getProgramCategoryLabel,
  getProgramPublicationStatusLabel,
} from "@/features/programs/program.types";

const publicationTone = {
  draft: "neutral",
  review: "warning",
  published: "success",
  archived: "neutral",
} satisfies Record<ProgramPublicationStatus, SemanticStatusTone>;

const approvalTone = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
} satisfies Record<ProgramApprovalStatus, SemanticStatusTone>;

export const metadata: Metadata = {
  title: "프로그램 상세",
  robots: { index: false, follow: false },
};

function DateValue({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{formatAdminDate(value)}</time> : <>게시일 미설정</>;
}

export default async function AdminProgramDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const backHref = getAdminListReturnHref("/admin/programs", (await searchParams).returnTo, normalizeAdminProgramPage);
  const { id } = await params;
  const post = await findAdminProgramPostById(id);
  if (!post) notFound();
  const admin = await getCurrentAdmin();
  const canUpdate = Boolean(admin && hasAdminPermission(admin, "content.update"));
  const canDelete = Boolean(admin && hasAdminPermission(admin, "content.delete"));
  const canRequestReview = Boolean(admin && hasAdminPermission(admin, "content.request_review"));
  const canDecideReview = Boolean(admin && hasAdminPermission(admin, "content.decide_review"));
  const canPublish = Boolean(admin && hasAdminPermission(admin, "content.publish"));
  const canRevise = post.canStartRevision && canUpdate && canPublish;
  const canDirectPublish = Boolean(admin && hasAdminPermission(admin, "content.direct_publish"));
  const auditHistory = await listAdminProgramAuditHistory({ contentId: post.id });
  const coverOptions = await listAdminPublicGalleryCoverOptions();
  const publicCover = post.coverGalleryItemId
    ? await findPublicGalleryCoverById(new ObjectId(post.coverGalleryItemId))
    : null;
  const isPendingReview = post.publicationStatus === "review" && post.approvalStatus === "pending";
  const isApprovedReview =
    post.publicationStatus === "review" && post.approvalStatus === "approved" && post.publishedAt === null;
  const isRejectedDraft =
    post.publicationStatus === "draft" && post.approvalStatus === "rejected" && post.publishedAt === null;
  const isArchived = post.publicationStatus === "archived" && post.approvalStatus === "approved";

  return (
    <AdminContentDetailLayout
      header={
        <AdminDetailHeader
          backHref={backHref}
          backLabel="프로그램 관리로 돌아가기"
          eyebrow={`프로그램 · ${getProgramCategoryLabel(post.category)}`}
          title={post.title}
          actions={
            <>
              {post.isEditable && canUpdate ? (
                <Link
                  href={withProgramReturn(`/admin/programs/${post.id}/edit`, backHref)}
                  className="inline-flex min-h-11 items-center rounded-control bg-primary px-5 py-2 font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  프로그램 수정
                </Link>
              ) : null}
              {post.isPubliclyVisible ? (
                <Link
                  href={`/life/programs/${post.slug}`}
                  className="inline-flex min-h-11 items-center rounded-control border border-border-strong px-5 py-2 font-semibold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  공개 페이지 보기
                </Link>
              ) : null}
            </>
          }
        />
      }
      summary={
        <AdminStatusSummary
          items={[
            { label: "게시 상태", value: <SemanticStatusBadge tone={publicationTone[post.publicationStatus]}>{getProgramPublicationStatusLabel(post.publicationStatus)}</SemanticStatusBadge> },
            { label: "승인 상태", value: <SemanticStatusBadge tone={approvalTone[post.approvalStatus]}>{getProgramApprovalStatusLabel(post.approvalStatus)}</SemanticStatusBadge> },
            { label: "공개 여부", value: <SemanticStatusBadge tone={post.isPubliclyVisible ? "success" : "neutral"}>{post.isPubliclyVisible ? "공개 중" : "비공개"}</SemanticStatusBadge>, emphasized: true },
            { label: "최근 수정", value: <DateValue value={post.updatedAt} /> },
          ]}
        />
      }
      navigation={
        <AdminSectionNavigation
          items={[
            { id: "admin-program-content-heading", label: "내용" },
            { id: "program-media-heading", label: "미디어 관리" },
            ...(post.canDirectPublish && canDirectPublish
              ? [{ id: "admin-program-direct-publish-heading", label: "바로 게시" }]
              : []),
            ...(post.canRequestReview && canRequestReview
              ? [{ id: "admin-program-request-review-heading", label: isRejectedDraft || post.requiresReapproval ? "재검토 요청" : "검토 요청" }]
              : []),
            ...(post.canDecideReview && canDecideReview
              ? [{ id: "admin-program-decide-review-heading", label: "검토 결과 처리" }]
              : []),
            ...(post.canPublish && canPublish ? [{ id: "admin-program-publish-heading", label: "게시" }] : []),
            ...(canRevise ? [{ id: "program-revision-heading", label: "수정용 초안으로 전환" }] : []),
            ...(post.canManagePublicationState && canPublish
              ? [{ id: "admin-program-publication-state-heading", label: "게시 상태 변경" }]
              : []),
            { id: "admin-program-management-heading", label: "관리 정보" },
            ...(canDelete ? [{ id: "delete-content-heading", label: "콘텐츠 삭제" }] : []),
            { id: "admin-audit-history-heading", label: "수정 이력" },
          ]}
        />
      }
    >
      {post.isEditable && post.requiresReapproval ? (
        <aside className="admin-notice">수정용 초안입니다. 수정 후 다시 검토를 요청해 주세요. 승인 후 게시할 수 있습니다.</aside>
      ) : null}
      {!post.isEditable ? (
        <aside className="admin-notice">
          {isPendingReview ? (
            <>
              <p className="font-semibold">검토 요청된 프로그램입니다.</p>
              <p className="mt-2 text-small text-muted-foreground">검토 중에는 내용 수정이 잠겨 있습니다.</p>
            </>
          ) : isApprovedReview ? (
            <>
              <p className="font-semibold">{post.canStartRevision ? "게시가 중단된 프로그램입니다." : "검토 승인이 완료된 프로그램입니다."}</p>
              <p className="mt-2 text-small text-muted-foreground">
                최종 공개 내용을 확인한 뒤 아래 게시 절차를 진행해 주세요.
              </p>
            </>
          ) : post.canManagePublicationState ? (
            <>
              <p className="font-semibold">현재 홈페이지에 공개 중인 프로그램입니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                아래에서 게시 중단 또는 보관을 선택할 수 있습니다.
              </p>
            </>
          ) : isArchived ? (
            <>
              <p className="font-semibold">보관된 프로그램입니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                공개 목록과 상세 페이지에는 표시되지 않으며 현재는 보관 해제나 재게시를 지원하지 않습니다.
              </p>
            </>
          ) : (
            <>
              <p className="font-semibold">현재 게시 상태에서는 내용을 수정할 수 없습니다.</p>
              <p className="mt-2 text-small text-muted-foreground">현재 게시·승인 상태를 확인해 주세요.</p>
            </>
          )}
        </aside>
      ) : null}

      {isRejectedDraft ? (
        <aside className="admin-notice">
          <p className="font-semibold">검토 결과 반려된 프로그램입니다.</p>
          <p className="mt-2 text-small text-muted-foreground">내용을 수정한 뒤 다시 검토를 요청할 수 있습니다.</p>
        </aside>
      ) : null}

      <section aria-labelledby="admin-program-content-heading" className="space-y-6">
        <h2 id="admin-program-content-heading" className="text-heading font-bold">
          내용
        </h2>
        <div>
          <h3 className="font-bold">목적</h3>
          <p className="mt-2 whitespace-pre-wrap break-words">{post.purpose}</p>
        </div>
        <div>
          <h3 className="font-bold">요약</h3>
          <p className="mt-2 whitespace-pre-wrap break-words">{post.summary}</p>
        </div>
        <div>
          <h3 className="font-bold">본문</h3>
          <div className="mt-2 space-y-4">
            {post.bodyDocumentInvalid ? <p role="alert" className="text-small text-danger">저장된 본문 서식을 확인할 수 없어 일반 텍스트로 표시합니다.</p> : null}
            {post.bodyDocument ? <NewsRichBody bodyDocument={post.bodyDocument} images={{ domain: "programs", owner: post.id, sizes: post.bodyImageSizes, admin: true }} /> : post.body.map((paragraph, index) => (
              <p key={index} className="whitespace-pre-wrap break-words">
                {paragraph}
              </p>
            ))}
          </div>
        </div>
      </section>

      <AdminProgramMediaForm
        returnTo={backHref}
        programId={post.id}
        expectedUpdatedAt={post.updatedAt}
        editable={post.isEditable && canUpdate}
        readOnlyReason={post.isEditable ? "permission" : "state"}
        currentCover={
          post.coverGalleryItemId
            ? {
                id: post.coverGalleryItemId,
                title: publicCover?.title ?? "공개 불가 활동사진",
                altText: publicCover?.altText ?? "",
                mediaUrl: publicCover?.mediaUrl ?? "",
                publiclyAvailable: Boolean(publicCover),
              }
            : null
        }
        coverOptions={coverOptions}
        currentAttachment={
          post.attachment
            ? {
                label: post.attachment.label,
                originalFileName: post.attachment.originalFileName,
                byteSize: post.attachment.byteSize,
                downloadUrl: `/api/admin/programs/${post.id}/attachment`,
              }
            : null
        }
      />

      {post.canDirectPublish && canDirectPublish ? (
        <AdminWorkflowPanel
          id="admin-program-direct-publish-heading"
          title="바로 게시"
          description={
            <>
              <p>
                시스템 관리자는 별도의 검토·승인 단계를 거치지 않고 현재 프로그램을 즉시 공개할 수 있습니다.
                <br />
                역할을 나눠 검토하려면 아래의 검토 요청 절차를 사용해 주세요.
              </p>
            </>
          }
        >
          <AdminDirectPublishForm
            id={post.id}
            endpoint={`/api/admin/programs/${post.id}/direct-publish`}
            expectedUpdatedAt={post.updatedAt}
            contentLabel="프로그램"
          />
        </AdminWorkflowPanel>
      ) : null}

      {post.canRequestReview && canRequestReview ? (
        <AdminWorkflowPanel
          id="admin-program-request-review-heading"
          title={isRejectedDraft || post.requiresReapproval ? "재검토 요청" : "검토 요청"}
          description={
            <>
              {isRejectedDraft ? (
                <p>
                  반려 사항을 반영한 뒤 다시 검토 중 상태로 전환합니다.
                  <br />
                  재검토 요청 시 승인 상태는 다시 승인 대기로 변경됩니다.
                </p>
              ) : (
                <p>
                  검토 요청 후 게시 상태가 검토 중으로 변경되며 내용 수정이 잠깁니다.
                  <br />이 작업만으로 프로그램이 승인되거나 공개되지는 않습니다.
                </p>
              )}
            </>
          }
        >
          <AdminProgramReviewRequestForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {post.canDecideReview && canDecideReview ? (
        <AdminWorkflowPanel
          id="admin-program-decide-review-heading"
          title="검토 결과 처리"
          description={
            <>
              <p>
                승인은 검토 완료 상태만 기록하며 프로그램을 공개하지 않습니다.
                <br />
                반려하면 수정 가능한 초안으로 돌아가며 다시 검토를 요청할 수 있습니다.
              </p>
            </>
          }
        >
          <AdminProgramReviewDecisionForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {post.canPublish && canPublish ? (
        <AdminWorkflowPanel
          id="admin-program-publish-heading"
          title="게시"
          description={
            <>
              <p>
                게시하면 현재 승인된 내용이 즉시 공개 프로그램 목록과 상세 페이지에 표시됩니다.
                <br />
                게시 후 내용 수정과 게시 중단은 별도 상태 전환이 필요합니다.
              </p>
            </>
          }
        >
          <AdminProgramPublishForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {canRevise ? (
        <AdminWorkflowPanel
          id="program-revision-heading"
          title="내용 수정"
          description="내용이나 사진을 수정하려면 수정용 초안으로 전환해 주세요. 기존 승인이 초기화되며 수정 후 다시 검토와 승인을 받아야 합니다."
        >
          <AdminProgramPublicationStateForm revision postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {post.canManagePublicationState && canPublish ? (
        <AdminWorkflowPanel
          id="admin-program-publication-state-heading"
          title="게시 상태 변경"
          description={
            <>
              <p>
                게시 중단은 공개를 종료한 뒤 다시 게시할 수 있는 승인 완료 상태로 되돌립니다.
                <br />
                보관은 공개를 종료하고 현재 작업 범위에서 복구할 수 없는 보관 상태로 전환합니다.
              </p>
            </>
          }
        >
          <AdminProgramPublicationStateForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      <section aria-labelledby="admin-program-management-heading" className="admin-section">
        <h2 id="admin-program-management-heading" className="text-heading font-bold">관리 정보</h2>
        <dl className="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <dt className="text-small font-semibold text-muted-foreground">게시일</dt>
            <dd className="mt-1"><DateValue value={post.publishedAt} /></dd>
          </div>
          <div>
            <dt className="text-small font-semibold text-muted-foreground">운영 상태</dt>
            <dd className="mt-1">{post.operationStatusLabel ?? "미입력"}</dd>
          </div>
        </dl>
        <details className="mt-5 border-t border-border pt-4">
          <summary className="min-h-11 font-semibold">주소·작성 정보</summary>
          <dl className="mt-4 grid gap-5 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-small font-semibold text-muted-foreground">공개 주소 식별자</dt>
              <dd className="mt-1 break-all">{post.slug}</dd>
            </div>
            <div>
              <dt className="text-small font-semibold text-muted-foreground">목록 표시 순서</dt>
              <dd className="mt-1">{post.sortOrder}</dd>
            </div>
            <div>
              <dt className="text-small font-semibold text-muted-foreground">작성일</dt>
              <dd className="mt-1"><DateValue value={post.createdAt} /></dd>
            </div>
          </dl>
        </details>
      </section>

      {canDelete ? (
        <section aria-labelledby="delete-content-heading" className="rounded-card border-2 border-foreground p-5">
          <h2 id="delete-content-heading" className="text-heading font-bold">
            위험 영역: 콘텐츠 삭제
          </h2>
          <AdminContentDeleteForm
            id={post.id}
            title={post.title}
            endpoint={`/api/admin/programs/${post.id}/delete`}
            expectedUpdatedAt={post.updatedAt}
          />
        </section>
      ) : null}

      <AdminAuditHistory items={auditHistory} />
    </AdminContentDetailLayout>
  );
}
