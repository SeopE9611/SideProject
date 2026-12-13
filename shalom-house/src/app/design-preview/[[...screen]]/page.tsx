import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { AdminFilterResetLink } from "@/components/admin/admin-filter-reset-link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { AdminInquiryEmailSettingsEditor } from "@/components/admin/admin-inquiry-email-settings-editor";
import { defaultInquiryEmailSettings } from "@/features/inquiries/inquiry-email-settings";
import { AdminWorkbench } from "@/components/admin/admin-workbench";
import { AdminDashboard } from "@/components/admin/admin-dashboard";
import { AdminPageHeader } from "@/components/admin/admin-page-header";
import { AdminInquiryDetail } from "@/components/admin/admin-inquiry-detail";
import { inquiryPrivacyConsentVersion } from "@/features/inquiries/inquiry.types";
import { AdminDetailHeader } from "@/components/admin/admin-detail-header";
import { AdminStickyFormActions } from "@/components/admin/admin-sticky-form-actions";
import { Button } from "@/components/ui/button";
import { AdminFormPageHeader } from "@/components/admin/admin-form-page-header";
import { AdminFilterPanel } from "@/components/admin/admin-filter-panel";
import { AdminStatusSummary } from "@/components/admin/admin-status-summary";
import { AdminWorkflowPanel } from "@/components/admin/admin-workflow-panel";
import { HomeJournal } from "@/components/home/home-journal";
import { AdminFeedbackPreview } from "@/components/design-preview/admin-feedback-preview";
import { AdminPreviewForm } from "@/components/design-preview/admin-preview-form";
import { ContentDetailV2 } from "@/components/design-preview/content-detail-v2";
import { HomeV2Preview } from "@/components/design-preview/home-v2-preview";
import { ContentDetailHeader } from "@/components/layout/content-detail-header";
import {
  defaultFacilityOverviewContent as facilityOverviewFixture,
  defaultContactInformationContent as contactInformationFixture,
} from "@/features/site-content/site-content.defaults";
import samplePhoto from "@/content/fixtures/assets/home-still-life.png";
import sampleLandscape from "@/content/fixtures/assets/landscape.webp";
import samplePortrait from "@/content/fixtures/assets/portrait.webp";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "디자인 검토용 테스트 화면",
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};
const records = [
  { id: "test1", title: "테스트1입니다", status: "작성 중", value: "draft", date: "2026.09.28" },
  { id: "test2", title: "테스트2입니다", status: "검토 중", value: "review", date: "2026.09.27" },
  { id: "test3", title: "테스트3입니다", status: "게시", value: "published", date: "2026.09.26" },
];
const modules: Record<string, string> = {
  news: "소식",
  programs: "프로그램",
  gallery: "활동사진",
  transparency: "자료공개",
  "site-content": "시설 공식 정보",
  inquiries: "문의",
  donations: "후원금",
  donors: "후원자",
  "admin-users": "관리자 계정",
  trash: "휴지통",
};
const contentTasks = ["news", "programs", "gallery", "transparency"].map((key) => ({
  href: `/admin/${key}`,
  title: modules[key],
  description: `${modules[key]} 목록과 작성한 내용을 확인합니다.`,
}));
const operationTasks = ["site-content", "inquiries", "donations", "admin-users"].map((key) => ({
  href: `/admin/${key}`,
  title: modules[key],
  description: `${modules[key]} 관리 화면을 엽니다.`,
}));
const permissions = {
  canRestore: true,
  canManageSiteContent: true,
  canManageInquiries: true,
  canManageDonations: true,
  canManageAdminUsers: true,
};

export default async function DesignPreview({
  params,
  searchParams,
}: {
  params: Promise<{ screen?: string[] }>;
  searchParams: Promise<{ status?: string; pdf?: string | string[]; content?: string | string[]; photo?: string | string[]; data?: string | string[] }>;
}) {
  // Separate presentation-only route. No auth service, repository, storage or mutation API is used.
  if (process.env.VERCEL_ENV !== "preview" && process.env.NODE_ENV !== "development") notFound();
  const screen = (await params).screen ?? [];
  if (screen[0] === "content-detail-v2") {
    return <ContentDetailV2 screen={screen.slice(1)} />;
  }
  const query = await searchParams;
  if (screen[0] === "home-v2") {
    return <HomeV2Preview screen={screen.slice(1)} photo={query.photo !== "none"} empty={query.data === "empty"} realistic={query.content === "realistic"} />;
  }
  const reviewBar = (
    <aside className="design-review-bar">
      <span>디자인 검토용 테스트 화면 · 실제 기관 자료 아님 · 저장 기능 없음</span>
      <div className="flex gap-5">
        <Link href="/design-preview">공개 홈</Link>
        <Link href="/design-preview/admin">관리자</Link>
        <Link href="/">실제 프리뷰</Link>
      </div>
    </aside>
  );
  if (screen.join("/") === "admin/feedback") {
    return <>{reviewBar}<AdminFeedbackPreview /></>;
  }
  if (screen[0] === "admin") {
    const contentArea = screen[1];
    if ((contentArea && !modules[contentArea]) || screen.length > 4 || (screen[3] && screen[3] !== "edit")) notFound();
    const record = records.find((row) => row.id === screen[2]);
    const isEmailSettings = contentArea === "site-content" && screen[2] === "inquiry-email-settings" && screen.length === 3;
    if (screen[2] && screen[2] !== "new" && !record && !isEmailSettings) notFound();
    const base = `/design-preview/admin/${contentArea}`;
    const isEditor = screen[2] === "new" || screen[3] === "edit";
    const isContentEditor = contentTasks.some(({ href }) => href === `/admin/${contentArea}`);
    const showsPublish = contentArea === "news" && !record;
    const hasSamplePdf = showsPublish && query.pdf === "attached";
    const editorFields = isEditor ? (
      <fieldset className="min-w-0 space-y-6">
        <legend className="text-xl font-bold">내용 작성</legend>
        <label htmlFor="preview-content-title" className="grid gap-2">
          제목
          <input
            className="rounded-control border border-border-strong p-3"
            id="preview-content-title"
            required={isContentEditor}
            defaultValue={record?.title ?? "테스트1입니다"}
          />
        </label>
        <label className="grid gap-2">
          분류
          <select className="rounded-control border border-border-strong p-3">
            <option>테스트 분류</option>
          </select>
        </label>
        <label className="grid gap-2">
          요약
          <input className="rounded-control border border-border-strong p-3" defaultValue="테스트입니다." />
        </label>
        <label className="grid gap-2">
          본문
          <textarea
            rows={8}
            className="rounded-control border border-border-strong p-3"
            defaultValue={"테스트1입니다.\n테스트2입니다."}
          />
        </label>
        {showsPublish ? (
          <div className="space-y-2 text-small">
            <p>임시저장은 공개되지 않으며, 게시하면 홈페이지에 공개됩니다.</p>
            {hasSamplePdf ? (
              <p className="text-muted-foreground">PDF를 첨부하려면 임시저장 후 상세 화면에서 게시해 주세요.</p>
            ) : null}
            <Link href={hasSamplePdf ? `${base}/new` : `${base}/new?pdf=attached`} className="institution-link">
              {hasSamplePdf ? "PDF 미첨부 예시 보기" : "PDF 첨부 예시 보기"}
            </Link>
          </div>
        ) : null}
        {isContentEditor ? (
          <div className="space-y-3 border-t border-border pt-4">
            <p className="text-small">
              오류 안내를 확인하려면 안전 확인을 선택하지 않은 상태에서 저장 버튼을 눌러 보세요.
            </p>
            <label htmlFor="preview-content-safety" className="flex items-start gap-2">
              <input id="preview-content-safety" type="checkbox" required className="mt-1" />
              공개하면 안 되는 정보가 없는지 확인했습니다.
            </label>
          </div>
        ) : (
          <div className="flex gap-4 items-center">
            <button
              type="button"
              disabled
              className="rounded-control bg-primary px-6 py-3 text-white opacity-50"
            >
              저장 불가 · 테스트 화면
            </button>
            <Link href={base} className="institution-link">
              목록으로
            </Link>
          </div>
        )}
      </fieldset>
    ) : null;
    return (
      <>
        {reviewBar}
        <AdminWorkbench operator="홍길동 · 테스트 담당자" permissions={permissions} preview>
          {!contentArea ? (
            <AdminDashboard contentTasks={contentTasks} operationTasks={operationTasks} canCreate preview />
          ) : isEmailSettings ? (
            <AdminInquiryEmailSettingsEditor
              content={defaultInquiryEmailSettings}
              updatedAt={null}
              audit={[]}
              backHref={base}
              preview
            />
          ) : isEditor ? (
            <div className="admin-editor-layout">
              <AdminFormPageHeader
                backHref={record ? `${base}/${record.id}` : base}
                backLabel="목록·상세로 돌아가기"
                eyebrow={`${modules[contentArea]} · 테스트`}
                title={`${modules[contentArea]} ${record ? "수정" : "작성"}`}
                description="화면 구성 확인용입니다. 입력 내용은 저장되지 않습니다."
              />
              <section>
                {isContentEditor ? (
                  <AdminPreviewForm>
                    {editorFields}
                    <AdminStickyFormActions cancelHref={record ? `${base}/${record.id}` : base}>
                      <Button type="submit" variant={showsPublish ? "secondary" : "primary"}>
                        {record ? "변경 사항 저장" : showsPublish ? "임시저장" : "초안 저장"}
                      </Button>
                      {showsPublish ? <Button type="submit" value="publish" disabled={hasSamplePdf}>게시하기</Button> : null}
                    </AdminStickyFormActions>
                  </AdminPreviewForm>
                ) : editorFields}
              </section>
            </div>
          ) : contentArea === "inquiries" && (record?.id === "test1" || record?.id === "test2") ? (
            <AdminInquiryDetail
              backHref={base}
              inquiry={{
                reference: record.id === "test1" ? "미리보기-001" : "미리보기-002",
                kind: "visit",
                status: "in_review",
                name: "문의자 예시",
                phone: record.id === "test1" ? "01000000000" : "01012345678901234",
                email: "visitor-preview@example.com",
                message: "시설 방문 상담을 신청하려면 어떤 절차가 필요한지 궁금합니다.\n방문 전에 준비할 자료가 있다면 안내 부탁드립니다.",
                internalNote: "방문 상담 가능 일정을 확인 중입니다.",
                createdAt: "2026-09-28T00:00:00.000Z",
                updatedAt: "2026-09-28T02:00:00.000Z",
                privacyConsentVersion: inquiryPrivacyConsentVersion,
                privacyConsentedAt: "2026-09-28T00:00:00.000Z",
                completedAt: null,
                archivedAt: null,
                deleteAfter: null,
                contactHistoryInvalid: false,
                contactHistory: record.id === "test1" ? [
                  {
                    id: "preview-email",
                    method: "email",
                    result: "email_sent",
                    note: "방문 시 준비할 자료와 접수 방법을 안내했습니다.",
                    adminName: "테스트 담당자",
                    createdAt: "2026-09-28T02:00:00.000Z",
                  },
                  {
                    id: "preview-phone",
                    method: "phone",
                    result: "no_answer",
                    note: "전화 연결이 되지 않아 이메일로 안내하기로 했습니다.",
                    adminName: "테스트 담당자",
                    createdAt: "2026-09-28T01:00:00.000Z",
                  },
                ] : [],
                audit: [{
                  action: "updated",
                  displayName: "테스트 담당자",
                  occurredAt: "2026-09-28T02:00:00.000Z",
                  fromStatus: "received",
                  toStatus: "in_review",
                  changedFields: ["status", "internalNote"],
                }],
              }}
            />
          ) : record ? (
            <div className="admin-detail-layout">
              <AdminDetailHeader
                backHref={base}
                backLabel={`${modules[contentArea]} 목록`}
                eyebrow={`${modules[contentArea]} · 테스트`}
                title={record.title}
                actions={
                  <Link className="action-link" href={`${base}/${record.id}/edit`}>
                    수정 화면 보기 ↗
                  </Link>
                }
              />
              <AdminStatusSummary
                items={[
                  { label: "게시 상태", value: record.status },
                  { label: "승인 상태", value: record.value === "published" ? "승인 완료" : "승인 대기" },
                  { label: "최근 수정", value: record.date },
                  { label: "작성자", value: "홍길동" },
                ]}
              />
              <section>
                <h2 className="text-xl font-bold">내용</h2>
                <p className="my-6 text-muted-foreground">테스트입니다.</p>
                <p className="leading-8">
                  테스트1입니다.
                  <br />
                  테스트2입니다.
                  <br />
                  테스트3입니다.
                </p>
              </section>
              <section>
                <h2 className="text-xl font-bold">사진·첨부</h2>
                <p className="mt-4 text-muted-foreground">등록된 파일이 없습니다.</p>
              </section>
              <AdminWorkflowPanel title="검토·게시" description={<p>상태와 버튼 배치를 확인하는 테스트 화면입니다.</p>}>
                <button type="button" disabled className="mt-4 border border-border-strong p-3 opacity-50">
                  테스트 화면에서는 게시할 수 없습니다.
                </button>
              </AdminWorkflowPanel>
            </div>
          ) : (
            <div className="admin-list-layout">
              <AdminPageHeader
                title={`${modules[contentArea]} 관리`}
                description="테스트 데이터로 목록과 상세 화면을 확인합니다."
                actions={
                  <Link className="action-link" href={`${base}/new`}>
                    새로 작성 +
                  </Link>
                }
              />
              <AdminFilterPanel
                headingId="demo-filter"
                title="보기 조건"
                totalItems={records.filter((row) => !query.status || row.value === query.status).length}
                appliedConditions={[
                  query.status === "draft" && "상태: 작성 중",
                  query.status === "review" && "상태: 검토 중",
                  query.status === "published" && "상태: 게시",
                ]}
                page={1}
                totalPages={1}
              >
                <Form scroll={false} action={base} className="mt-4 grid gap-4">
                  <label>
                    상태
                    <select
                      name="status"
                      key={query.status ?? ""}
                      defaultValue={query.status ?? ""}
                    >
                      <option value="">전체</option>
                      <option value="draft">작성 중</option>
                      <option value="review">검토 중</option>
                      <option value="published">게시</option>
                    </select>
                  </label>
                  <div className="flex gap-3">
                    <button type="submit">
                      적용
                    </button>
                    <AdminFilterResetLink href={base}>
                      초기화
                    </AdminFilterResetLink>
                  </div>
                </Form>
              </AdminFilterPanel>
              <section>
                <h2 className="text-lg font-bold mb-4">{modules[contentArea]} 목록</h2>
                <div className="overflow-x-auto">
                  <table className="demo-data-table">
                    <thead>
                      <tr>
                        <th>제목</th>
                        <th>상태</th>
                        <th>최근 수정</th>
                      </tr>
                    </thead>
                    <tbody>
                      {records
                        .filter((row) => !query.status || row.value === query.status)
                        .map((row) => (
                          <tr key={row.id}>
                            <td>
                              <Link className="institution-link" href={`${base}/${row.id}`}>
                                {row.title}
                              </Link>
                            </td>
                            <td>{row.status}</td>
                            <td>{row.date}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </AdminWorkbench>
      </>
    );
  }
  const publicHeader = (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/design-preview" className="site-wordmark">
          샬롬의집
        </Link>
        <nav className="flex flex-wrap gap-6" aria-label="검토 메뉴">
          <Link href="/about">시설소개</Link>
          <Link href="/life">생활·프로그램</Link>
          <Link href="/news">소식</Link>
          <Link href="/support">함께하기</Link>
        </nav>
      </div>
    </header>
  );
  if (screen.length) {
    if (
      !["news", "programs", "gallery"].includes(screen[0]) ||
      screen.length !== 2 ||
      !records.some((row) => row.id === screen[1])
    )
      notFound();
    const item = records.find((row) => row.id === screen[1])!;
    return (
      <>
        {reviewBar}
        {publicHeader}
        <main>
          <article className="reading-layout">
            <ContentDetailHeader
              title={item.title}
              summary="테스트입니다."
              category="테스트 자료"
              backHref="/design-preview"
              backLabel="테스트 홈으로"
              metadata={[{ label: "게시일", value: item.date, dateTime: item.date.replaceAll(".", "-") }]}
              isDemo
            />
            <div>
              <Image
                src={samplePhoto}
                alt="AI 생성 테스트 이미지. 실제 기관 사진이 아닙니다."
                className="w-full h-auto"
              />
              <p className="py-8 leading-8">
                테스트1입니다.
                <br />
                테스트2입니다.
              </p>
            </div>
          </article>
        </main>
      </>
    );
  }
  return (
    <>
      {reviewBar}
      {publicHeader}
      <main>
        <HomeJournal
          preview
          overview={facilityOverviewFixture}
          contact={contactInformationFixture}
          heroImages={[samplePhoto, sampleLandscape, samplePortrait].map((asset, index) => ({
            src: asset.src,
            alt: index === 0 ? "AI 생성 테스트 이미지. 실제 기관 사진이 아닙니다." : "화면 검증용 테스트 이미지",
            width: asset.width,
            height: asset.height,
            caption: `테스트 사진 ${index + 1} · 실제 기관 사진 아님`,
            href: `/design-preview/gallery/test${index + 1}`,
          }))}
          notices={records.map((row) => ({
            ...row,
            slug: row.id,
            publishedAt: row.date.replaceAll(".", "-"),
            isDemo: true,
          }))}
          activities={[]}
          galleryItems={[samplePhoto, sampleLandscape, samplePortrait].map((asset, index) => ({
            slug: `test${index + 1}`,
            title: `테스트${index + 1}입니다`,
            category: "테스트",
            altText: index === 0 ? "AI 생성 테스트 이미지. 실제 기관 사진이 아닙니다." : "화면 검증용 테스트 이미지",
            activityDate: "2026-09-28",
            mediaSrc: asset.src,
          }))}
          programs={records.map((row) => ({
            slug: row.id,
            title: row.title,
            category: "테스트",
            summary: "테스트입니다.",
          }))}
          documents={[]}
        />
      </main>
    </>
  );
}
