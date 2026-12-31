import { NewsRichBody } from "@/components/news/news-rich-body";
import { formatAdminDate } from "@/lib/format-admin-date";
import { AdminContentDetailLayout } from "@/components/admin/admin-content-detail-layout";
import { withListReturn } from "@/components/admin/with-list-return";
import { getAdminListReturnHref } from "@/lib/admin-list-return";
import { normalizeAdminNewsPage } from "@/features/news/news.pagination";
import { AdminSectionNavigation } from "@/components/admin/admin-section-navigation";
import { SemanticStatusBadge, type SemanticStatusTone } from "@/components/ui/semantic-status-badge";
import type { NewsPublicationStatus, NewsApprovalStatus } from "@/features/news/news.types";
import { hasAdminPermission } from "@/features/admin-auth/admin-authorization";
import { getCurrentAdmin } from "@/features/admin-auth/admin-auth.service";
import type { Metadata } from "next";
import Link from "next/link";
import { AdminAuditHistory } from "@/components/admin/admin-audit-history";
import { AdminDirectPublishForm } from "@/components/admin/admin-direct-publish-form";
import { AdminContentDeleteForm } from "@/components/admin/admin-content-delete-form";
import { AdminDetailHeader } from "@/components/admin/admin-detail-header";
import { AdminStatusSummary } from "@/components/admin/admin-status-summary";
import { AdminWorkflowPanel } from "@/components/admin/admin-workflow-panel";
import { notFound } from "next/navigation";

import { AdminNewsReviewRequestForm } from "@/components/admin/admin-news-review-request-form";
import { AdminNewsReviewDecisionForm } from "@/components/admin/admin-news-review-decision-form";
import { AdminNewsPublishForm } from "@/components/admin/admin-news-publish-form";
import { AdminNewsPublicationStateForm } from "@/components/admin/admin-news-publication-state-form";
import { AdminNewsMediaForm } from "@/components/admin/admin-news-media-form";
import { listAdminPublicGalleryCoverOptions } from "@/features/gallery/gallery.admin-repository";
import { findPublicGalleryCoverById } from "@/features/gallery/gallery.repository";
import { ObjectId } from "mongodb";
import { listAdminNewsAuditHistory } from "@/features/news/news.audit-repository";
import { findAdminNewsPostById } from "@/features/news/news.admin-repository";
import {
  getNewsApprovalStatusLabel,
  getNewsCategoryLabel,
  getNewsPublicationStatusLabel,
  getNewsManagementStatusLabel,
  getNewsRevisionLabel,
} from "@/features/news/news.types";

const publicationTone = {
  draft: "neutral",
  review: "warning",
  published: "success",
  archived: "neutral",
} satisfies Record<NewsPublicationStatus, SemanticStatusTone>;

const approvalTone = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
} satisfies Record<NewsApprovalStatus, SemanticStatusTone>;

export const metadata: Metadata = {
  title: "소식 상세 관리",
  robots: { index: false, follow: false },
};

function DateValue({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{formatAdminDate(value)}</time> : <>게시일 미설정</>;
}

export default async function AdminNewsDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const backHref = getAdminListReturnHref("/admin/news", (await searchParams).returnTo, normalizeAdminNewsPage);
  const { id } = await params;
  const post = await findAdminNewsPostById(id);
  if (!post) notFound();
  const admin = await getCurrentAdmin();
  const simpleManagement = admin?.role === "admin" && !post.isRevision &&
    !(post.publicationStatus === "review" && post.approvalStatus === "pending");
  const editable = post.isEditable && !post.bodyDocumentInvalid;
  const canUpdate = Boolean(admin && hasAdminPermission(admin, "content.update"));
  const canRevise = post.canStartRevision && canUpdate && Boolean(admin && hasAdminPermission(admin, "content.publish"));
  const canDelete = Boolean(admin && hasAdminPermission(admin, "content.delete"));
  const canRequestReview = Boolean(!simpleManagement && admin && hasAdminPermission(admin, "content.request_review"));
  const canDecideReview = Boolean(!simpleManagement && admin && hasAdminPermission(admin, "content.decide_review"));
  const canPublish = Boolean(!simpleManagement && admin && hasAdminPermission(admin, "content.publish"));
  const canDirectPublish = Boolean(admin && hasAdminPermission(admin, "content.direct_publish"));
  const auditHistory = await listAdminNewsAuditHistory({ contentId: post.id });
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
          backLabel="소식 관리로 돌아가기"
          eyebrow={`소식 · ${getNewsCategoryLabel(post.category)}`}
          title={post.title}
          actions={
            <>
              {editable && canUpdate ? (
                <Link
                  href={withListReturn(`/admin/news/${post.id}/edit`, backHref)}
                  className="inline-flex min-h-11 items-center rounded-control bg-primary px-5 py-2 font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  게시물 수정
                </Link>
              ) : null}
              {post.isPubliclyVisible ? (
                <Link
                  href={`/news/${post.slug}`}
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
            { label: "게시 상태", value: <SemanticStatusBadge tone={publicationTone[post.publicationStatus]}>{post.isRevision ? getNewsRevisionLabel(post.publicationStatus, post.approvalStatus) : simpleManagement ? getNewsManagementStatusLabel(post.publicationStatus) : getNewsPublicationStatusLabel(post.publicationStatus)}</SemanticStatusBadge> },
            ...(!simpleManagement ? [{ label: "승인 상태", value: <SemanticStatusBadge tone={approvalTone[post.approvalStatus]}>{getNewsApprovalStatusLabel(post.approvalStatus)}</SemanticStatusBadge> }] : []),
            { label: "공개 여부", value: <SemanticStatusBadge tone={post.isPubliclyVisible ? "success" : "neutral"}>{post.isPubliclyVisible ? "공개 중" : "비공개"}</SemanticStatusBadge>, emphasized: true },
            { label: "최근 수정", value: <DateValue value={post.updatedAt} /> },
          ]}
        />
      }
      navigation={
        <AdminSectionNavigation
          items={[
            { id: "admin-news-content-heading", label: "내용" },
            { id: "news-media-heading", label: "미디어 관리" },
            ...((simpleManagement ? post.canAdminPublish : post.canDirectPublish) && canDirectPublish
              ? [{ id: "admin-news-direct-publish-heading", label: "바로 게시" }]
              : []),
            ...(post.canRequestReview && canRequestReview
              ? [{ id: "admin-news-request-review-heading", label: isRejectedDraft || post.isRevision ? "재검토 요청" : "검토 요청" }]
              : []),
            ...(post.canDecideReview && canDecideReview
              ? [{ id: "admin-news-decide-review-heading", label: "검토 결과 처리" }]
              : []),
            ...(post.canPublish && canPublish ? [{ id: "admin-news-publish-heading", label: "게시" }] : []),
            ...(canRevise ? [{ id: "news-revision-heading", label: "수정용 초안으로 전환" }] : []),
            ...(post.canManagePublicationState && (simpleManagement || canPublish)
              ? [{ id: "admin-news-publication-state-heading", label: "게시 상태 변경" }]
              : []),
            { id: "admin-news-management-heading", label: "관리 정보" },
            ...(canDelete ? [{ id: "delete-content-heading", label: "콘텐츠 삭제" }] : []),
            { id: "admin-audit-history-heading", label: "수정 이력" },
          ]}
        />
      }
    >
      {post.bodyDocumentInvalid ? <p role="alert" className="admin-notice">저장된 본문 서식을 확인할 수 없어 일반 텍스트로 표시합니다. 편집 전에 확인이 필요합니다.</p> : null}
      {post.isRevision && editable ? (
        <aside className="admin-notice">수정용 초안입니다. 수정 후 다시 검토를 요청해 주세요. 승인만으로 공개되지 않습니다.</aside>
      ) : null}
      {!editable ? (
        <aside className="admin-notice">
          {isPendingReview ? (
            <>
              <p className="font-semibold">검토 요청된 게시물입니다.</p>
              <p className="mt-2 text-small text-muted-foreground">검토 중에는 내용 수정이 잠겨 있습니다.</p>
            </>
          ) : post.canStartRevision ? (
            <p>비공개로 전환된 소식입니다. 내용 변경 없이 재게시하거나 수정용 초안으로 전환할 수 있습니다.</p>
          ) : !post.isRevision && post.publicationStatus === "review" && post.approvalStatus === "approved" ? (
            <p>현재 버전의 게시 중단 이력을 확인할 수 없어 수정용 초안으로 전환할 수 없습니다. 기존 게시물이라면 공개하지 말고 담당자에게 이력 확인을 요청해 주세요.</p>
          ) : isApprovedReview ? (
            <>
              <p className="font-semibold">검토 승인이 완료된 게시물입니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                최종 공개 내용을 확인한 뒤 아래 게시 절차를 진행해 주세요.
              </p>
            </>
          ) : post.canManagePublicationState ? (
            <>
              <p className="font-semibold">현재 홈페이지에 공개 중인 게시물입니다.</p>
              <p className="mt-2 text-small text-muted-foreground">
                수정하려면 먼저 비공개 전환 또는 게시 중단 후 수정용 초안으로 전환해 주세요.
              </p>
            </>
          ) : isArchived ? (
            <>
              <p className="font-semibold">보관된 게시물입니다.</p>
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

      {!simpleManagement && isRejectedDraft ? (
        <aside className="admin-notice">
          <p className="font-semibold">검토 결과 반려된 게시물입니다.</p>
          <p className="mt-2 text-small text-muted-foreground">내용을 수정한 뒤 다시 검토를 요청할 수 있습니다.</p>
        </aside>
      ) : null}

      <section aria-labelledby="admin-news-content-heading" className="space-y-6">
        <h2 id="admin-news-content-heading" className="text-heading font-bold">
          내용
        </h2>
        <div>
          <h3 className="font-bold">요약</h3>
          <p className="mt-2 whitespace-pre-wrap break-words">{post.summary}</p>
        </div>
        <div>
          <h3 className="font-bold">본문</h3>
          <div className="mt-2 space-y-4">
            {post.bodyDocument ? <NewsRichBody bodyDocument={post.bodyDocument} images={{ domain: "news", owner: post.id, sizes: post.bodyImageSizes, admin: true }} /> : post.body.map((paragraph, index) => (
              <p key={index} className="whitespace-pre-wrap break-words">
                {paragraph}
              </p>
            ))}
          </div>
        </div>
      </section>

      <AdminNewsMediaForm
        returnTo={backHref}
        newsId={post.id}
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
                downloadUrl: `/api/admin/news/${post.id}/attachment`,
              }
            : null
        }
      />

      {(simpleManagement ? post.canAdminPublish : post.canDirectPublish) && canDirectPublish ? (
        <AdminWorkflowPanel
          id="admin-news-direct-publish-heading"
          title={post.canStartRevision || post.publishedAt ? "재게시" : "게시하기"}
          description={
            <>
              <p>
                시스템 관리자는 별도의 검토·승인 단계를 거치지 않고 현재 게시물을 즉시 공개할 수 있습니다.
                <br />
                내용을 변경하지 않고 게시합니다. 저장된 게시일이 있으면 유지됩니다.
              </p>
            </>
          }
        >
          <AdminDirectPublishForm
            returnTo={backHref}
            id={post.id}
            endpoint={`/api/admin/news/${post.id}/direct-publish`}
            expectedUpdatedAt={post.updatedAt}
            contentLabel="게시물"
            submitLabel={post.canStartRevision || post.publishedAt ? "재게시" : "게시하기"}
          />
        </AdminWorkflowPanel>
      ) : null}

      {post.canRequestReview && canRequestReview ? (
        <AdminWorkflowPanel
          id="admin-news-request-review-heading"
          title={isRejectedDraft || post.isRevision ? "재검토 요청" : "검토 요청"}
          description={
            <>
              {!simpleManagement && isRejectedDraft ? (
                <p>
                  반려 사항을 반영한 뒤 다시 검토 중 상태로 전환합니다.
                  <br />
                  재검토 요청 시 승인 상태는 다시 승인 대기로 변경됩니다.
                </p>
              ) : (
                <p>
                  검토 요청 후 게시 상태가 검토 중으로 변경되며 내용 수정이 잠깁니다.
                  <br />이 작업만으로 게시물이 승인되거나 공개되지는 않습니다.
                </p>
              )}
            </>
          }
        >
          <AdminNewsReviewRequestForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {post.canDecideReview && canDecideReview ? (
        <AdminWorkflowPanel
          id="admin-news-decide-review-heading"
          title="검토 결과 처리"
          description={
            <>
              <p>
                승인은 검토 완료 상태만 기록하며 게시물을 공개하지 않습니다.
                <br />
                반려하면 수정 가능한 초안으로 돌아가며 다시 검토를 요청할 수 있습니다.
              </p>
            </>
          }
        >
          <AdminNewsReviewDecisionForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {post.canPublish && canPublish ? (
        <AdminWorkflowPanel
          id="admin-news-publish-heading"
          title="게시"
          description={
            <>
              <p>
                게시하면 현재 승인된 내용이 즉시 공개 뉴스 목록과 상세 페이지에 표시됩니다.
                <br />
                게시 후 내용 수정과 게시 중단은 별도 상태 전환이 필요합니다.
              </p>
            </>
          }
        >
          <AdminNewsPublishForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {canRevise ? (
        <AdminWorkflowPanel id="news-revision-heading" title="내용 수정"
          description="내용이나 첨부파일을 수정하려면 수정용 초안으로 전환해 주세요. 기존 승인이 초기화되며 수정 후 재승인이 필요합니다.">
          <AdminNewsPublicationStateForm revision postId={post.id} expectedUpdatedAt={post.updatedAt} />
        </AdminWorkflowPanel>
      ) : null}

      {post.canManagePublicationState && (simpleManagement || canPublish) ? (
        <AdminWorkflowPanel
          id="admin-news-publication-state-heading"
          title={simpleManagement ? "비공개 전환" : "게시 상태 변경"}
          description={
            <>
              <p>
                {simpleManagement ? "비공개로 전환하면 공개 목록과 상세에서 제외됩니다. 내용과 첨부파일은 유지되며 수정하려면 수정용 초안으로 전환해야 합니다." : "게시 중단은 공개를 종료한 뒤 다시 게시할 수 있는 승인 완료 상태로 되돌립니다."}
                {!simpleManagement ? <><br />보관은 공개를 종료하고 현재 작업 범위에서 복구할 수 없는 보관 상태로 전환합니다.</> : null}
              </p>
            </>
          }
        >
          <AdminNewsPublicationStateForm returnTo={backHref} postId={post.id} expectedUpdatedAt={post.updatedAt} simpleManagement={simpleManagement} />
        </AdminWorkflowPanel>
      ) : null}

      <section aria-labelledby="admin-news-management-heading" className="admin-section">
        <h2 id="admin-news-management-heading" className="text-heading font-bold">관리 정보</h2>
        <dl className="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <dt className="text-small font-semibold text-muted-foreground">게시일</dt>
            <dd className="mt-1"><DateValue value={post.publishedAt} /></dd>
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
            endpoint={`/api/admin/news/${post.id}/delete`}
            expectedUpdatedAt={post.updatedAt}
          />
        </section>
      ) : null}

      <AdminAuditHistory items={auditHistory} />
    </AdminContentDetailLayout>
  );
}
