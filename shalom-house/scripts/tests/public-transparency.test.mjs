import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../../src");
const require = createRequire(import.meta.url);
const loaded = new Map();
let collection;
let documentForPage;
const mocks = {
  "server-only": {},
  "cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  "@/lib/mongodb": { getMongoDatabase: async () => ({ collection: () => collection }) },
  "@/features/transparency/transparency.repository": {
    findPublicTransparencyDocumentBySlug: async (slug) =>
      documentForPage?.slug === slug ? documentForPage : null,
  },
  "next/link": ({ children, ...props }) => createElement("a", props, children),
};

function load(path) {
  const file = [path + ".ts", path + ".tsx"].find(existsSync);
  assert.ok(file, path);
  if (loaded.has(file)) return loaded.get(file).exports;
  const entry = { exports: {} };
  loaded.set(file, entry);
  const localRequire = (name) => Object.hasOwn(mocks, name) ? mocks[name]
    : name.startsWith("@/") ? load(resolve(root, name.slice(2)))
    : name.startsWith(".") ? load(resolve(dirname(file), name))
    : require(name);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  new Function("require", "module", "exports", code)(localRequire, entry, entry.exports);
  return entry.exports;
}

const { ObjectId } = require("mongodb");
const { MongoTransparencyRepository } = load(resolve(root, "features/transparency/transparency.mongo-repository"));
const { getTransparencyFilters, getTransparencyQuery } = load(resolve(root, "features/transparency/transparency.public"));
const repository = new MongoTransparencyRepository();
const publishedAt = new Date("2025-01-04T00:00:00Z");
const file = { mimeType: "application/pdf", byteSize: 2048, bucket: "private", objectPath: "private/example.pdf" };
const valid = {
  _id: new ObjectId(),
  slug: "public-document",
  title: "공개 자료",
  category: "operations",
  periodLabel: "2025년 상반기",
  summary: "요약",
  documentDate: "2025-01-03",
  publishedAt,
  publicationStatus: "published",
  approvalStatus: "approved",
  privacyReviewStatus: "confirmed",
  finalDocumentStatus: "final",
  archivedAt: null,
  deletedAt: null,
  file,
  internalReviewNote: "내부 검토 메모",
  updatedBy: "관리자 식별자",
};

function matches(row, filter) {
  return Object.entries(filter).every(([field, condition]) => {
    const value = row[field];
    if (condition === null) return value == null;
    if (typeof condition !== "object") return value === condition;
    return Object.entries(condition).every(([operator, operand]) => {
      if (operator === "$type" && operand === "date") return value instanceof Date;
      if (operator === "$lte") return value <= operand;
      throw new Error(`지원하지 않는 조회 조건: ${operator}`);
    });
  });
}

// 실제 리포지토리가 전달한 조건을 적용하고 직접 조회와 목록 조회를 기록합니다.
function mockCollection(rows, failure) {
  const calls = [];
  let listCalls = 0;
  return {
    calls,
    get listCalls() { return listCalls; },
    async findOne(filter) {
      calls.push(filter);
      if (failure) throw failure;
      return rows.find((row) => matches(row, filter)) ?? null;
    },
    find(filter) {
      listCalls++;
      let results = rows.filter((row) => matches(row, filter));
      return {
        sort(order) {
          results.sort((a, b) => {
            for (const [field, direction] of Object.entries(order)) {
              if (a[field] < b[field]) return -direction;
              if (a[field] > b[field]) return direction;
            }
            return 0;
          });
          return this;
        },
        limit(size) { results = results.slice(0, size); return this; },
        async toArray() { return results; },
      };
    },
  };
}

test("공개 단건은 공개 필드만 반환하고 기존 PDF 계약을 유지한다", async () => {
  collection = mockCollection([valid]);
  assert.deepEqual(await repository.findPublishedBySlug(valid.slug), {
    id: valid._id.toHexString(),
    viewCount: 0,
    slug: valid.slug,
    title: valid.title,
    category: valid.category,
    periodLabel: valid.periodLabel,
    summary: valid.summary,
    documentDate: valid.documentDate,
    publishedAt: publishedAt.toISOString(),
    fileType: "PDF",
    byteSize: file.byteSize,
  });
  assert.deepEqual(await repository.findMediaBySlug(valid.slug), {
    bucket: file.bucket,
    objectPath: file.objectPath,
    mimeType: file.mimeType,
    byteSize: file.byteSize,
  });
  const criteria = ({ publishedAt: { $type, $lte }, ...filter }) => {
    assert.equal($type, "date");
    assert.ok($lte instanceof Date && $lte >= publishedAt);
    return filter;
  };
  assert.deepEqual(collection.calls.map(criteria), Array.from({ length: 2 }, () => ({
    slug: valid.slug,
    publicationStatus: "published",
    approvalStatus: "approved",
    privacyReviewStatus: "confirmed",
    finalDocumentStatus: "final",
    archivedAt: null,
    deletedAt: null,
  })));
});

test("목록 100건 제한 밖의 자료도 직접 조회하며 없는 자료는 null을 반환한다", async () => {
  const newer = Array.from({ length: 100 }, (_, index) => ({
    ...valid, slug: `newer-${index}`, documentDate: "2025-01-04",
  }));
  collection = mockCollection([...newer, valid]);
  const list = await repository.listPublished();
  assert.equal(list.length, 100);
  assert.ok(list.every(({ slug }) => slug !== valid.slug));
  assert.equal((await repository.findPublishedBySlug(valid.slug)).slug, valid.slug);
  assert.equal(await repository.findPublishedBySlug("missing-document"), null);
  assert.equal(await repository.findMediaBySlug("missing-document"), null);
  assert.equal(collection.listCalls, 1);
});

const invalidCases = [
  ["미공개", { publicationStatus: "draft" }],
  ["미승인", { approvalStatus: "pending" }],
  ["미래 게시일", { publishedAt: new Date("2999-01-01") }],
  ["문자열 게시일", { publishedAt: publishedAt.toISOString() }],
  ["유효하지 않은 게시일", { publishedAt: new Date(NaN) }],
  ["개인정보 검토 미완료", { privacyReviewStatus: "pending" }],
  ["최종본 미확정", { finalDocumentStatus: "draft" }],
  ["보관", { archivedAt: publishedAt }],
  ["삭제", { deletedAt: publishedAt }],
  ["허용되지 않는 자료 분류", { category: "unknown" }],
  ["유효하지 않은 문서일", { documentDate: "2025-02-30" }],
  ["빈 제목", { title: " " }],
  ["빈 기간", { periodLabel: " " }],
  ["유효하지 않은 요약 타입", { summary: 123 }],
  ["PDF가 아닌 MIME", { file: { ...file, mimeType: "text/plain" } }],
  ["0바이트 파일", { file: { ...file, byteSize: 0 } }],
  ["정수가 아닌 파일 크기", { file: { ...file, byteSize: 1.5 } }],
];

for (const [label, change] of invalidCases) {
  test(`${label} 자료는 상세와 PDF 조회에서 제외된다`, async () => {
    collection = mockCollection([{ ...valid, ...change }]);
    assert.equal(await repository.findPublishedBySlug(valid.slug), null);
    assert.equal(await repository.findMediaBySlug(valid.slug), null);
    assert.equal(collection.calls.length, 2);
  });
}

test("유효하지 않은 slug는 컬렉션을 조회하지 않는다", async () => {
  collection = mockCollection([valid]);
  for (const slug of ["../private", "INVALID", "a".repeat(81)]) {
    assert.equal(await repository.findPublishedBySlug(slug), null);
    assert.equal(await repository.findMediaBySlug(slug), null);
  }
  assert.deepEqual(collection.calls, []);
  assert.equal(collection.listCalls, 0);
});

test("상세 조회는 DB 오류를 전파한다", async () => {
  const failure = new Error("자료 조회 실패");
  collection = mockCollection([], failure);
  await assert.rejects(repository.findPublishedBySlug(valid.slug), (error) => error === failure);
});

test("필터는 첫 값과 허용 분류, 기간 길이를 사용하고 URL 인코딩을 보존한다", () => {
  const filters = getTransparencyFilters({
    category: ["operations", "other"],
    period: ["  2025년 & + / ? #  ", "다른 기간"],
  });
  assert.deepEqual(filters, { category: "operations", period: "2025년 & + / ? #" });
  const query = getTransparencyQuery(filters);
  assert.equal(query, "?category=operations&period=2025%EB%85%84+%26+%2B+%2F+%3F+%23");
  assert.deepEqual(getTransparencyFilters({ category: "invalid", period: " 가".padEnd(120, "나") }), {
    category: "", period: "가" + "나".repeat(99),
  });
  assert.equal(getTransparencyQuery(getTransparencyFilters({ category: "", period: " " })), "");
  assert.equal(getTransparencyQuery(getTransparencyFilters({})), "");
});

test("실제 상세 페이지의 목록 링크는 일치하는 필터만 내부 경로에 붙인다", async () => {
  collection = mockCollection([valid]);
  documentForPage = await repository.findPublishedBySlug(valid.slug);
  const { default: DetailPage } = load(resolve(root, "app/(public)/transparency/[slug]/page"));
  const params = Promise.resolve({ slug: valid.slug });
  const scenarios = [
    [{ category: "operations", period: valid.periodLabel }, { category: "operations", period: valid.periodLabel }],
    [{ category: "other", period: valid.periodLabel }, { period: valid.periodLabel }],
    [{ category: "operations", period: "다른 기간" }, { category: "operations" }],
    [{ category: "other", period: "https://example.invalid", returnTo: "https://example.invalid" }, {}],
  ];

  for (const [raw, expected] of scenarios) {
    const html = renderToStaticMarkup(await DetailPage({ params, searchParams: Promise.resolve(raw) }));
    const links = [...html.matchAll(/href="(\/transparency(?:\?[^"]*)?)"/g)]
      .map(([, href]) => new URL(href.replaceAll("&amp;", "&"), "https://example.test"));
    assert.equal(links.length, 2);
    for (const link of links) {
      assert.equal(link.origin + link.pathname, "https://example.test/transparency");
      assert.deepEqual(Object.fromEntries(link.searchParams), expected);
    }
    assert.ok(html.includes('href="/api/transparency/public-document/document"'));
  }
});
