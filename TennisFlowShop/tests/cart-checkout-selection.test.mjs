import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileTsModule } from "./helpers/compile-ts-module.mjs";

const TTL_MS = 30 * 60 * 1000;
const selectionModule = compileTsModule("app/store/cartCheckoutSelection.ts", {
  "@/app/store/checkoutIntentPersistence": {
    getCheckoutIntentExpiresAt: (now = Date.now()) => now + TTL_MS,
    isCheckoutIntentExpired: (expiresAt, now = Date.now()) =>
      typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= now,
  },
});

const {
  CART_CHECKOUT_SELECTION_KEY,
  LEGACY_CART_CHECKOUT_SELECTION_KEY,
  clearCartCheckoutSelectionStorage,
  createCartCheckoutSelection,
  getCartLineKey,
  getCartSignature,
  parseCartCheckoutSelection,
  removeSelectedCartItems,
  saveCartCheckoutSelection,
  validateCartCheckoutSelection,
} = selectionModule;

const baseCart = [
  {
    id: "string-1",
    kind: "product",
    quantity: 2,
    selectedGauge: "1.25",
    selectedColor: "black",
    stock: 5,
    name: "스트링",
    price: 10_000,
  },
  { id: "racket-1", kind: "racket", quantity: 1, stock: 2, name: "라켓", price: 200_000 },
];

const rawSelection = (cart = baseCart, selected = [baseCart[0]], now = 1_000) =>
  JSON.stringify(createCartCheckoutSelection(cart, selected, now));

test("cart selection은 생성 시점부터 30분 동안만 유효하다", () => {
  const payload = createCartCheckoutSelection(baseCart, [baseCart[0]], 1_000);

  assert.equal(payload.expiresAt, 1_000 + TTL_MS);
  assert.ok(validateCartCheckoutSelection(JSON.stringify(payload), baseCart, payload.expiresAt - 1));
  assert.equal(validateCartCheckoutSelection(JSON.stringify(payload), baseCart, payload.expiresAt), null);
  assert.equal(validateCartCheckoutSelection(JSON.stringify({ ...payload, expiresAt: null }), baseCart), null);
});

test("cart signature는 순서와 stock을 제외하고 cart identity 변경을 감지한다", () => {
  const signature = getCartSignature(baseCart);
  assert.equal(getCartSignature([...baseCart].reverse()), signature);
  assert.equal(getCartSignature(baseCart.map((item) => ({ ...item, stock: 999 }))), signature);

  const changes = [
    [...baseCart, { id: "added", kind: "product", quantity: 1 }],
    [baseCart[0]],
    [{ ...baseCart[0], quantity: 3 }, baseCart[1]],
    [{ ...baseCart[0], selectedGauge: "1.30" }, baseCart[1]],
    [{ ...baseCart[0], selectedColor: "white" }, baseCart[1]],
    [{ ...baseCart[0], kind: "racket" }, baseCart[1]],
  ];
  changes.forEach((cart) => assert.notEqual(getCartSignature(cart), signature));
});

test("payload schema와 전체 selected line 존재 여부를 엄격히 검증한다", () => {
  assert.ok(validateCartCheckoutSelection(rawSelection(), baseCart, 1_001));
  assert.equal(parseCartCheckoutSelection("not-json"), null);
  assert.equal(parseCartCheckoutSelection(JSON.stringify([getCartLineKey(baseCart[0])])), null);
  assert.equal(
    parseCartCheckoutSelection(
      JSON.stringify({
        schemaVersion: 2,
        lineKeys: [],
        cartSignature: getCartSignature(baseCart),
        expiresAt: 10_000,
      }),
    ),
    null,
  );

  const selectedBoth = rawSelection(baseCart, baseCart);
  assert.equal(validateCartCheckoutSelection(selectedBoth, [baseCart[0]], 1_001), null);
});

test("storage 저장과 정리는 v2와 legacy v1을 함께 관리한다", () => {
  const values = new Map([[LEGACY_CART_CHECKOUT_SELECTION_KEY, '["legacy"]']]);
  const storage = {
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const selection = createCartCheckoutSelection(baseCart, [baseCart[0]], 1_000);

  saveCartCheckoutSelection(storage, selection);
  assert.ok(values.has(CART_CHECKOUT_SELECTION_KEY));
  assert.equal(values.has(LEGACY_CART_CHECKOUT_SELECTION_KEY), false);

  values.set(LEGACY_CART_CHECKOUT_SELECTION_KEY, '["legacy"]');
  clearCartCheckoutSelectionStorage(storage);
  assert.equal(values.size, 0);
});

test("checkout과 success는 invalid selection을 full cart 처리하지 않는다", () => {
  const checkout = readFileSync(new URL("../app/checkout/page.tsx", import.meta.url), "utf8");
  const cleanup = readFileSync(
    new URL("../app/checkout/success/_components/ClearCartOnMount.tsx", import.meta.url),
    "utf8",
  );

  assert.match(checkout, /isCartSelectionSource\s*\? selectedCartItems\s*: \[\]/);
  assert.match(cleanup, /if \(selection\)/);
  assert.match(cleanup, /items: removeSelectedCartItems\(cartItems, selection\)/);
  assert.doesNotMatch(cleanup, /\bclearCart\s*[;(=]/);
  assert.match(cleanup, /clearBuyNow\(\)/);
  assert.match(cleanup, /clearPdpBundle\(\)/);
});

test("success cleanup은 valid selection만 제거하고 invalid payload에서는 cart를 보존한다", () => {
  const valid = validateCartCheckoutSelection(rawSelection(), baseCart, 1_001);
  assert.deepEqual(removeSelectedCartItems(baseCart, valid), [baseCart[1]]);

  const invalidSelections = [
    null,
    validateCartCheckoutSelection(null, baseCart, 1_001),
    validateCartCheckoutSelection("malformed", baseCart, 1_001),
    validateCartCheckoutSelection(rawSelection(), baseCart, 1_000 + TTL_MS),
    validateCartCheckoutSelection(rawSelection(), [{ ...baseCart[0], quantity: 3 }, baseCart[1]], 1_001),
  ];
  invalidSelections.forEach((selection) => {
    assert.strictEqual(removeSelectedCartItems(baseCart, selection), baseCart);
  });
});

test("checkout 검증 effect는 초기 빈 스냅샷을 보존하고 복원 후에만 검증한다", () => {
  const checkout = readFileSync(new URL("../app/checkout/page.tsx", import.meta.url), "utf8");
  // 실제 effect 본문을 재사용해 hydration 첫 렌더와 StrictMode 재실행을 확인한다.
  const effect = checkout.match(/useEffect\(\(\) => \{\n( {4}if \(mode === "buynow" \|\| !isCartSelectionSource\)[\s\S]*?)\n {2}\}, \[cartItems, cartSelectionValidationVersion, hasCartHydrated, isCartSelectionSource, mode\]\)/);
  assert.ok(effect);
  assert.match(checkout, /\[hasCartHydrated, setHasCartHydrated\] = useState\(false\)/);
  assert.match(checkout, /onFinishHydration\(\(\) => setHasCartHydrated\(true\)\)/);
  assert.match(checkout, /setHasCartHydrated\(useCartStore\.persist\.hasHydrated\(\)\)/);

  const values = new Map([[CART_CHECKOUT_SELECTION_KEY, rawSelection()]]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => values.delete(key),
  };
  let selected = null;
  let toasts = 0;
  let expire;
  const toastRef = { current: false };
  const run = (hasCartHydrated, cartItems, now = 1_001) => {
    const bindings = {
      mode: null,
      isCartSelectionSource: true,
      hasCartHydrated,
      cartItems,
      sessionStorage: storage,
      CART_CHECKOUT_SELECTION_KEY,
      clearCartCheckoutSelectionStorage,
      validateCartCheckoutSelection: (raw, items) => validateCartCheckoutSelection(raw, items, now),
      setSelectedLineKeys: (keys) => { selected = keys; },
      cartSelectionToastShownRef: toastRef,
      showErrorToast: () => { toasts += 1; },
      setCartSelectionValidationVersion: () => {},
      Date: { now: () => now },
      window: {
        setTimeout: (callback, delay) => { expire = { callback, delay }; return 1; },
        clearTimeout: () => {},
      },
    };
    return new Function(...Object.keys(bindings), effect[1])(...Object.values(bindings));
  };

  run(false, []);
  run(false, []);
  assert.equal(values.get(CART_CHECKOUT_SELECTION_KEY), rawSelection());
  assert.equal(selected, null);
  assert.equal(toasts, 0);
  const cleanup = run(true, baseCart);
  assert.deepEqual(selected, [getCartLineKey(baseCart[0])]);
  assert.deepEqual(baseCart.filter((item) => selected.includes(getCartLineKey(item))), [baseCart[0]]);
  assert.equal(expire.delay, 1_000 + TTL_MS - 1_001);
  cleanup();
  run(true, baseCart); // StrictMode 재실행도 정상 선택 정보를 보존한다.
  assert.equal(values.size, 1);

  for (const [cart, now] of [
    [baseCart, 1_000 + TTL_MS],
    [[baseCart[1]], 1_001],
    [[{ ...baseCart[0], quantity: 3 }, baseCart[1]], 1_001],
    [[{ ...baseCart[0], selectedGauge: "1.30" }, baseCart[1]], 1_001],
    [[{ ...baseCart[0], selectedColor: "white" }, baseCart[1]], 1_001],
  ]) {
    values.set(CART_CHECKOUT_SELECTION_KEY, rawSelection());
    run(true, cart, now);
    assert.deepEqual(selected, []);
    assert.equal(values.size, 0);
  }
  assert.equal(toasts, 1);
});

const pricing = compileTsModule("lib/product-pricing.ts");
const stock = compileTsModule("lib/products/string-stock.ts", {
  "@/lib/constants": compileTsModule("lib/constants.ts"),
  "@/lib/formatGaugeLabel": compileTsModule("lib/formatGaugeLabel.ts"),
});

function cartHarness(items) {
  const values = new Map([["cart-storage", JSON.stringify({ state: { items }, version: 0 })]]);
  let writes = 0;
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem(key, value) { writes++; values.set(key, value); },
    removeItem: (key) => values.delete(key),
  };
  const original = globalThis.window;
  globalThis.window = { localStorage: storage };
  try {
    const mod = compileTsModule("app/store/cartStore.ts", {
      "@/app/store/cartCheckoutSelection": selectionModule,
      "@/lib/product-pricing": pricing,
    });
    return { ...mod, state: mod.useCartStore.getState, storage, writes: () => writes };
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
}

function snapshotHarness(products, rackets = [], rentals = []) {
  const calls = [];
  const db = {
    collection(name) {
      return {
        find(query, options) {
          calls.push({ name, query, options });
          const docs = name === "products" ? products : rackets;
          return { toArray: async () => docs.filter((doc) =>
            query._id.$in.some((id) => String(id) === doc._id) &&
            !(query.isVisible && doc.isVisible === false) &&
            !(query.isDeleted && doc.isDeleted === true)) };
        },
        aggregate(pipeline) {
          calls.push({ name, pipeline });
          return { toArray: async () => rentals };
        },
      };
    },
  };
  const catalog = compileTsModule("lib/products/cart-snapshot.ts", {
    "@/lib/products/string-stock": stock,
    "@/lib/product-pricing": pricing,
    "@/lib/racket-pricing": compileTsModule("lib/racket-pricing.ts"),
    "@/lib/public-visibility": compileTsModule("lib/public-visibility.ts"),
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: async () => ({}) },
  });
  const { POST } = compileTsModule("app/api/cart/stock-snapshot/route.ts", {
    "@/lib/mongodb": { getDb: async () => db },
    "@/lib/products/cart-snapshot": catalog,
    "next/server": { NextResponse: Response },
  });
  return { db, catalog, calls, post: (items) => POST({ json: async () => ({ items }) }) };
}

const oid = (index) => String(index + 1).padStart(24, "0");
const available = (id, price, regularPrice = price) => ({
  id, status: "available", stock: 10,
  pricing: { price, regularPrice, salePrice: price < regularPrice ? price : undefined },
});

test("장바구니 최신 가격 A~E 저장·합계·할인·주문 선택 복원", async () => {
  const cases = [
    [11000, 9000, 11000, 11000, 2],
    [25000, 25000, 25000, 15000, 1],
    [30000, 22000, 30000, 20000, 3],
    [18000, 18000, 20000, 20000, 1],
    [40000, 12000, 45000, 12000, 1],
  ];
  const input = cases.map(([regular, price, , , quantity], i) => ({
    id: oid(i), quantity, price, ...pricing.buildPriceDisplayMeta(regular, price),
  }));
  const api = snapshotHarness(cases.map(([, , price, salePrice], i) => ({
    _id: oid(i), price, inventory: { isSale: true, salePrice, stock: 10 },
  })));
  const cart = cartHarness(input);
  const { state, cartAmounts, checkSelectedSnapshot } = cart;
  assert.equal(cart.useCartStore.persist.hasHydrated(), true);
  const before = state().items;
  const { items } = await (await api.post(input)).json();
  assert.equal(cartAmounts(before).subtotal, 139000);
  assert.ok(state().beginSnapshot()(items));
  assert.equal(state().changes.size, 5);
  const after = state().items;
  assert.deepEqual(after.map((item) => item.price * item.quantity), [22000, 15000, 60000, 20000, 12000]);
  assert.deepEqual(cartAmounts(after), { subtotal: 129000, regularSubtotal: 202000, productDiscount: 73000 });
  assert.equal(cartAmounts(after.slice(0, 2)).subtotal, 37000);
  assert.equal(cartAmounts(after).subtotal - cartAmounts(before).subtotal, -10000);
  assert.equal(after[0].salePrice, undefined);
  assert.equal(after[4].regularPrice, 45000);
  for (const line of before) assert.match(checkSelectedSnapshot([line], items), /가격이 변경/);
  assert.equal(checkSelectedSnapshot(after, items), null);
  state().beginSnapshot()(items);
  assert.equal(cart.writes(), 1);
  assert.equal(state().changes.size, 5);
  const persisted = JSON.parse(cart.storage.getItem("cart-storage")).state;
  assert.deepEqual(Object.keys(persisted), ["items"]);
  saveCartCheckoutSelection(cart.storage, createCartCheckoutSelection(after, after.slice(0, 2), 1000));
  const raw = cart.storage.getItem(CART_CHECKOUT_SELECTION_KEY);
  assert.ok(!raw.includes("price"));
  const selection = validateCartCheckoutSelection(raw, persisted.items, 1001);
  assert.deepEqual(persisted.items.filter((i) => selection.lineKeys.includes(getCartLineKey(i))).map((i) => i.price), [11000, 15000]);
});

test("장바구니 최신 가격 할인 플래그·원본 오류·배치·공개 범위", async () => {
  const flags = [true, "true", 1, false, "false", 0, "1", "TRUE", null, [], {}, undefined];
  const invalid = [0, -1, "", " ", null, undefined, {}, [], true, Infinity, NaN, "x"];
  const products = [
    ...flags.map((isSale) => ({ price: "11000", inventory: { isSale, salePrice: "9000" } })),
    ...[0, 11000, 12000].map((salePrice) => ({ price: 11000, inventory: { isSale: true, salePrice } })),
    ...invalid.map((price) => ({ price })),
    { price: 11000, isVisible: false }, { price: 11000, isDeleted: true },
  ].map((doc, i) => ({ ...doc, _id: oid(i), productRevision: 42, paymentGuardRevision: 5 }));
  const { post, calls } = snapshotHarness(products);
  assert.deepEqual((await (await post([])).json()).items, []);
  const response = await post([...products.map(({ _id }) => ({ id: _id, price: 1 })), { id: oid(90) }]);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const { items } = await response.json();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.projection.price, 1);
  assert.deepEqual(items.slice(0, 15).map((r) => r.pricing.price), [9000, 9000, 9000, ...Array(12).fill(11000)]);
  assert.ok(items.slice(15).every((r) => r.pricing === null));
  assert.ok(items.slice(-3).every((r) => r.status === "unavailable"));
  assert.doesNotMatch(JSON.stringify(items), /inventory|Revision|isVisible/);
  assert.equal((await post(Array(51).fill({ id: oid(1) }))).status, 400);
});

test("장바구니 최신 가격 옵션 재고·품절·중고 라켓 혼합 배치", async () => {
  const id = oid(0);
  const gaugeInventories = [{ value: "g", stock: 4 }];
  const colorInventories = [{ value: "c", stock: 3 }];
  const variantInventories = [{ gaugeValue: "g", colorValue: "c", stock: 2 }];
  const products = [{ gaugeInventories, colorInventories, variantInventories }, { gaugeInventories }, { colorInventories }, {}]
    .map((doc, i) => ({ ...doc, _id: oid(i), price: 11000, inventory: { stock: i === 3 ? 0 : 5 } }));
  const { post, calls } = snapshotHarness(products, [
    { _id: oid(4), price: 100000, quantity: 3, marketing: { isSale: true, salePrice: 80000 } },
  ], [{ _id: oid(4), count: 1 }]);
  const { items } = await (await post([
    { id, selectedGauge: "g", selectedColor: "c" }, { id }, { id: oid(1), selectedGauge: "g" },
    { id: oid(2), selectedColor: "c" }, { id: oid(3) }, { id: oid(4), kind: "racket" },
  ])).json();
  assert.deepEqual(items.map((i) => i.stock), [2, 0, 4, 3, 0, 2]);
  assert.equal(items[1].status, "option_missing");
  assert.equal(items[4].status, "sold_out");
  assert.equal(items[5].pricing.price, 80000);
  assert.deepEqual(calls.map((q) => q.name), ["products", "used_rackets", "rental_orders"]);
  assert.equal(calls[0].query._id.$in.length, 4);
  assert.deepEqual(calls[2].pipeline[0].$match.status.$in, ["paid", "out"]);
});

test("장바구니 최신 가격 동일 총액·재클릭·미선택 오류·잘못된 응답", () => {
  const before = [{ id: "a", price: 10000, quantity: 1 }, { id: "b", price: 20000, quantity: 1 }];
  const cart = cartHarness(before);
  const { state, priceChange, checkSelectedSnapshot } = cart;
  const rows = [available("a", 12000), available("b", 18000)];
  assert.equal(cart.cartAmounts(before).subtotal, 30000);
  for (const line of before) assert.match(checkSelectedSnapshot([line], rows), /가격이 변경/);
  state().beginSnapshot()(rows);
  const after = state().items;
  assert.equal(cart.cartAmounts(after).subtotal, 30000);
  assert.equal(checkSelectedSnapshot(after, rows), null);
  assert.ok(checkSelectedSnapshot(after, [available("a", 13000), rows[1]]));
  assert.equal(checkSelectedSnapshot([after[0]], [rows[0]]), null);
  assert.ok(checkSelectedSnapshot(after, [rows[0]]));
  assert.ok(checkSelectedSnapshot(after, [{ ...rows[0], stock: 0 }, rows[1]]));
  for (const pricing of [null, {}, { price: "12000", regularPrice: 12000 }, { price: 0, regularPrice: 0 }]) {
    const bad = [{ ...rows[0], pricing }];
    assert.ok(checkSelectedSnapshot(after, bad));
    state().beginSnapshot()(bad);
    assert.equal(state().items[0].price, 12000);
  }
  assert.equal(priceChange({ price: "12000" }, rows[0].pricing), undefined);
  assert.equal(priceChange({}, rows[0].pricing), undefined);
  assert.ok(priceChange({ price: 9000, regularPrice: 11000, salePrice: 9000 }, available("a", 10000, 11000).pricing));
});

test("장바구니 최신 가격 응답 역전·수량 변경·삭제 후 재추가·전체 삭제", async () => {
  const line = { id: "a", price: 9000, stock: 0, quantity: 2, selectedGauge: "g", image: "original" };
  const { state } = cartHarness([line, { ...line, selectedGauge: "other" }]);
  assert.ok(state().addItem({ ...line, stock: 6, quantity: 1, price: 11000, image: "new" }).success);
  const row = { ...available("a", 11000), selectedGauge: "g" };
  let resolve;
  const delayed = new Promise((done) => { resolve = done; }).then(state().beginSnapshot());
  state().beginSnapshot()([row]);
  resolve([{ ...row, pricing: available("a", 8000).pricing }]);
  assert.equal(await delayed, false);
  assert.deepEqual(state().items.map((i) => [i.price, i.quantity, i.image]), [[11000, 3, "original"], [9000, 2, "original"]]);
  const pending = state().beginSnapshot();
  state().updateQuantity("a", 4, "g");
  assert.equal(pending([row]), false);
  assert.equal(state().items[0].quantity, 4);
  const old = state().beginSnapshot();
  state().removeItem("a", "g");
  assert.equal(state().changes.size, 0);
  state().addItem({ ...line, stock: 6 });
  assert.equal(old([row]), false);
  assert.equal(state().items[1].price, 9000);
  const last = state().beginSnapshot();
  state().clearCart();
  assert.equal(last([row]), false);
  assert.deepEqual(state().items, []);
});

const preview = compileTsModule("lib/checkout-preview.ts", {
  "@/app/store/cartCheckoutSelection": selectionModule,
  "@/lib/product-pricing": pricing,
});
const mounting = compileTsModule("lib/orders/string-mounting-policy.ts");
const quoteLib = compileTsModule("lib/payments/toss/checkout-quote.ts", {
  "@/lib/public-visibility": compileTsModule("lib/public-visibility.ts"),
  "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: async () => ({}) },
  "@/lib/product-pricing": pricing,
  "@/lib/racket-pricing": compileTsModule("lib/racket-pricing.ts"),
  "@/lib/constants": compileTsModule("lib/constants.ts"),
  "@/lib/orders/string-mounting-policy": mounting,
  "@/lib/shipping-fee": compileTsModule("lib/shipping-fee.ts", { "@/lib/orders/string-mounting-policy": mounting }),
  "@/app/features/stringing-applications/lib/package-pricing": compileTsModule("app/features/stringing-applications/lib/package-pricing.ts"),
  "@/lib/passes.service": compileTsModule("lib/passes.service.ts", { "@/lib/pass-status": {} }),
});

const string = () => ({
  _id: oid(0), price: 11000, inventory: { stock: 10, salePrice: 9000, isSale: true },
  shippingFee: 4000, mountingFee: 12000, paymentGuardRevision: 99,
});
const order = (quantity = 2) => ({
  items: [{ id: oid(0), kind: "product", quantity }],
  withStringService: true, serviceIds: Array(quantity).fill(oid(0)), packageOptOut: false,
  deliveryMethod: "택배수령", pointsToUse: 0, member: true,
});

function quoteHarness(products, rackets = []) {
  const { db, catalog, calls } = snapshotHarness(products, rackets);
  const account = { pointsBalance: 10000, pointsDebt: 0, remainingCount: 0, member: true };
  const writes = [];
  const guarded = {
    collection(name) {
      const reads = name === "users" ? {
        findOne: async () => { calls.push({ name }); return account; },
      } : name === "service_passes" ? {
        find(query) {
          calls.push({ name, query });
          return {
            sort() { return this; }, limit() { return this; },
            next: async () => account.remainingCount && !account.expired
              ? { _id: oid(70), remainingCount: account.remainingCount } : null,
          };
        },
      } : db.collection(name);
      return new Proxy(reads, { get(target, field) {
        if (!(field in target)) { writes.push([name, field]); throw new Error("금지된 DB 호출"); }
        return target[field];
      } });
    },
  };
  const { POST } = compileTsModule("app/api/checkout/quote/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => account.member ? { value: "test" } : undefined }) },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: oid(99) }) },
    "@/lib/mongodb": { default: Promise.resolve({ db: () => guarded }) },
    "@/lib/checkout-preview": preview,
    "@/lib/products/cart-snapshot": catalog,
    "@/lib/payments/toss/checkout-quote": quoteLib,
    "@/lib/orders/racket-standalone-policy": { ENABLE_RACKET_STANDALONE_ORDER: false },
    "@/lib/orders/string-standalone-policy": { ENABLE_STRING_STANDALONE_ORDER: false },
  });
  const post = (input) => POST({ json: async () => input });
  const get = async (input) => {
    const res = await post(input);
    const data = await res.json();
    assert.equal(res.status, 200, data.code);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.doesNotMatch(JSON.stringify(data), /inventory|Revision|userId|passId|pointsBalance|address|email/i);
    assert.deepEqual(writes, []);
    return { input, quote: data.quote };
  };
  return { get, post, account, calls, writes, guarded, catalog };
}

test("주문서 견적 할인 종료·시작·할인가 인하 및 확인 후 재클릭", async () => {
  const product = string();
  const { get, calls } = quoteHarness([product]);
  const a = await get({ ...order(), userId: oid(42), price: 1, email: "ignored" });
  assert.equal(a.quote.payable, 46000);
  assert.equal(a.quote.discount, 4000);
  assert.deepEqual(calls.map(({ name }) => name), ["products", "service_passes", "users"]);
  product.inventory.isSale = false;
  const b = await get(order());
  assert.equal(b.quote.payable, 50000);
  const [updated] = preview.quotedItems([{ ...order().items[0], image: "kept", price: 9000,
    regularPrice: 11000, salePrice: 9000, discountRate: 18 }], b.quote);
  assert.equal(updated.price, 11000);
  assert.equal(updated.salePrice, undefined);
  assert.equal(updated.discountRate, undefined);
  assert.equal(updated.image, "kept");
  const review = preview.quoteReview(new Map());
  assert.equal(review.update(a).reopen, false);
  const diff = review.update(b);
  assert.match(diff.changes.join(), /4,000원 증가/);
  assert.equal(review.update(b).reopen, false);
  assert.equal(review.confirm(a), false);
  assert.equal(review.confirm(b), true);
  assert.deepEqual(review.update(await get(order())).changes, []);
  product.inventory.isSale = "true";
  assert.equal(review.update(await get(order())).reopen, true);
  Object.assign(product, { price: 23000, shippingFee: 3000, mountingFee: 15000 });
  product.inventory.salePrice = 19000;
  assert.equal((await get(order())).quote.payable, 71000);
  product.inventory.salePrice = 17000;
  assert.equal((await get(order())).quote.payable, 67000);
});

test("주문서 견적 패키지 사용·거부·만료·0원과 포인트 잔액 및 부채", async () => {
  const product = string();
  const { get, calls, account } = quoteHarness([product]);
  const visit = { ...order(1), deliveryMethod: "방문수령" };
  account.remainingCount = 1;
  const covered = await get(visit);
  assert.equal(covered.quote.payable, 9000);
  assert.equal((await get({ ...visit, pointsToUse: 9000 })).quote.payable, 0);
  assert.equal((await get({ ...visit, packageOptOut: true })).quote.payable, 21000);
  assert.equal((await get(order())).quote.serviceFee, 24000);
  account.expired = true;
  const expired = await get(visit);
  assert.equal(expired.quote.payable, 21000);
  assert.match(preview.differences(covered, expired, new Map()).join(), /패키지 적용 해제.*12,000원 증가/);
  assert.ok(calls.find((c) => c.name === "service_passes").query.expiresAt.$gte instanceof Date);
  account.expired = false;
  account.pointsBalance = 1000;
  account.pointsDebt = 50;
  assert.equal((await get({ ...visit, pointsToUse: 1000 })).quote.points, 950);
  assert.equal((await get({ ...visit, pointsToUse: 999 })).quote.points, 900);
  account.pointsBalance = 50000;
  const paid = await get({ ...order(1), pointsToUse: 30000 });
  assert.equal(paid.quote.points, 9000);
  assert.equal(paid.quote.payable, 4000);
  product.inventory.salePrice = 8000;
  product.shippingFee = 0;
  assert.equal((await get({ ...order(1), pointsToUse: 9000 })).quote.points, 8000);
  account.member = false;
  assert.equal((await get({ ...order(1), member: false, pointsToUse: 9000 })).quote.points, 0);
});

test("주문서 견적 동일 합계·옵션 행 연결·조회 실패·공개 조건과 재고 합산", async () => {
  const products = [10000, 20000].map((price, i) => ({
    _id: oid(i), price, shippingFee: i * 3000, inventory: { stock: 2 },
  }));
  const { get, post, writes } = quoteHarness(products);
  const req = { ...order(1), serviceIds: [], withStringService: false,
    items: products.map((doc) => ({ id: doc._id, kind: "product", quantity: 1 })) };
  const a = await get(req);
  products[0].price = 12000;
  products[1].price = 18000;
  const b = await get(req);
  assert.equal(a.quote.subtotal, 30000);
  assert.equal(b.quote.subtotal, 30000);
  assert.equal(b.quote.shippingFee, 3000);
  b.quote.lines.reverse();
  assert.ok(preview.parseQuote(req, b.quote));
  assert.match(preview.differences(a, b, new Map()).join(), /증가.*감소.*동일/);
  assert.equal(preview.parseQuote(req, { ...b.quote, lines: b.quote.lines.slice(1) }), null);
  assert.equal(preview.parseQuote(req, { ...b.quote, payable: 0 }), null);
  assert.equal((await post({ ...req, items: [] })).status, 400);
  assert.equal((await post({ ...req, member: false })).status, 401);
  products[0].isVisible = false;
  assert.equal((await post(req)).status, 409);
  products[0].isVisible = true;
  products[0].gaugeInventories = ["a", "b"].map((value) => ({ value, stock: 2 }));
  assert.equal((await post(req)).status, 409);
  const opts = { ...req, items: ["a", "b"].map((selectedGauge) => ({ ...req.items[0], selectedGauge })) };
  assert.equal((await get(opts)).quote.lines.length, 2);
  opts.items[0].quantity = 2;
  assert.equal((await post(opts)).status, 409);
  assert.deepEqual(writes, []);
});

test("주문서 견적 라켓 묶음 배송비와 구성·수량 제한", async () => {
  const product = string();
  const { get, post } = quoteHarness([product], [{ _id: oid(3), price: 125000, quantity: 2, shippingFee: 2500 }]);
  const req = order(1);
  req.items.push({ id: oid(3), quantity: 1, kind: "racket" });
  const result = await get(req);
  assert.equal(result.quote.shippingFee, 2500);
  assert.equal(result.quote.subtotal, 134000);
  assert.equal((await post({ ...req, withStringService: false })).status, 400);
  assert.equal((await post({ ...req, withStringService: false, serviceIds: [] })).status, 409);
  req.items[1].quantity = 2;
  assert.equal((await post(req)).status, 409);
});

test("주문서 견적 이전 성공·실패 및 취소를 무시한 JSON 응답 역전", async (t) => {
  const input = order();
  const result = await quoteHarness([string()]).get(input);
  const queue = [];
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true, json: () => new Promise((resolve, reject) => queue.push({ resolve, reject })),
  }));
  const requests = preview.quoteRequests();
  const a = requests.run(input);
  const b = requests.run({ ...input, pointsToUse: 100 });
  const c = requests.run(input);
  await Promise.resolve();
  queue[2].resolve({ ok: true, quote: result.quote });
  assert.deepEqual(await c, result);
  queue[1].reject(new Error("이전 실패"));
  queue[0].resolve({ ok: true, quote: result.quote });
  assert.deepEqual(await Promise.all([a, b]), [null, null]);
  const d = requests.run(input);
  requests.cancel();
  await Promise.resolve();
  queue[3].resolve({});
  assert.equal(await d, null);
});

// 실제 버튼의 이벤트 핸들러를 실행한다. 외부 통신과 SDK는 호출 기록으로 대체한다.
async function submitHarness(nice, verifyQuote, payableAmount, calls, response, releaseQuote = () => {}) {
  const ts = (await import("typescript")).default;
  const file = nice ? "NiceCheckoutButton" : "CheckoutButton";
  const { outputText } = ts.transpileModule(readFileSync(`app/checkout/${file}.tsx`, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  let stateIndex = 0;
  const jsx = (type, props) => ({ type, props });
  const stubs = {
    react: {
      useEffect() {}, useMemo: (fn) => fn(), useRef: (current) => ({ current }),
      useState: (value) => [nice && ++stateIndex === 3 ? true : value, () => {}],
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next/navigation": { useRouter: () => ({}) },
    "lucide-react": {},
    "@/components/ui/button": { Button: "button" },
    "@/lib/toast": { showErrorToast() {} },
    "@/lib/checkout-stringing-guard": compileTsModule("lib/checkout-stringing-guard.ts"),
    "@/lib/orders/checkout-idempotency": { getCheckoutIdempotencyHeaders: () => ({}) },
    "@/lib/payments/nice/purchase-browser-proof": {
      getNicePurchaseBrowserProof: async () => "mock", getNicePurchaseAttemptHeaders: () => ({}), rememberNicePurchase() {},
    },
    "@/app/store/checkoutRecoveryContext": { saveCheckoutRecoveryContext() {} },
    "@/lib/payments/nice/client-scroll-lock": { requestNicePayWithRootScrollGuard: () => calls.push("SDK") },
  };
  const mod = {};
  const fetch = async (path, options) => {
    calls.push([path, JSON.parse(options.body)]);
    return response ?? Response.json(nice ? { success: true, nice: { amount: payableAmount } } : { error: "mock" });
  };
  new Function("require", "exports", "fetch", "window", "sessionStorage", outputText)(
    (key) => { assert.ok(key in stubs, key); return stubs[key]; }, mod, fetch, { AUTHNICE: { requestPay() {} } }, {},
  );
  const view = mod.default({
    disabled: false, name: "합성", phone: "01000000000", email: "test@example.org",
    address: "", addressDetail: "", postalCode: "", deliveryRequest: "", deliveryMethod: "방문수령",
    depositor: "합성", selectedBank: "kakao", items: order(1).items, user: {}, payableAmount,
    verifyQuote, releaseQuote, payload: { totalPrice: payableAmount },
  });
  const button = nice ? view.props.children[0] : view.props.children;
  assert.equal(button.type, "button");
  return button.props.onClick;
}

test("주문서 견적 변경 시 두 버튼 중단·확인 후 재클릭·중복 방지와 0원 분기", async () => {
  const product = string();
  const { get } = quoteHarness([product]);
  const initial = await get(order());
  product.inventory.isSale = false;
  const latest = await get(order());
  for (const nice of [false, true]) {
    const calls = [];
    const review = preview.quoteReview(new Map());
    review.update(initial);
    let count = 0;
    const verify = async () => {
      count++;
      return review.update(latest).changes.length ? null : { expectedQuote: preview.expectedQuote(latest), current: () => true };
    };
    const click = await submitHarness(nice, verify, initial.quote.payable, calls);
    await Promise.all([click(), click()]);
    assert.equal(count, 1);
    assert.deepEqual(calls, []);
    assert.equal(review.confirm(latest), true);
    assert.deepEqual(calls, []);
    const retry = await submitHarness(nice, verify, latest.quote.payable, calls);
    await Promise.all([retry(), retry()]);
    assert.equal(count, 2);
    assert.equal(calls[0][0], nice ? "/api/payments/nice/prepare" : "/api/orders");
    if (nice) assert.equal(calls[1], "SDK");
    else assert.equal(calls[0][1].expectedPayableAmount, 50000);
    const zeroCalls = [];
    const zero = await submitHarness(nice, async () => ({ expectedQuote: { payable: 0 }, current: () => true }), 0, zeroCalls);
    await zero();
    if (nice) assert.deepEqual(zeroCalls, []);
    else assert.equal(zeroCalls[0][1].expectedPayableAmount, 0);
  }
});

test("주문서 견적 직접 배송·포인트 입력과 외부 가격 변동 구분 및 레거시 가격 복원", async () => {
  const product = string();
  const { get, account } = quoteHarness([product]);
  const input = order(1);
  const before = await get(input);
  const key = getCartLineKey(input.items[0]);
  const same = preview.quoteReview(new Map([[key, "9000"]]));
  assert.equal(same.update(before).reopen, false);
  assert.ok(preview.quoteReview(new Map([[key, 11000]])).update(before).reopen);
  product.price = 13000;
  assert.equal(same.update(await get(input)).reopen, false);
  const visit = { ...input, deliveryMethod: "방문수령" };
  assert.equal(same.update(await get(visit)).reopen, false);
  assert.equal(same.update(await get(input)).reopen, false);
  const use = { ...input, pointsToUse: 1000 };
  assert.equal(same.update(await get(use)).reopen, false);
  account.pointsBalance = 950;
  assert.ok(same.update(await get(use)).reopen);
  const adjusted = await get({ ...use, pointsToUse: 900 });
  assert.match(same.update(adjusted).changes.join(), /900P/);
  assert.ok(same.confirm(adjusted));
  assert.deepEqual(same.update(adjusted).changes, []);
  product.inventory.salePrice = 10000;
  product.shippingFee = 3000;
  const offset = await get(input);
  assert.equal(offset.quote.payable, before.quote.payable);
  assert.match(preview.differences(before, offset, new Map()).join(), /배송비.*동일/);
  assert.equal(same.update(await get(visit)).reopen, true);
});

test("주문서 견적 바로구매와 통합 구매의 저장 단가 변경 및 장착비 0원", async () => {
  const product = string();
  Object.assign(product, { mountingFee: 0, price: 25000 });
  product.inventory.salePrice = 15000;
  const { get } = quoteHarness([product], [{ _id: oid(1), price: 125000, status: "available", shippingFee: 0 }]);
  const input = order(1);
  const stored = new Map([[getCartLineKey(input.items[0]), 25000]]);
  const single = await get(input);
  assert.equal(single.quote.serviceFee, 0);
  assert.match(preview.differences(null, single, stored).join(), /25,000원 → 15,000원/);
  input.items.push({ id: oid(1), kind: "racket", quantity: 1 });
  product.inventory.salePrice = 19000;
  const a = await get(input);
  product.inventory.salePrice = 23000;
  const b = await get(input);
  assert.deepEqual([a.quote.payable, b.quote.payable], [144000, 148000]);
  assert.equal(b.quote.lines.find((line) => line.kind === "racket").price, 125000);
});

// 견적과 Prepare는 같은 합성 상품을 서로 다른 시점에 읽는다. 저장 경계 외 모든 쓰기는 금지한다.
function prepareHarness(products, rackets = []) {
  const { get, account, guarded, catalog, writes } = quoteHarness(products, rackets);
  const { POST } = compileTsModule("app/api/payments/nice/prepare/route.ts", {
    "next/server": { NextResponse: Response },
    "next/headers": { cookies: async () => ({ get: () => account.member ? { value: "test" } : undefined }) },
    "@/lib/auth.utils": { verifyAccessToken: () => ({ sub: oid(99) }) },
    "@/lib/auth/guest-resource-access.server": {},
    "@/lib/mongodb": { default: Promise.resolve({ db: () => guarded }) },
    "@/lib/checkout-preview": preview,
    "@/lib/products/cart-snapshot": catalog,
    "@/lib/payments/toss/checkout-quote": quoteLib,
    "@/lib/payments/provider-flags": { isNicePaymentsEnabled: () => true },
    "@/lib/payments/nice/server": { createNiceOrderId: () => "order", buildNiceOrderName: () => "합성" },
    "@/lib/getBaseUrl": { getBaseUrl: () => "https://example.invalid" },
    "@/lib/payments/nice/purchase-intent": { nicePurchaseReceiptCookie: () => "test", canReviewNiceQuote: async () => true },
    "@/lib/payments/toss/session": { ensureTossPaymentSessionIndexes: async () => writes.push("indexes") },
    "@/lib/payments/nice/product-prepare": {
      ProductUnavailable: class extends Error {},
      saveNicePreparation: async (_, attempt, payment) => { writes.push({ attempt, payment }); return { revision: "r" }; },
    },
  });
  const request = ({ input, quote }) => ({
    items: input.items.map(({ id, ...it }) => ({ ...it, productId: id })),
    shippingInfo: { deliveryMethod: input.deliveryMethod, withStringService: input.withStringService },
    pointsToUse: input.pointsToUse,
    stringingApplicationInput: input.withStringService ? { packageOptOut: input.packageOptOut,
      stringTypes: input.serviceIds, lines: input.serviceIds.map(stringProductId => ({ stringProductId })) } : undefined,
    expectedQuote: preview.expectedQuote({ input, quote }),
  });
  async function check(body, status = 409, code = "CHECKOUT_QUOTE_CHANGED") {
    const state = () => JSON.stringify({ products, rackets, account });
    const before = state();
    const key = process.env.NICEPAY_CLIENT_KEY;
    process.env.NICEPAY_CLIENT_KEY = "fixture";
    try {
      const res = await POST(new Request("https://example.invalid/prepare", { method: "POST", body: JSON.stringify(body) }));
      const json = await res.json();
      assert.equal(res.status, status, JSON.stringify(json));
      assert.equal(state(), before);
      if (status === 200) {
        assert.equal(json.nice.amount, body.expectedQuote.payable);
        assert.equal(writes.length, 2);
        assert.equal(writes[0], "indexes");
        assert.ok(!("expectedQuote" in writes[1].attempt.payload));
        assert.ok(!("expectedQuote" in writes[1].payment.checkoutPayload));
        writes.length = 0;
      } else {
        assert.equal(json.code, code);
        assert.deepEqual(Object.keys(json).sort(), ["code", "error", "success"]);
        assert.deepEqual(writes, []);
      }
    } finally {
      if (key === undefined) delete process.env.NICEPAY_CLIENT_KEY;
      else process.env.NICEPAY_CLIENT_KEY = key;
    }
  }
  return { get, check, request, account };
}

for (const [title, before, after, change] of [
  ["할인 종료", 46000, 50000, p => { p.inventory.isSale = false; }],
  ["할인 시작", 50000, 46000, p => { p.inventory.isSale = 1; }],
  ["Demo 인하", 71000, 67000, p => { p.inventory.salePrice = "17000"; }],
  ["배송 상쇄", 46000, 46000, p => { p.inventory.salePrice = 10000; p.shippingFee = 2000; }],
  ["장착비 인상", 46000, 48000, p => { p.mountingFee = 13000; }],
  ["무료배송", 46000, 42000, p => { p.shippingFee = 0; }],
]) test("Prepare 견적 " + title, async () => {
  const p = string();
  if (before === 50000) p.inventory.isSale = false;
  if (before === 71000) {
    Object.assign(p, { price: 23000, shippingFee: 3000, mountingFee: 15000 });
    Object.assign(p.inventory, { salePrice: "19000", isSale: "true" });
  }
  const { get, check, request } = prepareHarness([p]);
  const first = await get(order());
  assert.equal(first.quote.payable, before);
  change(p);
  const latest = await get(order());
  assert.equal(latest.quote.payable, after);
  await check(request(first));
  await check(request(latest), 200);
});

test("Prepare 견적 동일 합계·순서·옵션·수량·누락 및 중복", async () => {
  const products = [10000, 20000].map((price, i) => ({
    _id: oid(i), price, shippingFee: 4000, inventory: { stock: 10 }, productRevision: 3,
  }));
  const { get, check, request } = prepareHarness(products);
  const input = { ...order(1), serviceIds: [], withStringService: false,
    items: products.map(({ _id }) => ({ id: _id, kind: "product", quantity: 1 })) };
  const body = request(await get(input));
  assert.equal(body.expectedQuote.payable, 34000);
  body.expectedQuote.lines.reverse();
  await check(body, 200);
  for (const edit of [
    rows => rows.pop(), rows => rows[0].quantity++, rows => { rows[0].selectedGauge = "g"; },
    rows => { rows[1].selectedColor = "c"; }, rows => { rows[1].kind = "racket"; },
  ]) {
    const copy = structuredClone(body);
    edit(copy.expectedQuote.lines);
    await check(copy);
  }
  for (const key of ["items", "lines"]) {
    const copy = structuredClone(body);
    const rows = key === "items" ? copy.items : copy.expectedQuote.lines;
    rows.push(rows[0]);
    await check(copy, 400, "INVALID_CHECKOUT_QUOTE");
  }
  products[0].price += 2000;
  products[1].price -= 2000;
  assert.equal((await get(input)).quote.payable, 34000);
  await check(body);
  products[0].isDeleted = true;
  await check(body, 409, "PRODUCT_NOT_AVAILABLE");
});

test("Prepare 견적 누락·비정상 수치·정가만 변경·구매 불가", async () => {
  const p = string();
  const { get, check, request } = prepareHarness([p]);
  const body = request(await get(order()));
  for (const expectedQuote of [null, undefined, true, [], "46000", ...[false, -1, 1.5, {}, " ", 2 ** 53].map(
    payable => ({ ...body.expectedQuote, payable }))]) await check({ ...body, expectedQuote }, 400, "INVALID_CHECKOUT_QUOTE");
  for (const quantity of [null, 0, -1, 1.5, true, [], " "])
    await check({ ...body, items: [{ ...body.items[0], quantity }] }, 400, "INVALID_CHECKOUT_QUOTE");
  Object.assign(p, { name: "새 이름", price: "13000" });
  await check(body, 200);
  for (const price of [null, undefined, " ", -1, [], {}, true, 0, NaN, Infinity, 2 ** 53]) {
    p.price = price;
    await check(body, 400, "INVALID_AMOUNT");
  }
  p.price = 11000;
  p.inventory.stock = 0;
  await check(body, 409, "PRODUCT_NOT_AVAILABLE");
});

test("Prepare 견적 패키지·부채·포인트 상한·방문 0원·회원 변경", async () => {
  const p = string();
  const { get, check, request, account } = prepareHarness([p]);
  account.remainingCount = 2;
  const input = { ...order(), deliveryMethod: "방문수령", pointsToUse: 10000 };
  const body = request(await get(input));
  await check(body, 200);
  account.remainingCount--;
  await check(body);
  account.remainingCount++;
  account.expired = true;
  await check(body);
  await check(request(await get({ ...input, packageOptOut: true })), 200);
  account.expired = false;
  account.pointsDebt = 50;
  await check(body);
  account.pointsDebt = 0;
  account.pointsBalance = 9000;
  await check(body);
  account.pointsBalance = 10000;
  p.inventory.salePrice = 4500;
  assert.equal((await get(input)).quote.payable, 0);
  await check(body);
  account.member = false;
  await check(body, 401, "AUTH_CHANGED");
});

test("Prepare 견적 두 버튼의 확정 변경·일반 충돌·늦은 입력 변경 구분", async () => {
  for (const nice of [true, false]) {
    for (const kind of ["changed", "conflict", "stale", "wrong-amount"]) {
      const calls = [], releases = [];
      const code = kind === "changed" ? (nice ? "CHECKOUT_QUOTE_CHANGED" : "PAYMENT_AMOUNT_MISMATCH") : "PAYMENT_PROCESSING_FAILED";
      const response = nice && kind === "wrong-amount" ? Response.json({ success: true, nice: { amount: 50000 } })
        : Response.json({ success: false, code }, { status: 409 });
      const verify = async () => ({ expectedQuote: { payable: 46000 }, current: () => kind !== "stale" });
      const click = await submitHarness(nice, verify, 49000, calls, response, changed => releases.push(!!changed));
      await Promise.all([click(), click()]);
      assert.deepEqual(releases, [kind === "changed"]);
      assert.equal(calls.length, kind === "stale" ? 0 : 1);
      if (calls.length) assert.equal(nice ? calls[0][1].expectedQuote.payable : calls[0][1].expectedPayableAmount, 46000);
    }
  }
});

test("Prepare 견적 동일 ID 라켓·스트링과 같은 상품 복수 옵션", async () => {
  const p = string();
  const racket = { _id: p._id, price: 125000, quantity: 2, shippingFee: 2500 };
  const { get, check, request } = prepareHarness([p], [racket]);
  const bundle = order(1);
  bundle.items.push({ id: p._id, kind: "racket", quantity: 1 });
  const mixed = request(await get(bundle));
  mixed.expectedQuote.lines.reverse();
  await check(mixed, 200);
  mixed.items[1].quantity++;
  await check(mixed, 409, "BUNDLE_QTY_MISMATCH");
  p.gaugeInventories = ["a", "b"].map(value => ({ value, stock: 3 }));
  p.colorInventories = ["blue", "red"].map(value => ({ value, stock: 3 }));
  p.variantInventories = [{ gaugeValue: "a", colorValue: "blue", stock: 3 }, { gaugeValue: "b", colorValue: "red", stock: 3 }];
  const input = order(3);
  input.items = p.variantInventories.map(({ gaugeValue, colorValue }, i) => ({
    ...input.items[0], selectedGauge: gaugeValue, selectedColor: colorValue, quantity: i + 1,
  }));
  const options = request(await get(input));
  options.expectedQuote.lines.reverse();
  await check(options, 200);
  options.items.reverse();
  await check(options, 200);
  options.items[0].selectedColor = "blue";
  await check(options, 409, "PRODUCT_NOT_AVAILABLE");
});

test("Prepare 견적 실제 CheckoutQuote 갱신·닫기·명시 확인·재클릭과 입력 복귀", async () => {
  const product = string();
  const { get } = quoteHarness([product]);
  const first = await get(order());
  product.inventory.isSale = false;
  const next = await get(order());
  const ts = (await import("typescript")).default;
  const { outputText } = ts.transpileModule(readFileSync("app/checkout/_components/CheckoutQuote.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const hooks = [], timers = new Set();
  let index, result = first, requests = 0;
  const useState = initial => {
    const key = index++;
    if (!(key in hooks)) hooks[key] = typeof initial === "function" ? initial() : initial;
    return [hooks[key], value => { hooks[key] = typeof value === "function" ? value(hooks[key]) : value; }];
  };
  const jsx = (type, props) => ({ type, props });
  const stubs = {
    react: { useState, useRef: current => useState({ current })[0], useMemo: fn => useState(fn)[0],
      useLayoutEffect(fn, deps) {
        const key = index++;
        if (JSON.stringify(deps) === hooks[key]?.deps) return;
        hooks[key]?.cleanup?.();
        hooks[key] = { deps: JSON.stringify(deps), cleanup: fn() };
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/components/ui/button": { Button: "button" },
    "@/components/ui/dialog": { Dialog: "dialog", DialogContent: "content" },
    "@/lib/checkout-preview": { ...preview, quoteRequests: () => ({
      cancel() {}, async run() { requests++; if (!result) throw Error("조회 실패"); return result; },
    }) },
  };
  const mod = {};
  new Function("require", "exports", "window", outputText)(id => stubs[id], mod, {
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    addEventListener() {}, removeEventListener() {},
  });
  function render(formStamp = "A") {
    index = 0;
    return mod.default({ formStamp, memberKey: "member", input: first.input,
      stored: [{ ...first.input.items[0], name: "합성", price: 9000 }],
      children: view => view, onBusy() {}, onZero() {} });
  }
  async function tick() {
    assert.equal(timers.size, 1);
    for (const fn of timers) fn();
    timers.clear();
    await Promise.resolve();
    return render();
  }
  render();
  const view = await tick();
  const confirmed = await view.verify();
  assert.equal(confirmed.expectedQuote.payable, 46000);
  render("B");
  render();
  assert.equal(confirmed.current(), false);
  result = null;
  view.release(true);
  render();
  const failed = await tick();
  assert.equal(failed.ready, false);
  result = next;
  await failed.notice.props.children[1].props.onClick();
  const pending = render();
  const dialog = pending.notice.props.children[2];
  assert.equal(dialog.props.open, true);
  dialog.props.onOpenChange(false);
  assert.equal(await render().verify(), null);
  dialog.props.children[0].props.onClick();
  const reopened = render().notice.props.children[2];
  assert.equal(reopened.props.open, true);
  reopened.props.children[1].props.children.at(-1).props.children.at(-1).props.onClick();
  assert.equal(requests, 4);
  const retry = render();
  assert.equal(retry.ready, true);
  assert.equal((await retry.verify()).expectedQuote.payable, 50000);
  assert.equal(requests, 5);
});

test("상품 상세 수량별 교체서비스 합계와 장바구니·바로구매 단가 및 주문서 견적 일치", async () => {
  const imports = { "@/lib/product-pricing": pricing };
  const { getProductDetailTotals } = compileTsModule("app/products/[id]/ProductDetailClient.utils.ts", {
    ...imports, "@/lib/constants": {}, "@/lib/formatGaugeLabel": {}, "@/lib/badge-style": {},
  });
  const { buildProductDetailCartItem } = compileTsModule("app/products/[id]/ProductDetailCartItem.utils.ts", imports);
  const { getProductDetailBuyNowWithServiceCheckoutTarget } = compileTsModule("app/products/[id]/ProductDetailCheckoutTarget.utils.ts");
  for (const [price, salePrice, mountingFee, shippingFee, totals, shipped] of [
    [11000, 9000, 12000, 4000, [21000, 42000, 63000], 46000],
    [23000, 19000, 15000, 3000, [34000, 68000, 102000], 71000],
  ]) {
    const product = { ...string(), price, mountingFee, shippingFee, inventory: { stock: 3, isSale: true, salePrice } };
    const { get } = quoteHarness([product]);
    const displayPrice = pricing.getProductPriceDisplayMeta(product).salePrice;
    for (const quantity of [1, 2, 3, 2, 1]) {
      const item = buildProductDetailCartItem({ product, displayPrice, quantity, effectiveStock: 3 });
      assert.equal(item.price, salePrice);
      assert.equal(item.quantity, quantity);
      assert.equal("mountingFee" in item, false);
      const target = getProductDetailBuyNowWithServiceCheckoutTarget({ mountingFee });
      assert.equal(new URL(target, "https://example.invalid").searchParams.get("mountingFee"), String(mountingFee));
      const detail = getProductDetailTotals(displayPrice, mountingFee, quantity);
      assert.equal(detail.serviceTotal, totals[quantity - 1]);
      const { quote } = await get({ ...order(quantity), deliveryMethod: "방문수령" });
      assert.equal(detail.qtyTotal, quote.subtotal);
      assert.equal(detail.mountingFeeTotal, quote.baseServiceFee);
      assert.equal(detail.serviceTotal, quote.payable);
    }
    assert.equal((await get(order(2))).quote.payable, shipped);
    for (const [isSale, sale, expected] of [
      ["true", String(salePrice), salePrice], [1, salePrice, salePrice],
      [false, salePrice, price], ["false", salePrice, price], ["1", salePrice, price],
      [true, 0, price], [true, price, price], [true, price + 1, price],
    ]) {
      const meta = pricing.getProductPriceDisplayMeta({ price: String(price), inventory: { isSale, salePrice: sale } });
      assert.equal(getProductDetailTotals(meta.salePrice ?? price, 0, 2).serviceTotal, expected * 2);
    }
  }
  assert.equal(mounting.isMountableStringByFee(0), true);
  for (const fee of [undefined, null, -1, "12000", "invalid", true, Infinity, NaN])
    assert.equal(mounting.isMountableStringByFee(fee), false);
});
