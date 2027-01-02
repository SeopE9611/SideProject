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
  const { POST } = compileTsModule("app/api/cart/stock-snapshot/route.ts", {
    "@/lib/mongodb": { getDb: async () => db },
    "@/lib/products/string-stock": stock,
    "@/lib/product-pricing": pricing,
    "@/lib/racket-pricing": compileTsModule("lib/racket-pricing.ts"),
    "@/lib/public-visibility": compileTsModule("lib/public-visibility.ts"),
    "@/lib/public-visibility-viewer": { getVisibilityViewerFromCookies: async () => ({}) },
    "next/server": { NextResponse: Response },
  });
  return { calls, post: (items) => POST({ json: async () => ({ items }) }) };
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
