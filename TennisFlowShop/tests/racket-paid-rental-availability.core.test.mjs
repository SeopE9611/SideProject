import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = require("node:fs").readFileSync(filename, "utf8");
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText, filename);
};

const { calculateRacketAvailability, reservePaidRentalRacket } = require("../app/features/rentals/api/paid-rental-availability.ts");

function fixture({ quantity = 2, activeCount = 0 } = {}) {
  const calls = { racketReads: 0, rentalReads: 0, writes: [] };
  const db = {
    collection(name) {
      if (name === "used_rackets") return {
        findOne: async (_filter, options) => {
          calls.racketReads += 1;
          assert.equal(options.session, session);
          return { quantity, status: "available" };
        },
        updateOne: async (filter, update, options) => {
          calls.writes.push({ filter, update, options });
          return { modifiedCount: 1 };
        },
      };
      return { countDocuments: async (_filter, options) => {
        calls.rentalReads += 1;
        assert.equal(options.session, session);
        return activeCount;
      } };
    },
  };
  const session = { id: "transaction-session" };
  return { db, session, calls, setActiveCount(value) { activeCount = value; } };
}

test("quantity 2 / active rental 0이면 paid rental이 used_rackets에 write한다", async () => {
  const f = fixture();
  const result = await reservePaidRentalRacket({ db: f.db, session: f.session, racketId: "racket", visibilityViewer: { isAdmin: false } });
  assert.equal(result.available, 2);
  assert.equal(f.calls.writes.length, 1);
  assert.equal(f.calls.writes[0].update.$inc.rentalConcurrencyVersion, 1);
});

test("quantity 2 / active rental 1이면 구매 1은 가능하고 구매 2는 불가하다", () => {
  const { available } = calculateRacketAvailability({ quantity: 2, status: "available" }, 1);
  assert.equal(available >= 1, true);
  assert.equal(available >= 2, false);
});

test("transaction retry마다 라켓과 active rental count를 새 snapshot에서 다시 읽는다", async () => {
  const f = fixture();
  await reservePaidRentalRacket({ db: f.db, session: f.session, racketId: "racket" });
  f.setActiveCount(2);
  await assert.rejects(() => reservePaidRentalRacket({ db: f.db, session: f.session, racketId: "racket" }), /재고 없음/);
  assert.deepEqual([f.calls.racketReads, f.calls.rentalReads, f.calls.writes.length], [2, 2, 1]);
});

test("레거시 단품은 available status만 1개로 계산한다", () => {
  assert.equal(calculateRacketAvailability({ status: "available" }, 0).available, 1);
  assert.equal(calculateRacketAvailability({ status: "rented" }, 0).available, 0);
});

test("라켓 구매 CTA는 정상 가용 재고가 확인된 경우에만 활성화된다", () => {
  const { getRacketAvailabilityState, canPurchaseRacket } = compileTsModule("lib/badge-style.ts", {
    "@/lib/order-shipping": {},
  });
  const stock = { quantity: 2, available: 2, rentedCount: 0, ready: true };
  for (const [override, state, canBuy] of [
    [{ ready: false }, "loading", false],
    [{ lookupFailed: true }, "lookup_failed", false],
    [{ available: NaN }, "lookup_failed", false],
    [{ quantity: 0, available: 0 }, "sold", false],
    [{ available: 0, rentedCount: 2 }, "all_rented", false],
    [{ available: 1, rentedCount: 1 }, "low_stock", true],
    [{}, "purchase_available", true],
  ]) {
    const actual = getRacketAvailabilityState({ ...stock, ...override });
    assert.equal(actual, state);
    assert.equal(canPurchaseRacket(actual), canBuy);
  }
});

const query = compileTsModule("app/admin/rackets/racketQuery.ts");
const constants = compileTsModule("lib/constants.ts");
const list = compileTsModule("app/api/admin/rackets/list.ts", {
  "@/lib/constants": constants, "@/lib/public-visibility": compileTsModule("lib/public-visibility.ts"),
  "@/app/admin/rackets/racketQuery": query,
});

// 이 목록에서 사용하는 집계 연산만 합성 문서에 적용한다. 알 수 없는 연산은 실패시킨다.
const field = (row, key) => key.split(".").reduce((v, k) => Array.isArray(v) ? v.map(x => x[k]) : v?.[k], row);
function expr(row, value) {
  if (typeof value === "string" && value.startsWith("$")) return field(row, value.slice(1));
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(v => expr(row, v));
  const [[op, args]] = Object.entries(value);
  if (op === "$convert") return Number(expr(row, args.input)) || args.onError;
  const v = expr(row, args);
  if (op === "$type") return v === undefined ? "missing" : typeof v;
  if (op === "$isNumber") return typeof v === "number";
  if (op === "$trunc") return Math.trunc(v);
  const [a, b, c] = v;
  return ({
    $cond: () => a ? b : c, $and: () => v.every(Boolean), $or: () => v.some(Boolean),
    $eq: () => a === b, $ne: () => a !== b, $in: () => b.includes(a), $max: () => Math.max(...v),
    $gt: () => a > b, $lt: () => a < b, $gte: () => a >= b, $lte: () => a <= b,
    $subtract: () => a - b, $ifNull: () => a ?? b, $arrayElemAt: () => a[b],
  })[op]();
}

function matches(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    if (k === "$and") return v.every(part => matches(doc, part));
    if (k === "$or") return v.some(part => matches(doc, part));
    if (v instanceof RegExp) return v.test(field(doc, k));
    return v?.$in ? v.$in.includes(field(doc, k)) : field(doc, k) === v;
  });
}

function aggregate(rows, pipeline, rentals) {
  for (const stage of pipeline) {
    const [[op, arg]] = Object.entries(stage);
    switch (op) {
      case "$project":
        rows = rows.map(row => Object.fromEntries(Object.entries(row).filter(([k]) =>
          Object.values(arg)[0] ? k === "_id" || Object.keys(arg).some(key => key.split(".")[0] === k) : arg[k] !== 0)));
        break;
      case "$lookup": {
        const rule = arg.pipeline[0].$match;
        assert.equal(arg.from, "rental_orders");
        assert.deepEqual(rule.$expr.$eq, ["$racketId", "$$id"]);
        assert.equal(arg.pipeline[1].$count, "count");
        rows = rows.map(row => {
          const count = rentals.filter(r => r.racketId === expr(row, arg.let.id) && rule.status.$in.includes(r.status)).length;
          return { ...row, [arg.as]: count ? [{ count }] : [] };
        });
        break;
      }
      case "$set": rows = rows.map(row => ({ ...row, ...Object.fromEntries(Object.entries(arg).map(([k, v]) => [k, expr(row, v)])) })); break;
      case "$facet": return [Object.fromEntries(Object.entries(arg).map(([k, branch]) => [k, aggregate(rows, branch, rentals)]))];
      case "$group": return [Object.fromEntries(Object.entries(arg).filter(([k]) => k !== "_id").map(([k, v]) =>
        [k, rows.reduce((sum, row) => sum + expr(row, v.$sum), 0)]))];
      case "$match": rows = rows.filter(r => matches(r, arg)); break;
      case "$count": return [{ [arg]: rows.length }];
      case "$sort": rows = [...rows].sort((a, b) => {
        for (const [key, dir] of Object.entries(arg)) if (a[key] !== b[key]) return (a[key] > b[key] ? 1 : -1) * dir;
        return 0;
      }); break;
      case "$skip": rows = rows.slice(arg); break;
      case "$limit": rows = rows.slice(0, arg); break;
      default: assert.fail(op);
    }
  }
  return rows;
}

function adminList(rows, rentals = [], allowed = true) {
  let calls = 0;
  const db = { collection(name) {
    assert.equal(name, "used_rackets");
    return { aggregate(pipeline) { calls++; return { toArray: () => aggregate(rows, pipeline, rentals) }; } };
  } };
  const { GET } = compileTsModule("app/api/admin/rackets/route.ts", {
    "./list": list, "next/cache": {}, "next/server": { NextResponse: Response },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => db }) },
    "@/lib/admin.guard": { requireAdmin: () => allowed ? { ok: true } : { ok: false, res: Response.json({}, { status: 403 }) } },
    "@/lib/constants": constants, "@/lib/shipping-fee": {}, "@/lib/admin/verifyAdminCsrf": {},
    "@/lib/admin/appendAdminAudit": {}, "@/lib/home/home-preview": {},
  });
  return async (params = "", status = 200) => {
    const before = calls;
    const res = await GET(new Request("https://example.invalid/?" + params));
    assert.equal(res.status, status);
    assert.equal(calls - before, allowed ? 1 : 0);
    return res.json();
  };
}
const racket = i => ({ _id: i, createdAt: 1, model: "CLASH 100 V2", brand: "wilson", condition: "B",
  status: "available", quantity: 1, price: 100000, rental: { enabled: true }, secret: "private" });

test("라켓 V3 운영 숨김·공개 및 브랜드 복합 검색", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...racket(i), isVisible: i === 6,
    brand: ["wilson", "wilson", "head", "yonex", "babolat"][i] ?? "other", status: i === 6 ? "sold" : "available" }));
  const get = adminList(rows);
  assert.deepEqual((await get()).counts, { all: 7, sellable: 0, active: 0, sold: 1, hidden: 6 });
  for (const q of ["윌슨", "Wilson", "WILSON", " 윌슨   CLASH 100 V2 ", "wilson clash"])
    assert.equal((await get("q=" + encodeURIComponent(q))).total, 2);
  for (const q of ["헤드", "HEAD", "바볼랏", "요넥스"]) assert.equal((await get("q=" + q)).total, 1);
  assert.equal((await get("visibility=hidden")).total, 6);
  rows[2].status = "inactive";
  rows[3].status = "비노출";
  delete rows[3].isVisible;
  assert.equal((await get("visibility=public")).total, 1);
  rows[0].model = "[A.+(";
  assert.equal((await get("q=" + encodeURIComponent("[A.+("))).total, 1);
  await adminList(rows, [], false)("", 403);
  await adminList(rows, null)("", 500);
});

test("라켓 V3 Demo 및 복수 대여·종료·취소·레거시 상태", async () => {
  const rows = [1, 2, 3].map(racket);
  const rentals = ["out", "paid", "returned", "canceled"].map((status, i) => ({ racketId: Math.min(3, i + 1), status }));
  const get = adminList(rows, rentals);
  assert.deepEqual((await get()).counts, { all: 3, sellable: 1, active: 2, sold: 0, hidden: 0 });
  rows[0].quantity = 3;
  rows[1].isVisible = false;
  rows[2].rental.enabled = false;
  for (let count = 1; count <= 4; count++) {
    const data = await get("view=active");
    assert.equal(data.total, 2);
    const item = data.items.find(r => r.id === "1");
    assert.equal(item.available, calculateRacketAvailability(rows[0], count).available);
    assert.equal(item.sellable, count < 3);
    assert.equal((await get("rent=partial")).total, count < 3 ? 1 : 0);
    assert.equal((await get("rent=full")).total, count === 3 ? 2 : 1);
    assert.equal((await get("rent=rentable")).total, count < 3 ? 1 : 0);
    rentals.push({ racketId: 1, status: "paid" });
  }
  assert.equal((await get("view=sellable&rent=unsupported")).total, 1);
  rows[1].status = "sold";
  rows[2].status = "rented";
  assert.equal((await get("view=sold")).items[0].rented, 1);
  assert.equal((await get("view=sellable")).total, 0);
  rows[2].status = "available";
  for (const quantity of [0, -1, "3", null, 1.5]) {
    rows[2].quantity = quantity;
    assert.equal((await get("view=sellable")).total, 0);
  }
  delete rows[2].quantity;
  assert.equal((await get("view=sellable")).total, 1);
});

test("라켓 V3 120건 페이지 경계·기간별 금액·정렬·전역 KPI·URL", async () => {
  const targets = [1, 20, 21, 49, 50, 51, 100, 120];
  const rows = Array.from({ length: 120 }, (_, i) => ({ ...racket(120 - i), condition: targets.includes(i + 1) ? "A" : "B" }));
  rows[0].marketing = { isFeatured: true, isNew: true, isSale: true, salePrice: 90000 };
  rows[1].marketing = { isSale: true, salePrice: 0 };
  rows[1].model = "AAA";
  rows[2].quantity = 4;
  rows[0].rental = { enabled: true, deposit: 100000, fee: { d7: 18000, d15: 29000, d30: 47000 } };
  const get = adminList(rows, targets.map(i => ({ racketId: 121 - i, status: "paid" })));
  const ids = [];
  for (let page = 1; page <= 6; page++) {
    const data = await get("page=" + page);
    assert.equal(data.counts.all, 120);
    assert.equal(data.items.length, 20);
    ids.push(...data.items.map(r => r.id));
  }
  assert.deepEqual(ids, rows.map(r => String(r._id)));
  const result = await get("grade=A&q=윌슨&view=active&rent=full");
  assert.equal(result.total, 8);
  assert.equal(result.counts.all, 120);
  assert.deepEqual(result.items[0].rental, rows[0].rental);
  assert.doesNotMatch(JSON.stringify(result), /private|rentals|secret/);
  for (const exposure of ["sale", "featured", "new"]) assert.equal((await get("exposure=" + exposure)).total, 1);
  for (const [sort, first, last] of [["price", "120", "119"], ["model", "119", "120"], ["stock", "120", "118"]]) {
    assert.equal((await get("sort=" + sort)).items[0].id, first);
    assert.equal((await get("sort=" + sort + "&dir=desc")).items[0].id, last);
  }
  assert.equal((await get("page=7")).items.length, 0);
  assert.equal((await get("page=-1&pageSize=0")).items.length, 20);
  assert.equal((await get("pageSize=999")).items.length, 100);
  const url = query.racketQuery(new URLSearchParams("q=윌슨++98&grade=A&sort=stock&dir=desc&page=2&view=toString"));
  assert.equal(url.get("q"), "윌슨 98");
  assert.equal(url.has("view"), false);
  assert.equal(query.racketQuery(new URLSearchParams(url)).toString(), url.toString());
});

test("라켓 V3 실제 변경 핸들러의 Demo 및 CSRF 거절과 조회 전용 화면 계약", async () => {
  const read = file => require("node:fs").readFileSync(file, "utf8");
  const server = { NextResponse: Response };
  const demo = {};
  const source = ts.transpileModule(read("lib/admin/portfolio-demo-readonly.server.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const env = { PORTFOLIO_DEMO_MODE: "true" };
  new Function("process", "exports", "require", source)({ env }, demo, key => key === "server-only" ? {} : server);
  const csrf = compileTsModule("lib/admin/verifyAdminCsrf.ts", {
    "next/server": server, "@/lib/admin/adminCsrf": compileTsModule("lib/admin/adminCsrf.ts"),
    "@/lib/admin/portfolio-demo-readonly.server": demo,
  });
  const imports = {
    "./list": list, "next/cache": {}, "next/server": server,
    "@/lib/mongodb": { default: { db() { assert.fail("차단 전 DB 접근"); } } },
    "@/lib/admin.guard": { requireAdmin: () => ({ ok: true }) }, "@/lib/admin/verifyAdminCsrf": csrf,
    "@/lib/constants": constants, "@/lib/shipping-fee": {}, "@/lib/admin/appendAdminAudit": {}, "@/lib/home/home-preview": {},
  };
  const { POST } = compileTsModule("app/api/admin/rackets/route.ts", imports);
  const { PATCH, DELETE } = compileTsModule("app/api/admin/rackets/[id]/route.ts", imports);
  for (const enabled of ["true", "false"]) {
    env.PORTFOLIO_DEMO_MODE = enabled;
    for (const [method, handler] of Object.entries({ POST, PATCH, DELETE })) {
      const response = await handler(new Request("https://example.invalid", { method }));
      assert.equal(response.status, 403);
      if (enabled === "true") assert.equal((await response.json()).code, "PORTFOLIO_DEMO_READ_ONLY");
    }
  }
  const client = read("app/admin/rackets/_components/AdminRacketsClient.tsx");
  assert.doesNotMatch(client, /active-count|adminMutator/);
  assert.match(client, /aria-expanded=.*aria-controls=/);
  assert.match(client, /!readOnly && <AdminRowActionMenu/);
  assert.match(client, /!readOnly && <Button asChild>/);
  assert.match(read("app/admin/rackets/new/page.tsx"), /isPortfolioDemoReadOnly\(\)\) redirect/);
  const edit = read("app/admin/rackets/[id]/edit/_components/AdminRacketEditClient.tsx");
  assert.match(edit, /if \(readOnly\) return <RacketInfo/);
  assert.doesNotMatch(edit.slice(edit.indexOf("function RacketInfo")), /adminMutator|ImageUploader|AdminRacketForm|AlertDialog/);
});
