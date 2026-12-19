const { createRequire } = require("node:module"), from = createRequire(process.cwd() + "/package.json");
const { Miniflare } = from("miniflare"), { buildSync } = from("esbuild"), { unstable_splitSqlQuery } = from("wrangler");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright"), fs = require("fs");
(async () => {
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const app = buildSync({ entryPoints: ["workers/worker.ts"], bundle: true, format: "esm", platform: "browser", write: false }).outputFiles[0].text;
  const settings = Object.fromEntries(fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, "")];
  }));
  const stripe = {};
  for (const k of ["STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]) stripe[k] = settings[k];
  if (!stripe.STRIPE_SECRET_KEY.startsWith("sk_test_")) throw Error("sandbox required");
  const mf = new Miniflare(from("miniflare").convertV4MiniflareOptions({ modules: true, script: app, compatibilityDate: "2025-04-01", d1Databases: ["DB"], bindings: { ...stripe, SECRET_KEY: secret, CORS_ORIGINS: "http://localhost:5501", RESEARCH_CARD_3DS: "true" } }));
  let b;
  try {
    const db = await mf.getD1Database("DB");
    for (const f of fs.readdirSync("workers/migrations").filter((x) => x.endsWith(".sql")).sort()) {
      for (const q of unstable_splitSqlQuery(fs.readFileSync("workers/migrations/" + f, "utf8"))) await db.prepare(q).run();
    }
    const out = buildSync({ entryPoints: ["workers/security.ts"], bundle: true, format: "cjs", platform: "node", write: false }).outputFiles[0].text;
    const auth = { exports: {} };
    new Function("module", "exports", "require", out)(auth, auth.exports, from);
    const token = await auth.exports.createAccessToken(1, secret);
    for (const sql of ["INSERT INTO users(id,full_name,email,email_normalized,password_hash,phone,address) VALUES(1,'Research QA','qa@example.invalid','qa@example.invalid','unused','0908123012','Research QA street')", "INSERT INTO products(id,name,category,price,stock) VALUES(11,'Research item','Test',100000,10)", "INSERT INTO orders(id,user_id,recipient_name,recipient_phone,shipping_address,total_amount,payment_method,checkout_fingerprint) VALUES(1,1,'Research QA','0908123012','Research QA street',100000,'bank_transfer','stripe_card:qa')", "INSERT INTO order_items(order_id,product_id,product_name,unit_price,quantity,subtotal) VALUES(1,11,'Research item',100000,1,100000)", "INSERT INTO fraud_assessments(order_id,checkout_id,risk_score,risk_level,adaptive_decision,authentication_status,authentication_method,created_at) VALUES(1,'qa-evaluation',35,'medium','ALLOW','none','none',datetime('now'))", "INSERT INTO stripe_card_orders(order_id,research_only,started_at) VALUES(1,1,datetime('now'))"]) await db.prepare(sql).run();
    const scenario=process.env.QA_INITIAL_DECISION;
    if (!["ALLOW","CHALLENGE","REVIEW","DENY"].includes(scenario)) throw Error("Select an initial decision");
    await db.prepare("UPDATE fraud_assessments SET adaptive_decision=?, authentication_status=?,authentication_method=?,review_status=? WHERE order_id=1").bind(scenario,scenario==="CHALLENGE"?"required":"none",scenario==="CHALLENGE"?"research_3ds":scenario==="REVIEW"?"manual_review":"none",scenario==="REVIEW"?"pending":"not_required").run();
    await db.prepare("INSERT INTO users(id,full_name,email,email_normalized,password_hash,role) VALUES(2,'Admin QA','admin@example.invalid','admin@example.invalid','unused','admin')").run();
    b = await chromium.launch({ channel: "msedge" });
    const ctx = await b.newContext();
    const p = await ctx.newPage();
    p.setDefaultTimeout(25e3);
    await p.addInitScript(({ token: token2 }) => {
      if (window === window.top && location.origin === "http://localhost:5501" && !sessionStorage.qaSeed) {
        localStorage.setItem("hoangdz_token", token2);
        localStorage.setItem("hoangdz_cart", JSON.stringify([{ id: 11, quantity: 1 }]));
        sessionStorage.qaSeed = "1";
      }
    }, { token });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    const assert=from("node:assert/strict"), dir="artifacts/card-policy/";
    fs.mkdirSync(dir,{recursive:true});
    const shot=async(name)=>{await p.waitForTimeout(450);await p.screenshot({path:dir+name+".png"})};

    let starts = 0;
    let stripeCalls = 0;
    await ctx.route("**/*", async (r) => {
      const req = r.request(), u = new URL(req.url());
      if (u.port === "8787" && req.method()==="GET" && ["/api/payments/vnpay/status","/api/demo/checkout-config"].includes(u.pathname)) return r.continue();
      if (u.port === "8787") {
        if (u.pathname.endsWith("/research-start")) starts++;
        const h = await req.allHeaders();
        const resp = await mf.dispatchFetch(u.href, { method: req.method(), headers: h, ...req.postData() ? { body: req.postData() } : {} });
        if (resp.status >= 400) console.log("HTTP", req.method(), u.pathname, resp.status);
        return r.fulfill({ status: resp.status, headers: Object.fromEntries(resp.headers), body: Buffer.from(await resp.arrayBuffer()) });
      }
      if (u.hostname.endsWith("stripe.com")) {
        stripeCalls++;
        return r.continue();
      }
      return u.hostname === "localhost" ? r.continue() : r.abort();
    });
    await p.goto("http://localhost:5501/#checkout", { waitUntil: "domcontentloaded" });
    await p.locator("#checkout-resume-existing").click();
    async function call(action,data={}) {
      return mf.dispatchFetch("http://localhost:8787/api/payments/card/"+action,{method:"POST",headers:{Origin:"http://localhost:5501",Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({order_id:1,...data})});
    }
    assert(!await p.locator("#checkout-passkey-retry").count());
    if(scenario==="DENY"||scenario==="REVIEW") {
      assert((await call("prepare")).status>=400);
      assert((await call("research",{attempt_id:"not-issued",code:process.env.QA_RESEARCH_CODE})).status>=400);
      await shot(scenario);
      if(scenario==="DENY"){assert(!(await p.locator("#research-card-dialog").isVisible()));console.log("DENY blocked browser and API");return;}
    }
    if(scenario==="REVIEW"){
    await p.locator("#checkout-review-refresh").waitFor();
    const adminCtx=await b.newContext();
    await adminCtx.addInitScript(t=>{if(location.origin==="http://localhost:5501")localStorage.setItem("hoangdz_token",t)},await auth.exports.createAccessToken(2,secret));
    await adminCtx.route("**/*",async r=>{const q=r.request();if(new URL(q.url()).port!=="8787")return r.continue();const res=await mf.dispatchFetch(q.url(),{method:q.method(),headers:await q.allHeaders(),...(q.postData()?{body:q.postData()}:{})});return r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())})});
    const admin=await adminCtx.newPage();await admin.goto("http://localhost:5501/admin.html");await admin.locator("[data-admin-tab=fraud]").click();
    admin.once("dialog",d=>d.accept("Sandbox checkout review QA"));const approved=admin.waitForResponse(r=>r.url().endsWith("/1/review")&&r.request().method()==="POST");
    await admin.locator("[data-fraud-review=approved]").click();assert((await approved).ok());
    await p.locator("#checkout-review-refresh").click();await p.locator("#checkout-review-refresh").waitFor({state:"hidden"});
    console.log("Admin approval -> confirmed status on existing customer order");
    }
    const submit = p.locator("#checkout-form button[type=submit]");
    await submit.click();
    const dialog = p.locator("#research-card-dialog");
    assert((await call("finish")).status>=400);
    assert((await call("research",{attempt_id:"unused",code:process.env.QA_RESEARCH_CODE})).status>=400);
    assert((await call("research-start",{})).status>=400);

    async function enterCard() {
      await p.locator("#stripe-cardholder-name").fill("Research QA");
      for (const [field, ac, v] of [["number", "cc-number", (starts===1 ? "4000000000003220":"4242".repeat(4))], ["expiry", "cc-exp", "1230"], ["cvc", "cc-csc", "123"]]) await p.frameLocator("#stripe-card-" + field + " iframe[role=presentation]").locator("input[autocomplete=" + ac + "]").fill(v);
    }
    for (const outcome of ["wrong", "cancel", "correct"]) {
      await enterCard();
      await p.waitForFunction(()=>stripeFields && Object.values(stripeFields.complete).every(Boolean));
      await submit.click();
      try { await dialog.waitFor(); } catch (e) {
        console.error("Checkout status:",await p.locator("#checkout-risk-status").innerText(), "challenge starts:",starts);
        throw e;
      }
      await shot(scenario+"-"+outcome);
      if (outcome === "correct") {
        await p.reload({ waitUntil: "domcontentloaded" });
        await p.locator("#checkout-resume-existing").click();
        await submit.click();
        await dialog.waitFor();
      }
      if (outcome === "cancel") await dialog.getByRole("button", { name: "Hủy", exact: true }).click();
      else {
        await dialog.locator("input").fill(outcome === "wrong" ? "99999" : process.env.QA_RESEARCH_CODE);
        await dialog.getByRole("button", { name: "Xác nhận", exact: true }).click();
      }
      if (outcome !== "correct") {
        await p.locator("#checkout-risk-status").filter({ hasText: outcome === "wrong" ? "Thẻ không được xác minh" : "đã hủy" }).waitFor();
        if (await p.locator("#stripe-cardholder-name").inputValue() !== "" || await dialog.isVisible() || await dialog.locator("input").inputValue() !== "" || await p.locator("#checkout-address").inputValue() !== "Research QA street" || await p.evaluate(() => cart.length) !== 1) throw Error("failed reset");
        const before = starts;
        await submit.click();
        if (before !== starts || await dialog.isVisible()) throw Error("card reused");
        console.log(outcome, "cleared, cart and delivery retained; retry needs new card");
      }
    }
    await p.getByRole("heading", { name: "Cảm ơn bạn đã đặt hàng!" }).waitFor();
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.getByRole("heading", { name: "Cảm ơn bạn đã đặt hàng!" }).waitFor();
    console.log("receipt", new URL(p.url()).hash, "cart", await p.evaluate(() => cart.length), "starts", starts);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orders").first()).n,1);
    assert.deepEqual(await db.prepare("SELECT payment_status,intent_id,research_completed_at IS NOT NULL AS completed FROM orders JOIN stripe_card_orders ON stripe_card_orders.order_id=orders.id").first(),{payment_status:"unpaid",intent_id:null,completed:1});
    await shot(scenario+"-receipt");
    if (errors.length) throw Error("browser page errors " + errors.join(","));
    console.log(scenario,"verified without extra orders or a PaymentIntent");
    if (starts !== 3 || await p.evaluate(() => cart.length) !== 0) throw Error("unexpected retry or cart");
    console.log("attempts", (await db.prepare("SELECT outcome FROM card_research_attempts ORDER BY started_at").all()).results, "order", await db.prepare("SELECT o.payment_status,s.intent_id,s.research_completed_at IS NOT NULL AS demo_complete FROM orders o JOIN stripe_card_orders s ON o.id=s.order_id").first());
  } finally {
    await b?.close();
    await mf.dispose();
  }
})().catch((e) => {
  console.error(e.message.split("\n").filter((line) => !line.includes("http")).slice(0, 7).join("\n").slice(0, 650));
  process.exitCode = 1;
});

