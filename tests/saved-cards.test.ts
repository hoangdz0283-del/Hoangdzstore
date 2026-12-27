import { env } from "cloudflare:workers";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import worker from "../workers/worker";
import { savedMethod } from "../workers/saved-cards";
import { createAccessToken } from "../workers/security";

const origin="http://localhost:5501";
const api="http://127.0.0.1:8787";
const local={...env, DB:env.DB, CORS_ORIGINS:origin, SECRET_KEY:"test-only-wallet-credential-000000000",
  STRIPE_SECRET_KEY:"sk_test_fixture", STRIPE_PUBLISHABLE_KEY:"pk_test_fixture", STRIPE_WEBHOOK_SECRET:"whsec_fixture",
  STRIPE_ENABLED:"true", RESEARCH_CARD_3DS:"true"};
const setup=()=>({name:"Test Name",consent:true,use_saved:true,request_id:crypto.randomUUID()});
let calls:string[], owner:string, wallet:string, mode:string;
let token:string, other:string, methodId:string;
let nextUser=800;
async function send(path:string,body?:Record<string,unknown>,auth=token,config=local,host=api) {
  const url=path.startsWith("/api/") ? path : "/api/account/cards"+path;
  return worker.fetch(new Request(host+url,{method:body?"POST":"GET",headers:{
    "Content-Type":"application/json",Origin:origin,Authorization:"Bearer "+auth,
    "CF-Connecting-IP":"192.0.2."+(nextUser%250+1),
    "Idempotency-Key":"isolated-local-test-order-123"
  },body:body?JSON.stringify(body):undefined}),config);
}
const read=async (r:Response)=>await r.json() as Record<string,any>;
beforeEach(async()=>{
  calls=[]; owner="";wallet="";mode="success";
  const first=++nextUser, second=++nextUser;
  methodId="pm_sample"+first;
  const intentId="seti_wallet"+first;
  for(const i of [first,second]){
    const email="sandbox"+i+"@example.invalid";
    await env.DB.prepare("INSERT INTO users(id,full_name,email,email_normalized,password_hash,address) VALUES(?,?,?,?,?,?)")
      .bind(i,"Tester",email,email,"unused","Test billing address").run();
  }
  token=await createAccessToken(first,local.SECRET_KEY);
  other=await createAccessToken(second,local.SECRET_KEY);
  vi.stubGlobal("fetch",async(input: RequestInfo|URL,init?:RequestInit)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    const path=url.pathname;
    calls.push(path);
    if(path==="/api/integration/evaluate")return Response.json({
      gnn:{status:"complete",version:"test",model:"GraphSAGE",probability:0.1,inference_ms:2,neighbors:0},
      risk:{score:12,level:"low",factors:[],reasons:[]},adaptive_decision:"ALLOW",authentication_status:"none"
    });
    if(mode==="network")throw new Error("offline");
    if(mode==="lookup502" && path.startsWith("/v1/payment_methods/"))return new Response(null,{status:502});
    if(mode==="detachLost" && path.endsWith("/detach"))throw new Error("lost response");
    if(mode==="conflict" && path==="/v1/setup_intents")return new Response(null,{status:409});
    const body=new URLSearchParams(String(init?.body || ""));
    const livemode=mode==="live";
    if(path==="/v1/customers")owner=body.get("metadata[wallet]")!;
    if(path.startsWith("/v1/customers"))return Response.json({id:"cus_wallet"+first,livemode,metadata:{wallet:mode==="wrongCustomer"?"foreign":owner}});
    if(path==="/v1/setup_intents")wallet=body.get("metadata[wallet]")!;
    const authFailure=["dismissed","rejected"].includes(mode);
    if(path.startsWith("/v1/setup_intents"))return Response.json({id:intentId,livemode,
      customer:mode==="wrongSetup"?"cus_false":"cus_wallet"+first,metadata:{wallet},usage:"on_session",
      status:path==="/v1/setup_intents"?"requires_payment_method":path.endsWith("/cancel")?"canceled":
        mode==="pending"?"processing":mode==="action"?"requires_action":
        mode==="decline" || authFailure?"requires_payment_method":"succeeded",
      last_setup_error:mode==="decline"?{code:"card_declined"}:authFailure?{code:"setup_intent_authentication_failure"}:undefined,
      latest_attempt:authFailure && url.searchParams.get("expand[]")==="latest_attempt" ?
        {payment_method_details:{card:{three_d_secure:{result_reason:mode==="dismissed"?"rejected":"canceled"}}}}:undefined,
      payment_method:methodId,client_secret:intentId+"_secret_fixture"});
    if(path.startsWith("/v1/payment_methods/")){
      const id=path.split("/")[3];
      const detached=path.endsWith("/detach") || (mode.startsWith("detached") && id===methodId);
      return Response.json({id,type:"card",livemode,
        customer:detached?null:mode==="wrongMethod"?"cus_other":"cus_wallet"+first,
        created:Math.floor(Date.now()/1000),card:{brand:"visa",last4:"4242",exp_month:12,
          exp_year:mode==="expired"?2001:2034,
          fingerprint:mode==="detachedOther" && id===methodId?"different":"same-sandbox-card"}});
    }
    throw new Error("unexpected network path");
  });
});
afterEach(()=>{vi.unstubAllGlobals()});

const hostedPage = "https://hoangdzstore.pages.dev";
const hostedApi = "https://hoangdz-store-api.hoangdz0283.workers.dev";
it("advertises and serves the Sandbox wallet only for the exact configured hosted origin and API", async () => {
  const call = (path:string, apiOrigin = hostedApi, pageOrigin = hostedPage, config = {}, auth = token) =>
    worker.fetch(new Request(apiOrigin + path, {headers:{Origin:pageOrigin,Authorization:"Bearer "+auth}}),
      {...local, CORS_ORIGINS:hostedPage, ...config});
  const status = "/api/payments/card/status", list = "/api/account/cards";
  expect(await read(await call(status))).toMatchObject({enabled:true,research:true,wallet_enabled:true});
  expect((await call(list,hostedApi,hostedPage,{},"")).status).toBe(401);
  expect(await read(await call(list))).toMatchObject({cards:[],pending:false});
  for (const [host,page] of [
    [hostedApi, "https://preview.hoangdzstore.pages.dev"], [hostedApi, origin], [api, hostedPage],
    [hostedApi.replace("-api.","-api-dev."),hostedPage], [hostedApi,hostedPage+".example.org"]
  ]) {
    const res = await call(list,host,page,{CORS_ORIGINS:page});
    expect(res.status).toBe(404);
  }
  for (const config of [{STRIPE_ENABLED:"false"},{RESEARCH_CARD_3DS:"false"},
    {STRIPE_SECRET_KEY:"sk_live_fixture"},{STRIPE_PUBLISHABLE_KEY:"pk_live_fixture"},{STRIPE_WEBHOOK_SECRET:""}]) {
    expect(await read(await call(status,hostedApi,hostedPage,config))).toMatchObject({wallet_enabled:false});
    expect((await call(list,hostedApi,hostedPage,config)).status).toBe(404);
  }
  expect(calls).toHaveLength(0);
});

it("fails closed outside authorized Sandbox origins, without an authenticated session or with live data",async()=>{
  expect((await send("",undefined,"")).status).toBe(401);
  expect((await send("",undefined,token,local,"https://example.org")).status).toBe(404);
  for(const cfg of [{STRIPE_SECRET_KEY:"sk_live_fixture"},{STRIPE_WEBHOOK_SECRET:""},{STRIPE_PUBLISHABLE_KEY:"pk_live_fixture"}]){
    expect((await send("/setup",setup(),token,{...local,...cfg})).status).toBe(404);
  }
  expect(calls).toHaveLength(0);
  mode="live";
  expect((await send("/setup",setup())).status).toBe(502);
  mode="network";
  const response=await send("/setup",setup());
  expect(response.status).toBe(502);
  expect((await read(response)).code).toBe("STRIPE_CONNECTION");
});
it("keeps a concurrent Stripe setup conflict separate from an outage and never retries automatically",async()=>{
  mode="conflict";
  const response=await send("/setup",setup());
  expect(response.status).toBe(409);
  expect((await read(response)).code).toBe("SETUP_BUSY");
  expect(calls.filter(path=>path==="/v1/setup_intents")).toHaveLength(1);
  expect((await read(await send(""))).cards).toHaveLength(0);
});
it("rejects invalid application fields before Stripe and never forwards card data",async()=>{
  for (const patch of [{name:""},{consent:false},{use_saved:false},{number:"not permitted"},{cvv:"not permitted"},
    {use_saved:false,address:{country:"VN",phone:"abc",city:"test",line1:"Address line"}}]) {
    const response=await send("/setup",{...setup(),...patch});
    expect(response.status).toBe(400);
    expect((await read(response)).code).toBe("BAD_INPUT");
  }
  expect(calls).toHaveLength(0);
});
it("rejects forged flags, malformed fields and invalid identifiers before any Stripe or wallet write",async()=>{
  const cases:[Record<string,unknown>,string?][]=[
    [{name:"   "},"name"],[{name:"12"},"name"],[{name:123},"name"],
    [{name:"invalid-marker\u0000"},"name"],[{consent:"true"},"consent"],
    [{use_saved:"true"},"use_saved"],[{request_id:"invalid-marker"},"request_id"],
    [{user_id:nextUser,valid:true,authenticated:true}]
  ];
  for(const [patch,field] of cases){
    const r=await send("/setup",{...setup(),...patch});
    expect(r.status).toBe(400);
    const error=await read(r);
    expect(error.code).toBe("BAD_INPUT");
    expect(error.field).toBe(field);
    expect(error.detail).toMatch(/Vui lòng|Địa chỉ|Bạn cần/);
    expect(JSON.stringify(error)).not.toContain("invalid-marker");
  }
  for(const action of ["remove","default"]){
    const r=await send("/"+action,{id:"invalid-marker"});
    expect(r.status).toBe(400);
    expect(await read(r)).toMatchObject({code:"BAD_INPUT",field:"id"});
  }
  expect((await send("/setup",setup())).status).toBe(429);
  expect((await send("/setup",{},"")).status).toBe(401);
  expect(calls).toHaveLength(0);
  expect(await env.DB.prepare("SELECT count(*) n FROM sandbox_wallets WHERE user_id=?").bind(nextUser-1).first("n")).toBe(0);
  expect((await read(await send(""))).cards).toHaveLength(0);
});

it("derives the shared address from the signed-in account and normalizes Unicode billing names",async()=>{
  const update=(address:string)=>env.DB.prepare("UPDATE users SET address=? WHERE id=?").bind(address,nextUser-1).run();
  await update("  a   b  ");
  const wrong=await send("/setup",{...setup(),address:{line1:"not the profile"}});
  expect(wrong.status).toBe(400);
  expect(await read(wrong)).toMatchObject({code:"BAD_INPUT",field:"use_saved"});
  expect(calls).toHaveLength(0);
  await update("  Nhà   mẫu  thử nghiệm  ");
  const ok=await send("/setup",{...setup(),address:{line1:"untrusted"},name:"  Nguyễn   O’Neil  ".normalize("NFD")});
  expect(ok.status).toBe(200);
  expect((await read(ok)).billing).toMatchObject({name:"Nguyễn O’Neil",address:{line1:"Nhà mẫu thử nghiệm"}});
  expect((await read(await send(""))).cards).toHaveLength(0);
});

it("checks international fields even when the browser claims a valid form",async()=>{
  const address={country:"US",phone:"+14155550123",line1:"Suite  1",state:"CA",city:"San  Francisco",postalCode:"94105"};
  const post=(patch:Record<string,unknown>)=>send("/setup",{...setup(),name:" Anne-Marie  García ",use_saved:false,address:{...address,...patch}});
  for(const [field,value] of Object.entries({country:"ZZ",phone:"++123456789",line1:"a   b",city:" ",state:"",postalCode:"123"})){
    const response=await post({[field]:value});
    expect(response.status).toBe(400);
    expect(await read(response)).toMatchObject({field,code:"BAD_INPUT"});
  }
  expect(calls).toHaveLength(0);
  const ok=await post({});
  expect(ok.status).toBe(200);
  expect((await read(ok)).billing).toMatchObject({name:"Anne-Marie García",address:{city:"San Francisco",line1:"Suite 1"}});
});

it("binds the customer, setup and method, resists replay and requires 3DS on reuse",async()=>{
  const payload=setup();
  expect((await send("/setup",payload)).status).toBe(200);
  expect((await send("/setup",payload)).status).toBe(409);
  for(const fault of ["wrongCustomer","wrongSetup","wrongMethod","pending"]) {
    mode=fault;
    const r=await send("/sync",{});
    expect(r.status).toBe(fault==="pending"?200:fault==="wrongMethod"?404:502);
    expect((await read(await send(""))).cards).toHaveLength(0);
  }
  mode="success";
  const confirmed=await read(await send("/sync",{}));
  expect((await read(await send("/sync",{}))).status).toBe("idle");
  expect((await send("/setup",payload)).status).toBe(409);
  const result=await read(await send(""));
  expect(result.cards).toHaveLength(1);
  const id=result.cards[0].id;
  expect(confirmed).toEqual({status:"saved",card_id:id});
  expect(result.cards[0]).toEqual({id,brand:"visa",last4:"4242",exp_month:12,exp_year:2034,is_default:1});
  expect((await read(await send("",undefined,other))).cards).toHaveLength(0);
  for(const path of ["/default","/remove","/sync"])expect((await send(path,path==="/sync"?{}:{id},other)).status).toBe(404);
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM orders").first("n"))).toBe(0);
  await env.DB.prepare("INSERT INTO products(id,name,price,category) VALUES(10,'Test product',200000,'test')").run();
  const order=await read(await send("/api/orders/",{recipient_name:"Test Recipient",recipient_phone:"0900000000",
    shipping_address:"Test address",payment_method:"stripe_card",items:[{product_id:10,quantity:1}]}));
  const order_id=order.order_id;
  expect(order_id).toBeTruthy();
  const start="/api/payments/card/research-start";
  expect((await send(start,{order_id,payment_method_id:methodId})).status).toBe(422);
  const choose=async (saved_card_id:string) => {
    const {selection}=await read(await send("/api/payments/card/prepare",{order_id,saved_card_id}));
    return {order_id,saved_card_id,selection};
  };
  expect((await send(start,await choose(crypto.randomUUID()))).status).toBe(404);
  const selected=await choose(id);
  expect((await send(start,{...selected,saved_card_id:crypto.randomUUID()})).status).toBe(409);
  const challenge=await read(await send(start,selected));
  expect(challenge.status).toBe("research_pending");
  expect((await read(await send("/api/payments/card/research",{order_id,attempt_id:challenge.attempt_id,code:null}))).status).toBe("research_cancelled");
  expect((await send(start,selected)).status).toBe(409);
  const retry=await read(await send(start,await choose(id)));
  expect(retry.status).toBe("research_pending");
  expect((await read(await send("/api/payments/card/research",{order_id,attempt_id:retry.attempt_id,code:"11111"}))).status).toBe("research_failed");
  expect((await send("/remove",{id})).status).toBe(200);
  expect((await send(start,await choose(id))).status).toBe(404);
  expect(calls.some(p=>p.includes("payment_intents"))).toBe(false);
});
it("does not save a declined or cancelled setup",async()=>{
  await send("/setup",setup());
  mode="decline";
  expect(await read(await send("/sync",{}))).toEqual({status:"failed",reason:"declined"});
  mode="action";
  const retry=setup();
  await send("/setup",retry);
  const incomplete=await send("/sync",{request_id:retry.request_id});
  expect(incomplete.status).toBe(200);
  expect(await read(incomplete)).toEqual({status:"pending",cancellable:true,authentication:true});
  expect(await read(await send(""))).toEqual({pending:true,cards:[],request_id:retry.request_id});
  expect((await read(await send("/cancel",{request_id:retry.request_id}))).status).toBe("cancelled");
  expect((await read(await send(""))).cards).toHaveLength(0);
});

it("does not allow an expired provider method for Checkout or default, but still allows removal",async()=>{
  await send("/setup",setup());
  await send("/sync",{});
  const {id}=(await read(await send(""))).cards[0];
  const user=await env.DB.prepare("SELECT user_id FROM sandbox_cards WHERE id=?").bind(id).first<number>("user_id");
  mode="expired";
  await expect(savedMethod(local,user!,id)).rejects.toMatchObject({code:"CARD_EXPIRED"});
  expect((await send("/default",{id})).status).toBe(409);
  expect((await send("/remove",{id})).status).toBe(200);
});

it("prevents stale checks or cancellations from acting on the next tab's pending setup",async()=>{
  const previous=setup(),current=setup();
  await send("/setup",previous);
  mode="action";
  expect((await send("/cancel",{request_id:previous.request_id})).status).toBe(200);
  await send("/setup",current);
  expect((await read(await send(""))).request_id).toBe(current.request_id);
  for(const action of ["/sync","/cancel"]){
    expect((await send(action,{request_id:previous.request_id})).status).toBe(409);
  }
  expect((await send("/cancel",{})).status).toBe(400);
  expect((await read(await send(""))).pending).toBe(true);
  expect(calls.filter(p=>p.endsWith("/cancel"))).toHaveLength(1);
});

it("validates the wallet billing province and ward before setting up a test card",async()=>{
  const address={phone:"0900000000",country:"VN",line1:"Sandbox test",city:"Phường Ba Đình",state:"Hà Nội",postalCode:"10000"};
  const submit=(patch:Record<string,string>)=>send("/setup",{...setup(),use_saved:false,address:{...address,...patch}});
  for(const [field,value] of Object.entries({state:"Không có",city:"Đặc khu Côn Đảo",postalCode:"ab",phone:"123"})){
    const r=await submit({[field]:value});
    expect(r.status).toBe(400);
    expect(await read(r)).toMatchObject({field,code:"BAD_INPUT"});
  }
  expect(calls).toHaveLength(0);
  const r=await submit({});
  expect(r.status).toBe(200);
  expect((await read(r)).billing.address).toMatchObject({city:address.city,state:address.state});
});

it("identifies rejected and dismissed Stripe challenges and preserves the existing default",async()=>{
  await send("/setup",setup());
  await send("/sync",{});
  const before=await read(await send(""));
  expect(before.cards).toHaveLength(1);
  for(const result of ["dismissed","rejected"]){
    await send("/setup",setup());
    mode=result;
    const answer=await read(await send("/sync",{}));
    expect(answer).toEqual(result==="dismissed"?{status:"cancelled"}:{status:"failed",reason:"authentication"});
    expect(await read(await send(""))).toEqual(before);
  }
  expect(calls.filter(p=>p.endsWith("/cancel"))).toHaveLength(2);
  expect(calls.some(p=>p.endsWith("/detach"))).toBe(false);
});

it("preserves a succeeded setup through a provider 502 and commits once on explicit sync",async()=>{
  const details=setup();
  const body={request_id:details.request_id};
  expect((await send("/setup",details)).status).toBe(200);
  mode="lookup502";
  const error=await send("/sync",body);
  expect(error.status).toBe(502);
  expect((await read(error)).code).toBe("STRIPE_TEMPORARY");
  expect(await read(await send(""))).toEqual({cards:[],pending:true,...body});
  expect((await send("/setup",setup())).status).toBe(409);
  mode="success";
  expect((await read(await send("/sync",body))).status).toBe("saved");
  expect((await read(await send("/sync",body))).status).toBe("idle");
  const list=await read(await send(""));
  expect(list.pending).toBe(false);
  expect(list.cards).toHaveLength(1);
  expect(calls.filter(p=>p==="/v1/setup_intents")).toHaveLength(1);
});

it("recovers after Stripe detached a duplicate but its response was lost",async()=>{
  await send("/setup",setup());
  const first=await read(await send("/sync",{}));
  methodId+="duplicate";
  const retry=setup();
  await send("/setup",retry);
  const body={request_id:retry.request_id};
  mode="detachLost";
  expect((await send("/sync",body)).status).toBe(502);
  expect((await read(await send(""))).pending).toBe(true);
  mode="detachedOther";
  expect((await send("/sync",body)).status).toBe(404);
  expect((await read(await send(""))).pending).toBe(true);
  mode="detached";
  expect(await read(await send("/sync",body))).toEqual({status:"duplicate",card_id:first.card_id});
  const list=await read(await send(""));
  expect(list.pending).toBe(false);
  expect(list.cards).toHaveLength(1);
  expect(list.cards[0]).toMatchObject({id:first.card_id,is_default:1});
  expect(calls.filter(p=>p.endsWith("/detach"))).toHaveLength(1);
});

it("rejects a detached method when there is no matching owned card, even with a succeeded setup",async()=>{
  const payload=setup();
  await send("/setup",payload);
  mode="detached";
  expect((await send("/sync",{request_id:payload.request_id})).status).toBe(404);
  expect(await read(await send(""))).toEqual({pending:true,cards:[],request_id:payload.request_id});
});

it("blocks a second setup until a lost response has been reconciled and does not cancel processing",async()=>{
  await send("/setup",setup());
  mode="network";
  expect((await send("/sync",{})).status).toBe(502);
  expect((await read(await send(""))).pending).toBe(true);
  mode="pending";
  expect((await send("/setup",setup())).status).toBe(409);
  const {request_id}=await read(await send(""));
  expect(await read(await send("/cancel",{request_id}))).toMatchObject({status:"pending",cancellable:false});
  expect(calls.some(p=>p.endsWith("/cancel"))).toBe(false);
  mode="success";
  const synced=await read(await send("/sync",{}));
  expect(synced).toEqual({status:"saved",card_id:(await read(await send(""))).cards[0].id});
  expect(await read(await send("/sync",{}))).toEqual({status:"idle"});
  expect((await read(await send(""))).cards).toHaveLength(1);
  expect(calls.filter(p=>p==="/v1/setup_intents")).toHaveLength(1);
});
