// Run from the repository root. No proxy, browser profile, database or live API.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const vm = require("node:vm");
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = path.resolve(process.argv[2] || "dist");
const before = process.argv.includes("--before");
const shots = path.resolve(process.env.ADMIN_SHOTS || "artifacts/admin-v2");
const origin = "http://127.0.0.1:5518";
const api = "http://127.0.0.1:8787";
const assets = new Map(["admin.html","css/style.css","css/admin.css","js/config.js","js/admin.js"].map(file =>
    ["/"+file, fs.readFileSync(path.join(root,file))]));
const config = {window:{location:{hostname:"127.0.0.1"}}};
vm.runInNewContext(String(assets.get("/js/config.js")),config,{timeout:500});
assert.equal(config.window.HOANGDZ_API_BASE_URL,api);
const server = http.createServer((req,res)=>{
    const file = req.url === "/admin" ? "/admin.html" : req.url;
    if (req.method !== "GET" || !assets.has(file)) return res.writeHead(404).end();
    const mime = file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : "text/html";
    res.writeHead(200,{"Content-Type":mime+"; charset=utf-8","Cache-Control":"no-store"}).end(assets.get(file));
});
const names = ["Trần Hải An","Nguyễn Bảo Minh","Lê Thu Hà","Vũ Minh Tú","Ngô Quỳnh Anh","Phan Nhật Nam"];
const orders = names.map((name,i)=>({
    id:806-i,user_name:name,user_email:"khach"+(i+1)+"@example.invalid",
    total_amount:[1250000,7490000,2150000,12990000,6590000,950000][i],
    status:["pending","confirmed","preparing","shipping","delivered","cancelled"][i],
    payment_status:["unpaid","paid","unpaid","paid","paid","refunded"][i],
    payment_method:["vnpay","bank_transfer","cod","stripe_card","bank_transfer","cod"][i],
    shipping_address:"Địa chỉ kiểm thử",items:[{product_name:"Sản phẩm thử",quantity:1,subtotal:1250000}],
    checkout_authentication_status:"not_required",checkout_review_status:"not_required"
}));
const assessments=orders.slice(0,5).map((order,i)=>({
    order_id:order.id,customer_name:order.user_name,customer_email:order.user_email,
    order_status:order.status,payment_method:order.payment_method,payment_status:order.payment_status,
    risk_score:[38,12,32,58,72][i],risk_level:["medium","low","medium","high","high"][i],
    adaptive_decision:["REVIEW","ALLOW","CHALLENGE","CHALLENGE","REVIEW"][i],
    review_status:i===0?"pending":"not_required",enforcement_action:[null,null,"monitor_only","monitor_only","reconcile"][i],
    authentication_status:i===0?"manual_review":"not_required",gnn_status:"complete",
    gnn_model_version:"GraphSAGE-QA",gnn_probability:0.016,inference_ms:8,graph_neighbors:5,
    reasons_json:'["large_order","device_sharing"]',risk_factors_json:'[{"code":"large_order","points":12}]',
    features_json:'{"amount":1250000}',entities_json:'{"order":"anonymous"}',gnn_factors_json:'[{"feature":"amount","impact":0.03}]'
}));
assessments[3].payment_method="bank_transfer";
const denied={...assessments[0],checkout_id:"d".repeat(64),adaptive_decision:"DENY",risk_level:"critical",risk_score:92};
for(const k of ["order_id","review_status","order_status","payment_status","payment_method","enforcement_action","authentication_status"])delete denied[k];
function assessmentDetail(row) {
    const data={...row};
    delete data.payment_method;
    for(const key of ["features","entities","risk_factors","reasons","gnn_factors"])data[key]=JSON.parse(row[key+"_json"]);
    return data;
}
const writes=[],unexpected=[],errors=[];
const state={mode:"normal",fail:false,forbidden:false,offline:false};
const audit={action:"fraud.review.approved",entity_type:"fraud_assessment",entity_id:"800",admin_name:"Quản trị mẫu",
    admin_email:"qa@example.invalid",created_at:"2026-12-21 09:30",details_json:'{"decision":"approved","reason":"Đã đối chiếu đơn"}'};
async function route(r) {
    const q=r.request(), u=new URL(q.url()), method=q.method();
    if (u.origin===origin && (u.pathname==="/admin"||assets.has(u.pathname)) && method==="GET") return r.continue();
    const headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization,content-type","Access-Control-Allow-Methods":"GET,POST,PATCH,PUT,OPTIONS"};
    const reply=(json,status=200)=>r.fulfill({json,status,headers});
    const reject=()=>{unexpected.push(method+" "+u.pathname);return r.abort()};
    if(u.origin!==api||!u.pathname.startsWith("/api/"))return reject();
    const key=u.pathname.slice(4);
    if(method==="OPTIONS")return r.fulfill({headers,status:204});
    if(method!=="GET"){
        writes.push({method,key,body:q.postDataJSON()});
        await new Promise(resolve=>setTimeout(resolve,150));
        if(state.fail){state.fail=false;return reply({detail:"Không thể cập nhật đơn kiểm thử."},409)}
        return reply({});
    }
    if(key==="/auth/me")return reply({id:1,role:state.forbidden?"customer":"admin"});
    if(key==="/orders/admin/summary")return reply({total_orders:6,pending_orders:1,active_orders:3,revenue_total:27070000});
    if(key==="/orders/admin/all"){
        if(state.offline)return r.abort();
        if(state.mode==="slow"){
            state.mode="normal";
            await new Promise(resolve=>setTimeout(resolve,900));
            return reply({orders:[{...orders[0],user_name:"Phản hồi cũ"}]});
        }
        if(state.mode==="timeout")return; // No response until the browser aborts its own request.
        if(state.mode==="denied")return reply({},403);
        if(state.mode==="empty")return reply({orders:[],total:0});
        return reply({orders:state.mode==="long"?[{...orders[0],user_name:"An ".repeat(50),user_email:"q".repeat(120)+"@example.invalid"}]:orders,total:orders.length});
    }
    if(key.startsWith("/orders/admin/"))return reply({...orders.find(o=>o.id===Number(key.split("/").at(-1))),research_payment:"completed"});
    if(key==="/admin/fraud-assessments"){
        if(state.mode==="extra")return reply({items:[{...assessments[0],adaptive_decision:"CHALLENGE",order_id:810},
            {...assessments[0],order_id:811,review_status:"approved"},
            {...assessments[0],order_id:812,enforcement_action:"monitor_only"},
            {...assessments[0],order_id:813,adaptive_decision:"<b>UNKNOWN</b>",risk_level:"?",gnn_probability:null,risk_score:null}]});
        return reply({items:assessments,denied_items:[denied]});
    }
    if(key.startsWith("/admin/fraud-assessments/"))return reply(assessmentDetail(key.includes("/denials/")?denied:assessments.find(a=>a.order_id===Number(key.split("/").at(-1)))));
    if(key==="/admin/audit-logs")return reply({items:[audit]});
    if(key==="/admin/products")return reply({items:[{id:1,name:"Sản phẩm thử nghiệm",category:"Phụ kiện",brand:"Mẫu",price:250000,is_active:true,stock:5}]});
    if(key==="/admin/customers")return reply({items:[{id:1,full_name:names[0],email:orders[0].user_email,order_count:2}]});
    if(key==="/admin/customers/1")return reply({id:1,full_name:names[0],email:orders[0].user_email,order_count:2,orders:orders.slice(0,2)});
    return reject();
}
async function measure(p,name,w){
    const result=await p.evaluate(name=>{
        const root=document.querySelector("#admin-"+name+"-panel"),errors=[];
        if(document.documentElement.scrollWidth>innerWidth+1) errors.push("page overflow");
        const nodes=[...root.querySelectorAll("button,select")].filter(el=>el.offsetWidth);
        const lum=s=>{const [r,g,b]=s.match(/[\d.]+/g).map(v=>v/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b+.05};
        const overlaps=(r,s)=>r.left<s.right && r.right>s.left && r.bottom>s.top && r.top<s.bottom;
        for(const [i,el] of nodes.entries()){
            const r=el.getBoundingClientRect(),cs=getComputedStyle(el);
            if(r.height<44 || r.width<44 || r.right>innerWidth+.5 || el.scrollWidth>el.clientWidth+1)errors.push(el.value+" box "+[r.width,r.height,el.scrollWidth,el.clientWidth]);
            if(nodes.slice(i+1).some(other=>overlaps(r,other.getBoundingClientRect())))errors.push("overlap");
            if(el.tagName==="SELECT"){
                const c=document.createElement("canvas").getContext("2d");c.font=cs.font;
                const avail=el.clientWidth-parseFloat(cs.paddingRight)-parseFloat(cs.paddingLeft);
                if(c.measureText(el.selectedOptions[0]?.label).width>avail+1)errors.push(el.value+" select truncated "+avail);
            }
            const ratio=lum(cs.color)/lum(cs.backgroundColor);
            if(Math.max(ratio,1/ratio)<4.5)errors.push(el.value+" contrast "+ratio);
        }
        return errors;
    },name);
    if(result.length)console.log(w,name,result.slice(0,3));
    return result.length;
}
async function run(){
    fs.mkdirSync(shots,{recursive:true});
    await new Promise((resolve,reject)=>server.once("error",reject).listen(5518,"127.0.0.1",resolve));
    const browser=await chromium.launch({channel:"msedge",headless:true,args:["--disable-background-networking"]});
    try{
        const ctx=await browser.newContext({serviceWorkers:"block",locale:"vi-VN"});
        await ctx.route("**/*",route);
        await ctx.addInitScript(()=>localStorage.setItem("hoangdz_token","isolated-ui-fixture"));
        const p=await ctx.newPage();
        console.log("Edge",browser.version(),origin+"/admin",before?"before":"after");
        p.setDefaultTimeout(5200);
        p.on("pageerror",e=>errors.push(e.name));
        const loc=s=>p.locator(s),click=s=>loc(s).click(),wait=ms=>p.waitForTimeout(ms);
        const tab=async name=>{
            await click("[data-admin-tab="+name+"]");
            await loc("#admin-"+name+"-body tr").first().waitFor();
            await wait(160);
        };
        const shot=name=>p.screenshot({path:path.join(shots,(before?"before-":"after-")+name+".png"),animations:"disabled"});
        const orderSave='[data-order-save="806"]', approve='[data-fraud-review="approved"]';
        const pick=async()=>{await loc('[data-order-status="806"]').selectOption("confirmed");await loc('[data-order-payment="806"]').selectOption("paid")};
        await p.goto(origin+"/admin");
        await loc("#admin-stats article").first().waitFor();
        let issues=0;
        for(const [path,bytes] of assets)assert.deepEqual(await (await p.request.get(origin+path)).body(),bytes);
        for(const w of (before?[390,1440]:[320,390,768,800,1000,1024,1280,1366,1440,1920])){
            await p.setViewportSize({width:w,height:w<500?870:960});
            for(const name of ["orders","fraud"]){
                await tab(name);
                await p.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
                if([320,390,800,1000,1440].includes(w))await shot(name+"-"+w);
                if(!before)issues+=await measure(p,name,w);
            }
            console.log("width",w);
        }
        if(before){
            await tab("orders");await pick();assert.equal(writes.length,0);
            await click('[data-order-detail="806"]');await loc("#admin-order-detail h3").waitFor();assert.equal(writes.length,0);
            await click(orderSave);await wait(550);await tab("fraud");
            p.once("dialog",d=>d.accept(" Kiểm tra mẫu "));await click(approve);await wait(360);
        }else{
        await p.setViewportSize({width:1440,height:960});await tab("orders");
            const detail='[data-order-detail="806"]',modal="#admin-confirm",yes=modal+" [value=confirm]",no=modal+" [value=cancel]";
            const status='[data-order-status="806"]',payment='[data-order-payment="806"]';
            assert.equal(await loc(status).inputValue(),"pending");
            assert.equal(await loc(payment+" option:checked").getAttribute("label"),"Chưa thanh toán");
            const svg=await loc(detail+" svg").boundingBox();await p.mouse.click(svg.x+7,svg.y+8);
            await loc("#admin-detail[open]").waitFor();assert.match(await loc("#admin-order-detail").innerText(),/mô phỏng/);
            await p.keyboard.press("Escape");await wait(80);assert(await loc(detail).evaluate(el=>el.matches(':focus')));
            await p.keyboard.press("Tab");assert(await loc(orderSave).evaluate(el=>el.matches(":focus")));
            await p.keyboard.press("Enter");assert.match(await loc("#admin-orders-message").innerText(),/Chưa có/);
            await pick();await click(orderSave);await click(yes);await click(no);await wait(70);
            await click(orderSave);await p.keyboard.press("Escape");await wait(70);assert.equal(writes.length,0);
            await click(orderSave);await click(yes);await click(yes);await wait(655);
            const expected=[{method:"PATCH",key:"/orders/admin/806/status",body:{status:"confirmed"}},{method:"PATCH",key:"/orders/admin/806/payment",body:{payment_status:"paid"}}];
            assert.deepEqual(writes,expected);
            await tab("fraud");assert.equal(await loc(approve).count(),1);assert.equal(await loc("[data-fraud-review]").count(),2);
            await click('[data-fraud-order="806"]');await loc("#admin-detail[open]").waitFor();
            assert.match(await loc("#admin-fraud-detail").innerText(),/1,6%/);await shot("detail-1440");
            await click("#admin-detail button");await click('[data-fraud-denial]');await loc("#admin-detail[open]").waitFor();await p.keyboard.press("Escape");
            p.once("dialog",d=>d.dismiss());await click(approve);assert.equal(writes.length,2);
            p.once("dialog",d=>d.accept(" Kiểm tra mẫu "));await loc(approve).evaluate(el=>{el.click();el.click()});await wait(430);
            expected.push({method:"POST",key:"/admin/fraud-assessments/806/review",body:{decision:"approved",reason:"Kiểm tra mẫu"}});
            assert.deepEqual(writes,expected);
            console.log("request parity OK: both changed, cancellation, keyboard, icons, duplicate approval");
            p.once("dialog",d=>d.accept(" Từ chối mẫu "));await click('[data-fraud-review="rejected"]');await wait(400);
            assert.equal(writes.length,4);assert.equal(writes[3].body.decision,"rejected");
            state.mode="extra";await tab("fraud");assert.equal(await loc("[data-fraud-review]").count(),0);assert.equal(await loc("#admin-fraud-body b").count(),0);
            assert.match(await loc("#admin-fraud-body").innerText(),/Chưa xác định/);
            state.mode="normal";await tab("orders");
            for (const fail of [true,false]){
                state.fail=fail;
                await loc(status).selectOption("confirmed");await loc(orderSave).evaluate(el=>{el.click();el.click()});
                await loc(yes).evaluate(el=>{el.click();el.click()});await wait(470);
                assert.match(await loc("#admin-orders-message").innerText(),fail?/Không thể cập nhật/:/Đã cập nhật/);
            }
            assert.deepEqual(writes.slice(4),[expected[0],expected[0]]);
            for(const mode of ["empty","denied","long","offline"]){
                state.mode=mode;state.offline=mode==="offline";await tab("orders");
                const t=await loc("#admin-orders-body").innerText();
                if(mode==="long"){assert.equal(await measure(p,"orders",1440),0);assert(t.includes("@example.invalid"))}
                else assert.match(t,mode==="denied"?/không có quyền/:mode==="empty"?/Chưa có đơn/:/kết nối/);
            }
            state.offline=false;state.mode="normal";await click("#admin-refresh");await loc(orderSave).waitFor();
            const cdp=await ctx.newCDPSession(p);await p.setViewportSize({width:720,height:550});
            await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:2});assert.equal(await p.evaluate(()=>visualViewport.scale),2);
            assert.equal(await measure(p,"orders",720),0);await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:1});
            for (const n of ["products","customers"]){await tab(n);assert(await loc("#admin-"+n+"-body button").count()>0)}
            await click("[data-customer-detail]");await loc("[data-customer-edit]").waitFor();
            await tab("orders");
            const search=loc("[data-area=orders] input"),select=loc("[data-filter=order]");
            await loc(status).selectOption("confirmed");await search.fill("tran hai an");
            assert.equal(await loc("#admin-orders-body tr:visible").count(),1);
            await select.selectOption("delivered");
            assert.match(await loc("#admin-orders-matches").innerText(),/Không có kết quả/);
            await click("[data-area=orders] button");assert.equal(await loc(status).inputValue(),"confirmed");
            await tab("fraud");await loc("[data-filter=risk]").selectOption("high");
            assert.equal(await loc("#admin-fraud-body tr:visible").count(),2);
            await click("[data-area=fraud] button");assert.match(await loc("#admin-fraud-body").innerText(),/IPN/);
            await tab("orders");
            const slowRead=async()=>{state.mode="slow";await click("#admin-refresh");await p.waitForFunction(()=>document.querySelector("#admin-orders-body").hasAttribute("aria-busy"));};
            await slowRead();await tab("fraud");await tab("orders");await wait(1000);
            assert.doesNotMatch(await loc("#admin-orders-body").innerText(),/Phản hồi cũ/);
            state.mode="timeout";await click("#admin-refresh");
            await loc("#admin-orders-body [role=alert]").waitFor({timeout:18500});
            assert.match(await loc("#admin-orders-body").innerText(),/quá chậm/);
            state.mode="normal";await click("#admin-refresh");await loc(orderSave).waitFor();
            await slowRead();await click("#admin-logout");await wait(1100);assert.equal(await loc("#admin-orders-body tr").count(),0);
            console.log("filters, delayed responses, read timeout, logout OK");
            state.forbidden=true;await p.reload();await wait(350);
            assert(await loc("#admin-app-view").isHidden());assert(await loc("#admin-login-view").isVisible());
            console.log("restricted, failure/retry, empty, offline, unknown, 2x, products, customers OK");
            assert.equal(issues,0);
        }
        console.log("isolated writes",writes.length);
        assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
        console.log("no unexpected traffic or JS errors");
    }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
