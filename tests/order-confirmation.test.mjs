import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const functions = ["formatPrice", "escapeHTML", "getProductImageRecord", "renderProductImage",
  "getDemoShippingMethod", "receiptAvailable", "renderPaidReceipt", "openPaidReceipt", "handleApplicationRoute"]
  .map(name => {
    const start = source.indexOf("function " + name + "(");
    assert.notEqual(start, -1, name);
    return source.slice(start, source.indexOf("\n}", start) + 2);
  }).join("\n");

async function render(overrides, reload = true) {
  const order = {
    id: 16, payment_method: "cod", status: "pending", payment_status: "unpaid",
    checkout_gate: "ready", checkout_review_status: "not_required", checkout_authentication_status: "none",
    total_amount: 123000, items: [{product_id:1, product_name:"Test product", quantity:1, subtotal:123000}],
    shipping_method: "standard", ...overrides
  };
  const location = {hash: reload ? "#order-confirmation/16" : "#checkout", pathname:"/"};
  const content = {};
  const context = {
    location, history:{replaceState: (_, __, url) => { location.hash = url.slice(1); }},
    window:{location, scrollTo() {}}, currentUser:null, resumedCheckoutOrder:null,
    customerRouteRequestId:0, customerPages:{}, customerOrdersSection:{}, orderTrackingSection:{},
    hideCheckoutPage() {}, cartOverlay:{classList:{remove() {}}},
    document:{body:{classList:{toggle() {}}}, getElementById: id => id === "order-receipt-content" ? content : {}},
    demoCheckoutConfig:{shipping_methods:[{id:"standard",estimate:"3 ngày"}]},
    IMAGE_MANIFEST:{}, DEFAULT_IMAGE_FALLBACK:"placeholder.svg",
    customerApiRequest: async path => { assert.equal(path, "/api/orders/16"); return order; },
    order
  };
  runInNewContext(functions + (reload ? "\nhandleApplicationRoute();" : "\nopenPaidReceipt(order);"), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(location.hash, "#order-confirmation/16");
  return content.innerHTML || content.textContent;
}

for (const action of ["monitor_only", null]) {
  test("COD " + (action || "ALLOW") + " opens and reloads an unpaid receipt", async () => {
    for (const reload of [false, true]) {
      const html = await render({enforcement_action:action}, reload);
      assert.match(html, /Đặt hàng thành công/);
      assert.match(html, /Đơn hàng #16/);
      assert.match(html, /Test product/);
      assert.match(html, /123\.000/);
      assert.match(html, /Thanh toán khi nhận hàng/);
      assert.match(html, /3 ngày/);
    }
  });
}

for (const payment_method of ["cod", "bank_transfer"]) {
  test(payment_method + " pending manual review", async () => {
    assert.match(await render({payment_method, checkout_gate:"review", checkout_review_status:"pending"}), /Chờ duyệt/);
  });
}

test("unconfirmed online payments and blocked COD never show success", async () => {
  for (const data of [{payment_method:"stripe_card"}, {payment_method:"vnpay"}, {checkout_gate:"denied"},
    {checkout_gate:"challenge"}, {status:"cancelled"}]) {
    assert.doesNotMatch(await render(data), /Đặt hàng thành công|Cảm ơn bạn|Đang kiểm tra/);
  }
  for (const data of [{payment_method:"vnpay",payment_status:"paid"}, {payment_method:"stripe_card",research_payment:"completed"}]) {
    assert.match(await render(data), /Cảm ơn bạn/);
  }
});
