import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { MongoServerError, ObjectId } from "mongodb";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../../src");
const cache = new Map();
const actor = { id: new ObjectId().toHexString(), displayName: "테스트", role: "admin" };
const now = new Date("2026-01-01T00:00:00Z");
const donor = {
  _id: new ObjectId(), type: "individual", reference: "DNR-ABCD12345678", displayName: "테스트 후원자",
  status: "active", archivedAt: null, createdAt: now, updatedAt: now, internalNote: "", phone: "", email: "",
};
const records = new Map();
const audits = [];
let fault;
let current = actor;
let editor = actor.id;
function duplicate(key) {
  return new MongoServerError({ code: 11000, keyPattern: { [key]: 1 }, errmsg: "duplicate" });
}

const db = {
  collection(name) {
    if (name === "donors") return {
      find: ({ status }) => ({ sort: () => ({ toArray: async () => donor.status === status ? [donor] : [] }) }),
      async findOne({ _id }) {
        if (fault === "read") throw new Error("read");
        return donor._id.equals(_id) ? donor : null;
      },
    };
    if (name === "donation_audit_events") return {
      async insertOne(doc, { session }) {
        if (fault === "audit") throw new Error("audit");
        session.audit = doc;
      },
    };
    assert.equal(name, "donations");
    return {
      async findOne({ _id }) { return records.get(String(_id)); },
      async insertOne(doc, { session }) {
        if (fault === "reference") {
          fault = null;
          throw duplicate("reference");
        }
        session.insert = doc;
      },
      async replaceOne({ _id, updatedAt }, doc, { session }) {
        assert.equal(records.get(String(_id)).updatedAt.getTime(), updatedAt.getTime());
        session.update = doc;
        return { matchedCount: 1 };
      },
    };
  },
};

const client = {
  startSession() {
    return {
      async withTransaction(fn, options) {
        assert.equal(options.writeConcern.w, "majority");
        const result = await fn();
        const doc = this.insert ?? this.update;
        if (doc) {
          const id = String(doc._id);
          if (this.insert && records.has(id)) throw duplicate("_id");
          assert.ok(this.audit?.donationId.equals(doc._id));
          records.set(id, doc);
          audits.push(this.audit);
          if (fault === "lost") throw new Error("lost");
        }
        return result;
      },
      async endSession() {},
    };
  },
};

const mocks = {
  "@/lib/mongodb": { getMongoClient: async () => client, getMongoDatabase: async () => db },
  "./admin-auth.service": { getCurrentAdmin: async () => current },
  "next/headers": { headers: async () => new Headers({ "X-Admin-Editor": editor }) },
};

function load(path, environment = {}) {
  const file = [path + ".ts", path + ".tsx"].find(existsSync);
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const localRequire = (name) => mocks[name] ??
    (name.startsWith(".") ? load(resolve(dirname(file), name)) : require(name));
  new Function("exports", "require", ...Object.keys(environment), code)(exports, localRequire, ...Object.values(environment));
  return exports;
}

const feature = (name) => load(resolve(root, "features/donations", name));
const { createAdminDonation: create, updateAdminDonation: update, isDonationRequestId } = feature("donation.admin-repository");
const { getDonationEditOptions } = feature("donor.admin-repository");
const { validateAdminDonationInput } = feature("donation.validation");
const { authorizeCurrentAdmin } = load(resolve(root, "features/admin-auth/admin-authorization"));

function input(extra = {}) {
  const validated = validateAdminDonationInput({
    expectedUpdatedAt: null, saveConfirmed: true,
    donation: {
      anonymous: false, donorId: String(donor._id), donatedOn: "2025-12-31", amountWon: 10000,
      method: "cash", purpose: "general", purposeDescription: "", receiptStatus: "not_requested",
      receiptIssuedOn: null, status: "draft", voidReason: "", internalNote: "", ...extra,
    },
  });
  assert.equal(validated.ok, true);
  return { requestId: randomUUID(), donation: validated.value.donation, actor, now };
}

test("같은 요청의 동시 도착과 순차 재시도, 작성자 및 입력 충돌", async () => {
  assert.equal(isDonationRequestId("invalid"), false);
  const data = input();
  const [one, two] = await Promise.all([create(data), create(data)]);
  assert.ok(one.ok);
  assert.deepEqual(one, two);
  assert.deepEqual(await create(data), one);
  assert.deepEqual(await create({ ...input({ internalNote: "  " }), requestId: data.requestId }), one);
  const conflict = { ok: false, reason: "request_conflict" };
  assert.deepEqual(await create({ ...data, actor: { ...actor, id: String(new ObjectId()) } }), conflict);
  assert.deepEqual(await create({ ...data, donation: { ...data.donation, amountWon: 1 } }), conflict);
  assert.equal(records.size, 1);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "created");
});

test("커밋 응답 유실, 관리번호 충돌 및 감사 실패", async () => {
  const data = input();
  const size = records.size;
  fault = "lost";
  await assert.rejects(create(data), /lost/);
  fault = null;
  assert.ok((await create(data)).ok);
  assert.equal(records.size, size + 1);
  fault = "reference";
  assert.ok((await create(input())).ok);
  assert.equal(fault, null);
  fault = "audit";
  await assert.rejects(create(input()), /audit/);
  fault = null;
  assert.equal(records.size, size + 2);
  assert.equal(audits.length, records.size);
});

test("동일 금액의 별도 후원과 익명 후원, 수정·무효 후 재요청 및 구문서", async () => {
  for (const extra of [{}, { anonymous: true, donorId: null }]) {
    const data = input(extra);
    const created = await create(data);
    const second = await create(input(extra));
    assert.ok(created.ok && second.ok && created.id !== second.id);
    const change = { ...data, id: created.id, expectedUpdatedAt: now };
    const confirmed = { ...data.donation, status: "confirmed" };
    assert.ok((await update({ ...change, donation: confirmed })).ok);
    const expectedUpdatedAt = records.get(created.id).updatedAt;
    assert.equal((await update({ ...change, expectedUpdatedAt, donation: { ...confirmed, anonymous: !confirmed.anonymous } })).reason, "immutable_fields");
    assert.ok((await update({ ...change, expectedUpdatedAt, donation: { ...confirmed, status: "voided", voidReason: "등록 취소" } })).ok);
    assert.deepEqual(await create(data), created);
    assert.equal(records.get(created.id).status, "voided");
    delete records.get(second.id).creationFingerprint;
    assert.ok((await update({ ...change, id: second.id, donation: { ...data.donation, internalNote: "수정" } })).ok);
    assert.equal(records.get(second.id).donorId === null, !!extra.anonymous);
  }
});

test("활성·보관·확인 불가 후원자 표시 및 기존 연결 유지와 신규 연결 제한", async () => {
  const data = input();
  const { id } = await create(data);
  const options = () => getDonationEditOptions(String(donor._id), "기존 이름");
  assert.equal((await options()).donors[0].id, String(donor._id));
  donor.status = "archived";
  donor.archivedAt = now;
  assert.match((await options()).currentLabel, /보관된 후원자/);
  assert.equal((await create(input())).reason, "donor_archived");
  const change = { ...data, id, expectedUpdatedAt: now };
  assert.equal((await update({ ...change, donation: { ...data.donation, status: "confirmed" } })).reason, "donor_archived");
  assert.ok((await update({ ...change, donation: { ...data.donation, internalNote: "수정" } })).ok);
  assert.ok(records.get(id).donorId.equals(donor._id));
  assert.equal(records.get(id).donorNameSnapshot, donor.displayName);
  fault = "read";
  assert.match((await options()).currentLabel, /기존 이름 .*확인 불가/);
  fault = null;
  assert.match((await getDonationEditOptions(String(new ObjectId()), "이전")).currentLabel, /확인 불가/);
});

test("세션 만료, 권한 부족 및 로그인 계정 전환 거부", async () => {
  const check = () => authorizeCurrentAdmin("donations.manage");
  current = null;
  assert.equal((await check()).reason, "unauthorized");
  current = { ...actor, role: "editor" };
  assert.equal((await check()).reason, "forbidden");
  current = actor;
  editor = String(new ObjectId());
  assert.equal((await check()).reason, "forbidden");
  editor = actor.id;
  assert.ok((await check()).ok);
});

test("모의 DOM에서 제출별 오류 동기화, 안전한 라벨, 포커스와 정리", () => {
  let notice = null;
  let cleanup, frame, observe, disconnected;
  let active;
  const listeners = new Map();
  const labels = new Map();
  class Element {
    dataset = {};
    isConnected = true;
    invalid = true;
    focused = 0;
    controls = [];
    closest(selector) { return selector === "form" ? this : selector === "label" ? this.label : null; }
    contains(node) { return this === node || this.controls.includes(node); }
    querySelectorAll() { return this.controls; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    getAttribute(key) {
      if (key === "aria-invalid") return String(this.invalid);
      if (key === "aria-busy") return String(this.busy);
      return this[key];
    }
    matches(selector) { return this.disabled && selector.includes(":disabled"); }
    focus() { this.focused++; }
    scrollIntoView(options) { assert.equal(options.behavior, "instant"); }
  }
  const rootElement = {
    addEventListener: (key, fn) => listeners.set(key, fn),
    removeEventListener(key, fn) { assert.equal(listeners.get(key), fn); listeners.delete(key); },
    contains: (node) => node.isConnected,
  };
  const environment = {
    HTMLElement: Element, HTMLInputElement: Element, Node: Object.assign(Element, { TEXT_NODE: 3 }),
    document: {
      querySelector: (key) => key === ".workbench-main" ? rootElement : labels.get(key),
      getElementById: (id) => labels.get(id),
    },
    CSS: { escape: (id) => id },
    getComputedStyle: () => ({ visibility: "visible" }),
    window: {
      requestAnimationFrame(fn) { frame = fn; return 1; },
      cancelAnimationFrame() { frame = null; },
      matchMedia: () => ({ matches: true }),
    },
    MutationObserver: class {
      constructor(fn) { observe = fn; }
      observe() {}
      disconnect() { disconnected = true; }
    },
  };
  mocks.react = {
    useState: () => [notice, (next) => { notice = typeof next === "function" ? next(notice) : next; }],
    useRef: () => active ??= { current: null },
    useEffect: (fn) => { cleanup ??= fn(); },
  };
  mocks["next/navigation"] = { usePathname: () => "/admin/test" };
  const { AdminFormFeedback: render } = load(resolve(root, "components/admin/admin-form-feedback"), environment);
  render();
  const label = (text) => Object.assign(new Element(), {
    childNodes: [{ nodeType: 3, textContent: text }, { nodeType: 1, textContent: "옵션 이름 010-1234-5678" }],
  });
  function flush() { const run = frame; frame = null; run?.(); }
  function dispatch(type, target) { listeners.get(type)({ target }); flush(); }
  const form = new Element();
  const first = Object.assign(new Element(), { label: label("후원자") });
  const second = Object.assign(new Element(), { id: "amount" });
  labels.set('label[for="amount"]', label("후원 금액"));
  form.controls = [Object.assign(new Element(), { hidden: true }), Object.assign(new Element(), { disabled: true }), first, second];
  dispatch("input", first);
  assert.equal(notice, null);
  dispatch("invalid", form);
  assert.deepEqual(notice, { count: 2, firstFieldLabel: "후원자" });
  assert.equal(first.focused, 1);
  first.invalid = false;
  dispatch("input", first);
  assert.deepEqual(notice, { count: 1, firstFieldLabel: "후원 금액" });
  assert.equal(second.focused, 0);
  dispatch("submit", form);
  dispatch("submit", form);
  assert.equal(second.focused, 2);
  second.invalid = false;
  observe([{ target: second }]);
  flush();
  assert.equal(notice, null);
  first.invalid = true;
  first["aria-label"] = "후원 일자";
  form.busy = true;
  dispatch("submit", form);
  assert.equal(notice, null);
  form.busy = false;
  observe([{ target: form }]);
  flush();
  assert.equal(notice.firstFieldLabel, "후원 일자");
  const buttons = render().props.children[1].props.children;
  first.invalid = false;
  second.invalid = true;
  buttons[0].props.onClick();
  assert.equal(second.focused, 3);
  buttons[1].props.onClick();
  dispatch("change", second);
  assert.equal(notice, null);
  dispatch("submit", form);
  const other = new Element();
  const custom = Object.assign(new Element(), { "aria-labelledby": "title" });
  labels.set("title", label("본문"));
  other.controls = [custom];
  dispatch("submit", other);
  assert.equal(notice.firstFieldLabel, "본문");
  dispatch("input", second);
  assert.equal(custom.focused, 1);
  other.isConnected = false;
  observe([{ target: rootElement }]);
  flush();
  assert.equal(notice, null);
  cleanup();
  assert.equal(listeners.size, 0);
  assert.ok(disconnected);
});

test("후원금 폼의 연속 제출 차단, 인증 만료와 응답 유실 후 동일 키 재시도", async () => {
  const state = [];
  let cursor, resolveRequest, destination;
  const calls = [];
  mocks.react = {
    createContext: () => ({}),
    useContext: () => actor.id,
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (next) => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
    },
    useRef(initial) { return state[cursor++] ??= { current: initial }; },
  };
  mocks["next/link"] = { default: "a" };
  mocks["@/lib/use-admin-unsaved-changes-guard"] = { useAdminUnsavedChangesGuard: () => ({ navigateAfterSave: (fn) => fn() }) };
  mocks["./use-admin-form-request"] = load(resolve(root, "components/admin/use-admin-form-request"), {
    fetch: async (url, init) => {
      calls.push(init);
      return new Promise((resolve) => { resolveRequest = resolve; });
    },
  });
  const { AdminDonationForm } = load(resolve(root, "components/admin/admin-donation-form"), {
    location: { assign: (href) => { destination = href; } },
  });
  const initial = input({ anonymous: true, donorId: null }).donation;
  const render = () => { cursor = 0; return AdminDonationForm({ initial, donors: [] }); };
  function find(node, key) {
    if (!node?.props) return;
    if (node.type === key || node.props.id === key) return node.props;
    for (const child of [node.props.children].flat(Infinity)) {
      const hit = find(child, key);
      if (hit) return hit;
    }
  }
  const confirm = () => find(render(), "donation-saveConfirmed").onChange({ target: { checked: true } });
  const event = { preventDefault() {} };
  confirm();
  const submit = render().props.onSubmit;
  const pending = submit(event);
  await submit(event);
  assert.equal(calls.length, 1);
  assert.ok(find(render(), "fieldset").disabled);
  resolveRequest(new Response(null, { status: 401 }));
  await pending;
  assert.equal(find(render(), "fieldset").disabled, false);
  assert.equal(find(render(), "donation-amountWon").value, initial.amountWon);
  assert.equal(render().props.children[0].props.role, "alert");
  assert.equal(destination, undefined);
  const lost = render().props.onSubmit(event);
  resolveRequest(new Response(null, { status: 503 }));
  await lost;
  find(render(), "donation-amountWon").onChange({ target: { value: "123" } });
  confirm();
  await render().props.onSubmit(event);
  assert.equal(calls.length, 2);
  find(render(), "donation-amountWon").onChange({ target: { value: String(initial.amountWon) } });
  confirm();
  const retry = render().props.onSubmit(event);
  resolveRequest(Response.json({ ok: true, redirectTo: "/admin/donations/test" }, { status: 201 }));
  await retry;
  assert.equal(destination, "/admin/donations/test");
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((call) => call.headers.get("Idempotency-Key"))).size, 1);
  assert.ok(isDonationRequestId(calls[0].headers.get("Idempotency-Key")));
  assert.equal(calls[0].headers.get("X-Admin-Editor"), actor.id);
  assert.deepEqual(JSON.parse(calls[0].body).donation, initial);
});
