// Run against an already built local site. Every API response here is synthetic.
// No credentials, payment fields or network access outside the loopback site.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const origin = "http://127.0.0.1:5501";
const endpoints = "http://127.0.0.1:8787";
const headers = {
    "Access-Control-Allow-Origin":origin,
    "Access-Control-Expose-Headers":"Retry-After",
    "Access-Control-Allow-Headers":"Authorization, Content-Type, X-Device-ID, Idempotency-Key",
    "Access-Control-Allow-Methods":"GET, OPTIONS, POST"
};

test("storefront and administration on local Edge", {timeout:120000}, async t => {
    const browser = await chromium.launch({channel:"msedge",headless:true});
    t.after(() => browser.close());
    const ctx = await browser.newContext({locale:"vi-VN",viewport:{width:390,height:844}, serviceWorkers:"block"});
    const state = {role:"customer", id:1, requests:[], order:null, pages:[]};
    const jsErrors = [];
    ctx.on("page",p=>p.on("pageerror",e=>jsErrors.push(e.name)));
    await ctx.route("**/*", async route => {
        const req = route.request(), u = new URL(req.url());
        if (u.origin === origin) return route.continue();
        if (u.origin !== endpoints) return route.abort();
        const reply = (json,status=200) => route.fulfill({status,headers,json});
        if (req.method()==="OPTIONS") return route.fulfill({status:204,headers});
        if (u.pathname==="/api/auth/me") return reply({id:state.id,full_name:"Local QA",email:"qa@example.com",role:state.role});
        if (u.pathname==="/api/payments/vnpay/status") return reply(state.vnpay || {enabled:false,environment:"sandbox",channels:[]});
        if (u.pathname==="/api/auth/login") return state.signIn(route,reply);
        if (u.pathname==="/api/products") return reply(await (await ctx.request.get(origin+"/data/products.json")).json());
        if (u.pathname==="/api/demo/checkout-config") return reply({enabled:true,shipping_methods:[
            {id:"standard",fee:0,estimate:"3 ngày"},{id:"same_day",fee:50000,estimate:"Hôm nay"}]});
        if (u.pathname==="/api/orders/checkout/pending") return reply({});
        if (u.pathname==="/api/orders/" && req.method()==="POST") {
            state.requests.push(req.headers()["idempotency-key"]);
            return state.order(route,reply);
        }
        if (u.pathname==="/api/orders/admin/all") {
            const page = Number(u.searchParams.get("page"));
            state.pages.push(page);
            return reply({page,total_pages:2,orders:[{id:page,user_name:"Test",status:"pending",payment_status:"unpaid",total_amount:1000}]});
        }
        if (u.pathname==="/api/admin/fraud-assessments") {
            return reply({items:[0,null].map((risk_score,i)=>({order_id:i+1,risk_score,customer_email:"qa-user@example.com",
                adaptive_decision:i?"CHALLENGE":"ALLOW",authentication_status:i?"required":"not_required",review_status:"not_required"}))});
        }
        return reply({enabled:false,items:[],orders:[]});
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    p.setDefaultNavigationTimeout(20000);
    const el = selector => p.locator(selector).first();
    const press = selector => el(selector).click();
    const wait = selector => el(selector).waitFor({state:"visible"});
    const fill = (selector,value) => el(selector).fill(value);
    await p.goto(origin+"/");
    await p.evaluate(()=>localStorage.setItem("hoangdz_token","local-ui-test"));
    await p.reload();
    if (await el("#analytics-consent-decline").isVisible()) await press("#analytics-consent-decline");
    await t.test("icons, search, category, ascending sort and next products",async()=>{
        await wait("#product-list .add-cart");
        assert.ok(await p.evaluate(()=>document.querySelector("#account-toggle svg").getBBox().width>0));
        const list=p.locator("#product-list .add-cart");
        assert.equal(await list.count(),12);
        await press("#load-more-products");
        assert.equal(await list.count(),24);
        await fill("#search-input","s25 ultra");
        await p.waitForFunction(()=>document.querySelectorAll("#product-list .add-cart").length===1);
        assert.match(await el("#product-list").innerText(),/Galaxy S25 Ultra/i);
        await fill("#search-input","");
        await p.waitForFunction(()=>document.querySelectorAll("#product-list .add-cart").length===12);
        await press('.category-card[data-category="audio"]');
        assert.ok(await list.count()>0 && await list.count()<12);
        await press('.category-card[data-category="all"]');
        await el("#sort-select").selectOption("low");
        const prices=await p.locator("#product-list .product-price").evaluateAll(nodes=>nodes.map(n=>Number(n.textContent.replace(/\D/g,""))));
        assert.deepEqual(prices,[...prices].sort((a,b)=>a-b));
    });
    await t.test("disabled purchase at zero stock and local replacement for broken images",async()=>{
        const stockPage=await ctx.newPage();
        try {
            const fixture=await (await ctx.request.get(origin+"/data/products.json")).json();
            const item=fixture.find(row=>Number(row.id)===8);
            assert.ok(item);
            await stockPage.route(endpoints+"/api/products",route=>route.fulfill({headers,json:[{...item,stock:0}]}));
            await stockPage.goto(origin+"/product.html?id=8");
            await stockPage.waitForSelector("#product-stock.out-of-stock",{timeout:5500});
            for (const id of ["product-buy-now","product-add-to-cart","product-quantity"]) {
                assert.ok(await stockPage.locator("#"+id).isDisabled());
            }
            const src=await stockPage.locator("#product-main-image").evaluate(img=>img.src);
            assert.equal(new URL(src).origin,origin);
            await stockPage.route(src,route=>route.abort());
            await stockPage.reload();
            await stockPage.waitForFunction(()=>{
                const img=document.getElementById("product-main-image");
                return img.naturalWidth>0 && !img.hidden && img.getAttribute("src")===window.HOANGDZ_IMAGE_MANIFEST.defaultFallbackPath;
            },null,{timeout:5500});
            assert.notEqual(await stockPage.locator("#product-main-image").evaluate(img=>img.src),src);
        } finally { await stockPage.close(); }
    });
    await t.test("two fast events add once, dismissing permits the next add",async()=>{
        const item=el("#product-list .add-cart:enabled");
        const fireTwice=()=>item.evaluate(btn=>{btn.click();btn.click()});
        for(const quantity of [1,2]){
            await fireTwice();
            await wait(".cart-added[open]");
            const units=await p.evaluate(()=>navigator.locks.request("hoangdz_cart",()=>
                JSON.parse(localStorage.getItem("hoangdz_cart")).reduce((n,v)=>n+v.quantity,0)));
            assert.equal(units,quantity);
            await press(".cart-added-actions button:last-child");
        }
        // Restore only this browser fixture's initially empty cart.
        await p.evaluate(()=>localStorage.removeItem("hoangdz_cart"));
    });
    await t.test("invalid quantity, dialog focus, two tabs, cart count and reload",async()=>{
        await p.goto(origin+"/product.html?id=8");
        await wait("#product-add-to-cart:enabled");
        for (const value of ["","0","1.5","999"]) {
            await fill("#product-quantity",value);
            await press("#product-add-to-cart");
            await wait('#product-quantity[aria-invalid="true"]');
            assert.equal(await el("#product-quantity").getAttribute("aria-invalid"),"true");
            assert.equal(await p.locator(".cart-added").count(),0);
        }
        await fill("#product-quantity","1");
        const other=await ctx.newPage();
        await other.goto(origin+"/product.html?id=8");
        await Promise.all([
            el("#product-add-to-cart").evaluate(btn=>{btn.focus();btn.click();btn.click()}),
            other.click("#product-add-to-cart")
        ]);
        await wait(".cart-added[open]");
        await other.waitForSelector(".cart-added[open]");
        await other.close();
        await p.keyboard.press("Escape");
        assert.equal(await p.evaluate(()=>document.activeElement.id),"product-add-to-cart");
        await press("#product-add-to-cart");
        await press(".cart-added-actions button");
        await wait("[data-action=decrease]");
        assert.match(await el("#cart-summary-count").innerText(),/1 loại · 3 sản phẩm/);
        await press("[data-action=decrease]");
        await p.waitForFunction(()=>document.getElementById("cart-count").textContent==="2");
        const total=await el("#cart-total").innerText();
        await p.reload();
        await wait("[data-action=increase]");
        assert.equal(await el("#cart-total").innerText(),total);
    });
    const submit="#checkout-form button[type=submit]";
    await t.test("address keyboard, draft, fee, unavailable VNPAY and no auto order",async()=>{
        await press("#checkout-button");
        await wait("#checkout-phone");
        await fill("#checkout-phone","09000000000");
        await el("#checkout-phone").blur();
        await wait("#shipping-phone-error");
        await fill("#checkout-phone","+84900000000");
        assert.ok(await el("#shipping-phone-error").isHidden());
        await fill("#checkout-phone","123");
        await press("#checkout-continue");
        await wait("#shipping-phone-error");
        assert.equal(await p.evaluate(()=>document.activeElement.id),"checkout-phone");
        await fill("#checkout-phone","0900000000");
        assert.ok(await el("#shipping-phone-error").isHidden());
        await fill("#checkout-address","Địa chỉ kiểm thử");
        await fill("#checkout-shipping-postalCode","10000");
        await fill("#checkout-shipping-state","zzzzz");
        await wait("#shipping-state-error");
        await fill("#checkout-shipping-state","ha noi");
        assert.ok(await el("#shipping-state-error").isHidden());
        await el("#checkout-shipping-state").dispatchEvent("keydown",{key:"Enter",isComposing:true});
        assert.equal(await el("#checkout-shipping-state").inputValue(),"ha noi");
        for(const [id,v] of [["state","ha noi"],["city","hoan kiem"]]){
            const key="#checkout-shipping-"+id;
            await fill(key,v);
            await el(key).press("Enter");
        }
        await press("#checkout-continue");
        await wait("#checkout-vnpay-unavailable");
        assert.ok(await el("#checkout-vnpay-choice").isVisible());
        assert.ok(await el("#checkout-vnpay-choice input").isDisabled());
        assert.match(await el("#checkout-vnpay-unavailable").innerText(), /chưa khả dụng|Chưa kiểm tra/);
        // Only exercise the UI contract. No simulated payment or callback.
        const channels=["VNPAYQR","VNBANK","INTCARD"];
        state.vnpay={enabled:true,environment:"sandbox",channels:[...channels,"UNKNOWN"]};
        await p.evaluate(()=>loadVnpayPaymentConfig());
        await press("#checkout-vnpay-choice");
        const channel = el("#checkout-vnpay-channel");
        for(const code of channels) {
            await channel.selectOption(code);
            assert.equal(await channel.inputValue(),code);
        }
        state.vnpay.channels="INTCARD";
        await p.evaluate(()=>loadVnpayPaymentConfig());
        assert.ok(await el("#checkout-vnpay-choice input").isDisabled());
        assert.ok(await channel.isDisabled());
        await press("#checkout-payment-cod");
        state.vnpay=null;
        const total=async()=>Number((await el("#checkout-total").textContent()).replace(/\D/g,""));
        const before=await total();
        await el("#checkout-shipping-method").selectOption("same_day");
        await press("#checkout-shipping-update");
        await p.reload();
        await wait("#checkout-phone");
        await p.waitForFunction(()=>!document.getElementById("checkout-shipping-city").disabled);
        await press("#checkout-continue");
        await wait(submit);
        assert.equal(await el("#checkout-shipping-method").inputValue(),"same_day");
        assert.equal(await total(),before+50000);
        assert.equal(state.requests.length,0);
    });
    await t.test("retryable failures, malformed JSON, rate limit, same draft",async()=>{
        for(const [status,match] of [[400,/hợp lệ/],[403,/không được phép/],[404,/Không tìm thấy/],[409,/hợp lệ/],[503,/gián đoạn/],[200,/không hợp lệ/],[429,/quá nhanh/]]){
            const count=state.requests.length;
            state.order=async(route,reply)=>{
                if(status===200)return route.fulfill({headers,body:"<html>"});
                if(status===429)return route.fulfill({headers:{...headers,"Retry-After":"1"},status,json:{}});
                return reply({detail:{internal:"do-not-display"}},status);
            };
            await el(submit).evaluate(btn=>{btn.click();btn.click()});
            await p.waitForFunction(n=>document.querySelector("#checkout-risk-status").textContent.match(new RegExp(n)),match.source);
            assert.equal(state.requests.length,count+1);
            assert.doesNotMatch(await el("#checkout-risk-status").innerText(),/do-not-display/);
            if(status===429)assert.ok(await el(submit).isDisabled());
            await wait(submit+":enabled");
        }
        assert.ok(state.requests[0]);
        assert.equal(new Set(state.requests).size,1);
        assert.equal(await el("#cart-count").textContent(),"2");
    });
    await t.test("connection loss and timeout keep the same checkout attempt",async()=>{
        const count=state.requests.length;
        state.order=route=>route.abort("internetdisconnected");
        await press(submit);
        await p.waitForFunction(()=>document.querySelector("#checkout-risk-status").textContent.includes("kết nối"));
        await wait(submit+":enabled");
        state.order=async route=>{
            await new Promise(resolve=>setTimeout(resolve,21000));
            await route.fulfill({headers,status:503,json:{}}).catch(()=>{});
        };
        await press(submit);
        await p.waitForFunction(()=>/kịp thời/i.test(document.querySelector("#checkout-risk-status").innerText),null,{timeout:24000});
        await wait(submit+":enabled");
        assert.equal(state.requests.length,count+2);
        assert.equal(new Set(state.requests).size,1);
        assert.equal(await el("#cart-count").textContent(),"2");
    });
    await t.test("401 ends the session without converting an error to success",async()=>{
        state.order=(r,reply)=>reply({},401);
        await press(submit);
        await p.waitForFunction(()=>!localStorage.getItem("hoangdz_token"));
        assert.match(await el("#checkout-risk-status").innerText(),/đăng nhập/);
        assert.ok(p.url().endsWith("#checkout"));
    });
    await t.test("Admin pagination, zero versus missing risk score, logout",async()=>{
        state.role="admin";
        await p.evaluate(()=>localStorage.setItem("hoangdz_token","qa-admin"));
        await p.goto(origin+"/admin");
        await wait("#admin-app-view");
        await press("[data-admin-tab=orders]");
        await wait("#admin-orders-pager");
        const start=state.pages.length;
        await el("#admin-orders-pager button:last-child").evaluate(btn=>{btn.click();btn.click()});
        await wait('[data-order-detail="2"]');
        assert.equal(state.pages.length,start+1);
        assert.deepEqual(state.pages.slice(-1),[2]);
        await press("#admin-orders-pager button");
        await wait('[data-order-detail="1"]');
        await press("[data-admin-tab=fraud]");
        await wait('[data-fraud-order="1"]');
        const rows=await el("#admin-fraud-body").innerText();
        assert.match(rows,/0 điểm/);assert.match(rows,/Chưa có dữ liệu/);
        assert.match(rows,/Chờ khách hàng xác thực/);
        const email=el("#admin-fraud-body .ha-identity small");
        assert.equal(await email.textContent(),"qa-user@example.com");
        assert.equal(await email.locator("wbr").count(),1);
        assert.equal(await p.locator("[data-fraud-review]").count(),0);
        await press("#admin-logout");
        assert.equal(await p.locator(".ha-pager").count(),0);
    });
    await t.test("Admin distinguishes sign-in errors and ignores an old response after a session change",async()=>{
        await wait("#admin-login-form");
        const button="#admin-login-form button[type=submit]";
        await fill("#admin-login-form [name=email]","qa@example.com");
        await fill("#admin-login-form [name=password]","local-ui-test");
        for (const [status,pattern] of [[401,/Email hoặc mật khẩu/],[403,/không có quyền/],[429,/Quá nhiều/],[503,/gián đoạn/]]) {
            state.signIn=(_,reply)=>reply({},status);
            await press(button);
            await wait(button+":enabled");
            assert.match(await el("#admin-login-error").innerText(),pattern);
        }
        state.signIn=route=>route.abort();
        await press(button);
        await wait(button+":enabled");
        assert.match(await el("#admin-login-error").innerText(),/kết nối/);
        let resolve;
        const blocked = new Promise(r=>{resolve=r});
        state.signIn=(_,reply)=>resolve(reply);
        await press(button);
        const reply=await blocked;
        const tab=await ctx.newPage();
        await tab.goto(origin+"/data/vn-provinces.json");
        await tab.evaluate(()=>localStorage.setItem("hoangdz_token","other-local-session"));
        await p.waitForFunction(()=>document.querySelector("#admin-login-error").textContent.includes("thẻ khác"));
        await reply({},401);
        await wait(button+":enabled");
        assert.equal(await p.evaluate(()=>localStorage.getItem("hoangdz_token")),"other-local-session");
        await tab.close();
    });
    assert.deepEqual(jsErrors,[]);
});
