import { cardEnabled, type StripeConfig } from "./stripe-card";
import { hmacHex } from "./security";
import provinces from "../data/vn-provinces.json";
import { wardsByProvince } from "./vn-wards";

type Context = StripeConfig & { DB: D1Database; SECRET_KEY: string };
type User = { id: number; email: string; address: string | null };
type Body = Record<string, unknown>;
type Wallet = { user_id:number; wallet_id:string; customer_id:string; default_card:string|null; pending_intent:string|null; last_request:string|null };
type Card = { id:string; method_id:string; brand:string; last4:string; exp_month:number; exp_year:number };
type StripeObject = {
  id:string; livemode:boolean; deleted?:boolean; metadata?:{wallet?:string}; customer?:string|null;
  status?:string; client_secret?:string; payment_method?:string; type?:string; usage?:string;
  latest_attempt?:{payment_method_details?:{card?:{three_d_secure?:{result_reason?:string}}}};
  last_setup_error?:{code?:string}; card?:{brand:string;last4:string;exp_month:number;exp_year:number;fingerprint?:string};
};
export class WalletError extends Error {
  constructor(readonly status:number, readonly code:string, message:string, readonly field?:string) { super(message); }
}
function invalid(field?:string):never {
  const errors:Record<string,string> = {
    id:"Vui lòng chọn một thẻ hợp lệ.", request_id:"Vui lòng kiểm tra lại phiên thiết lập thẻ.",
    name:"Vui lòng nhập tên chủ thẻ hợp lệ.", consent:"Bạn cần đồng ý lưu thẻ để tiếp tục.",
    use_saved:"Địa chỉ đã lưu không hợp lệ. Hãy nhập địa chỉ thanh toán riêng.",
    country:"Vui lòng chọn quốc gia được hỗ trợ.", phone:"Số điện thoại không hợp lệ.",
    state:"Vui lòng chọn tỉnh/thành phố hợp lệ.", city:"Vui lòng kiểm tra phường/xã hoặc thành phố.",
    postalCode:"Mã bưu chính không hợp lệ.", line1:"Vui lòng nhập địa chỉ cụ thể từ 5 đến 200 ký tự.",
    line2:"Vui lòng kiểm tra địa chỉ dòng 2."
  };
  throw new WalletError(400,"BAD_INPUT",errors[field || ""] || "Vui lòng kiểm tra lại thông tin đã nhập.",field);
}
function unavailable():never {
  throw new WalletError(502,"STRIPE_UNAVAILABLE","Chưa đối chiếu được với Stripe Sandbox. Vui lòng kiểm tra lại trạng thái.");
}
function missing():never {
  throw new WalletError(404,"NOT_FOUND","Không tìm thấy thẻ thuộc tài khoản của bạn.");
}

export function sandboxWalletEnabled(request: Request, env: StripeConfig & {
  CORS_ORIGINS: string;
  RESEARCH_CARD_3DS?: string;
}): boolean {
  const origin = request.headers.get("Origin") || "";
  const loopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  if (!cardEnabled(env) || !env.CORS_ORIGINS.split(",").some(value => value.trim() === origin)) return false;
  const api = new URL(request.url).origin;
  if (loopback.test(api) && loopback.test(origin)) return true;
  // No preview domains, DEV Workers, live keys or non-research hosted checkout.
  return api === "https://hoangdz-store-api.hoangdz0283.workers.dev" &&
    origin === "https://hoangdzstore.pages.dev" && env.RESEARCH_CARD_3DS === "true";
}

// Discard provider errors and unneeded fields. Never log a payment response, request or client secret.
async function stripe(env: Context, path:string, form?:Record<string,string>, key?:string) {
  if (!cardEnabled(env)) unavailable();
  try {
    const response = await fetch("https://api.stripe.com/v1/"+path,{
      method:form ? "POST" : "GET", redirect:"manual",
      headers:{Authorization:"Bearer "+env.STRIPE_SECRET_KEY,"Stripe-Version":"2024-06-20",
        ...(form ? {"Content-Type":"application/x-www-form-urlencoded"} : {}),
        ...(key ? {"Idempotency-Key":key} : {})},
      body:form ? new URLSearchParams(form) : undefined, signal:AbortSignal.timeout(12000)
    });
    if (!response.ok) {
      if (response.status===409 && key && (path==="customers" || path==="setup_intents"))
        throw new WalletError(409,"SETUP_BUSY","Có lượt thiết lập thẻ đang xử lý. Vui lòng kiểm tra lại trạng thái.");
      if (response.status===401 || response.status===403)
        throw new WalletError(502,"STRIPE_ACCESS","Stripe Sandbox không chấp nhận quyền truy cập của máy chủ.");
      if (response.status===429) throw new WalletError(503,"STRIPE_LIMIT","Stripe Sandbox đang giới hạn yêu cầu. Hãy chờ rồi kiểm tra trạng thái.");
      if (response.status>=500) throw new WalletError(502,"STRIPE_TEMPORARY","Stripe Sandbox tạm gián đoạn. Vui lòng kiểm tra lại trạng thái.");
      if (response.status===400) throw new WalletError(502,"STRIPE_REQUEST","Stripe Sandbox không xử lý được yêu cầu thiết lập.");
      unavailable();
    }
    const data = await response.json() as StripeObject;
    if (!data || data.livemode !== false || data.deleted) unavailable();
    return data;
  } catch (error) {
    if (error instanceof WalletError) throw error;
    throw new WalletError(502,"STRIPE_CONNECTION","Không kết nối được Stripe Sandbox. Vui lòng kiểm tra trạng thái.");
  }
}
const walletFor = (env:Context,user:number) => env.DB.prepare(
  "SELECT * FROM sandbox_wallets WHERE user_id=?").bind(user).first<Wallet>();

async function customer(env:Context,user:number,create=false) {
  if (create) await env.DB.prepare("INSERT OR IGNORE INTO sandbox_wallets(user_id,wallet_id) VALUES(?,?)")
    .bind(user,crypto.randomUUID()).run();
  const row=await walletFor(env,user);
  if (!row || (!create && !row.customer_id)) missing();
  const owner=await hmacHex("sandbox-wallet:"+row.wallet_id+":"+user,env.SECRET_KEY);
  const data=row.customer_id
    ? await stripe(env,"customers/"+row.customer_id)
    : await stripe(env,"customers",{"metadata[wallet]":owner},"customer-"+row.wallet_id);
  if (!/^cus_[a-zA-Z0-9]+$/.test(data.id) || data.metadata?.wallet!==owner ||
      (row.customer_id && data.id!==row.customer_id)) unavailable();
  if (!row.customer_id) {
    await env.DB.prepare("UPDATE sandbox_wallets SET customer_id=? WHERE user_id=? AND customer_id IS NULL").bind(data.id,user).run();
    const saved=await walletFor(env,user);
    if (saved?.customer_id!==data.id) unavailable();
    return saved;
  }
  return row;
}

function uuid(value:unknown,field:"request_id"|"id"="request_id"):string {
  if (typeof value!=="string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) invalid(field);
  return value;
}
function text(body:Body,key:string,min:number,max:number) {
  const value=body[key];
  if (typeof value!=="string" || /[\u0000-\u001F]/.test(value)) invalid(key);
  const normalized=value.normalize("NFC").trim().replace(/\s+/gu," ");
  if (normalized.length<min || normalized.length>max || /(?:\d[ -]?){13,}/.test(normalized)) invalid(key);
  return normalized;
}
function only(body:Body, keys:string[]) {
  if (Object.keys(body).some(k=>!keys.includes(k))) invalid();
}
export function validateBilling(body:Body,user:User,
  postalRule:(country:string)=>{required:boolean;pattern:RegExp}|null, stateRequired:(country:string)=>boolean) {
  only(body,["name","use_saved","address","consent","request_id"]);
  if (body.consent!==true) invalid("consent");
  const name=text(body,"name",2,120);
  if (!/\p{L}/u.test(name)) invalid("name");
  if (typeof body.use_saved!=="boolean") invalid("use_saved");
  if (body.use_saved===true) {
    // The profile can be multiline. Never use an address supplied in place of it.
    const line1=text({use_saved:user.address?.replace(/[\r\n]+/g," ")},"use_saved",5,500);
    return {name,email:user.email,address:{line1}};
  }
  if (!body.address || typeof body.address!=="object" || Array.isArray(body.address)) invalid("line1");
  const a=body.address as Body;
  only(a,["phone","line1","line2","country","state","city","postalCode"]);
  const country=text(a,"country",2,2);
  const rule=postalRule(country);
  if (!rule) invalid("country");
  const phone=text(a,"phone",9,20);
  if (!(country==="VN" ? /^(0|\+84)\d{9}$/ : /^\+?[0-9 ()-]{9,20}$/).test(phone) ||
      phone.replace(/\D/g,"").length<9) invalid("phone");
  const line1=text(a,"line1",5,200),line2=text({line2:"",...a},"line2",0,200);
  const state=text({state:"",...a},"state",stateRequired(country)?1:0,100);
  const province = country==="VN" ? provinces.find(item=>item.name===state) : undefined;
  if (country==="VN" && !province) invalid("state");
  const city=text(a,"city",1,100);
  if (province && !wardsByProvince[province.code].some(ward=>ward.name===city)) invalid("city");
  const postal_code=text({postalCode:"",...a},"postalCode",rule.required?1:0,16);
  if (postal_code && !rule.pattern.test(postal_code)) invalid("postalCode");
  return {name,email:user.email,phone,address:{line1,line2,city,state,postal_code,country}};
}

async function method(env:Context,row:Wallet,id:string, allowDetached=false) {
  if (!/^pm_[A-Za-z0-9]+$/.test(id)) unavailable();
  const pm=await stripe(env,"payment_methods/"+id);
  if (pm.id!==id || pm.type!=="card" || !pm.card || (pm.customer!==row.customer_id &&
      !(allowDetached && pm.customer===null))) missing();
  return pm;
}
async function owned(env:Context,row:Wallet,id:string,removing=false) {
  const card=await env.DB.prepare("SELECT * FROM sandbox_cards WHERE id=? AND user_id=?").bind(id,row.user_id).first<Card>();
  if (!card) missing();
  const pm=await method(env,row,card.method_id,removing);
  if (!removing) {
    const {exp_month,exp_year}=pm.card!;
    if (!Number.isInteger(exp_month) || exp_month<1 || exp_month>12 || !Number.isInteger(exp_year)) unavailable();
    if (Date.UTC(exp_year,exp_month,1)<=Date.now()) {
      throw new WalletError(409,"CARD_EXPIRED","Thẻ đã hết hạn. Vui lòng chọn thẻ khác.");
    }
  }
  return {card,pm};
}
export async function savedMethod(env:Context,user:number,id:unknown) {
  const {pm}=await owned(env,await customer(env,user),uuid(id,"id"));
  return pm.id;
}

function checkSetup(si:StripeObject,row:Wallet) {
  if (!/^seti_[A-Za-z0-9]+$/.test(si.id) || si.customer!==row.customer_id ||
      si.metadata?.wallet!==row.wallet_id || si.usage!=="on_session") unavailable();
}
async function begin(env:Context,user:number,requestId:string) {
  const row=await customer(env,user,true);
  if (row.pending_intent || row.last_request===requestId) {
    throw new WalletError(409,"CHECK_SETUP","Vui lòng kiểm tra lần lưu thẻ trước.");
  }
  // Tabs racing on the same wallet revision must use the same Stripe idempotency key.
  const si=await stripe(env,"setup_intents",{
    customer:row.customer_id,"payment_method_types[]":"card",usage:"on_session","metadata[wallet]":row.wallet_id
  },"setup-"+row.wallet_id+"-"+(row.last_request || "first"));
  checkSetup(si,row);
  if (si.status!=="requires_payment_method" || !si.client_secret?.startsWith(si.id+"_secret_")) unavailable();
  const changed=await env.DB.prepare(`UPDATE sandbox_wallets SET pending_intent=?,last_request=?
    WHERE user_id=? AND pending_intent IS NULL AND last_request IS ?`).bind(si.id,requestId,user,row.last_request).run();
  if (!changed.meta.changes) throw new WalletError(409,"CHECK_SETUP","Đã có lần lưu thẻ khác. Hãy kiểm tra trạng thái.");
  return si.client_secret;
}
async function detach(env:Context,pm:StripeObject) {
  if (pm.customer===null) return;
  const removed=await stripe(env,"payment_methods/"+pm.id+"/detach",{},"detach-"+pm.id);
  if (removed.id!==pm.id || removed.customer!==null) unavailable();
}

// A reload can reconcile a pending setup without keeping its client secret in the browser.
async function reconcile(env:Context,user:number,cancel:boolean,requestId?:string) {
  const row=await customer(env,user);
  const id=row.pending_intent;
  if (!id) return {status:"idle"};
  if (requestId && requestId!==row.last_request) {
    throw new WalletError(409,"CHECK_SETUP","Phiên thiết lập đã thay đổi. Hãy kiểm tra trạng thái mới nhất.");
  }
  const path="setup_intents/"+id;
  let si=await stripe(env,path+"?expand[]=latest_attempt");
  checkSetup(si,row);
  if (si.id!==id) unavailable();
  // Both a dismissed challenge and a failed challenge can have the same error code.
  // Inspect the test provider's attempt before retiring the unused SetupIntent.
  const failure=si.status==="requires_payment_method" && si.last_setup_error;
  // In this local Stripe Sandbox ACS, dismissing the SDK reports "rejected";
  // the ACS Fail button reports "canceled". This distinction is for copy only.
  const dismissed=failure && failure.code==="setup_intent_authentication_failure" &&
    si.latest_attempt?.payment_method_details?.card?.three_d_secure?.result_reason==="rejected";
  const cancellable=["requires_action","requires_confirmation","requires_payment_method"].includes(si.status || "");
  if ((cancel || failure) && cancellable) {
    si=await stripe(env,path+"/cancel",{},"cancel-"+id);
    checkSetup(si,row);
    if (si.id!==id || si.status!=="canceled") unavailable();
  }
  const clear=env.DB.prepare("UPDATE sandbox_wallets SET pending_intent=NULL WHERE user_id=? AND pending_intent=?").bind(user,id);
  if (si.status==="canceled") {
    await clear.run();
    if (!failure || dismissed || cancel) return {status:"cancelled"};
    const reason=failure.code==="card_declined" ? "declined" :
      failure.code==="setup_intent_authentication_failure" ? "authentication" : "setup";
    return {status:"failed",reason};
  }
  if (si.status!=="succeeded") return {status:"pending",cancellable,authentication:si.status==="requires_action"};
  if (!si.payment_method) unavailable();
  // A duplicate can already be detached if Stripe processed the request but the
  // response was lost. Only a different, still-owned card can prove that case.
  const pm=await method(env,row,si.payment_method,true);
  const c=pm.card!;
  if (!/^[a-z_]{2,32}$/.test(c.brand) || !/^\d{4}$/.test(c.last4) || !Number.isInteger(c.exp_month) ||
      c.exp_month<1 || c.exp_month>12 || !Number.isInteger(c.exp_year)) unavailable();

  // Compare the provider's fingerprint in memory only. Never persist it or deduce identity from last4.
  const candidates=await env.DB.prepare("SELECT id,method_id FROM sandbox_cards WHERE user_id=? AND brand=? AND last4=?")
    .bind(user,c.brand,c.last4).all<{id:string;method_id:string}>();
  for (const old of candidates.results) {
    if (old.method_id===pm.id) {
      if (pm.customer!==row.customer_id) missing();
    } else {
      if (!c.fingerprint || (await method(env,row,old.method_id)).card?.fingerprint!==c.fingerprint) continue;
      await detach(env,pm);
    }
    await clear.run();
    return {status:"duplicate",card_id:old.id};
  }
  if (pm.customer!==row.customer_id) missing();
  const cardId=crypto.randomUUID();
  const [inserted]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO sandbox_cards(id,user_id,method_id,brand,last4,exp_month,exp_year)
        SELECT ?,user_id,?,?,?,?,? FROM sandbox_wallets WHERE user_id=? AND pending_intent=?`)
      .bind(cardId,pm.id,c.brand,c.last4,c.exp_month,c.exp_year,user,id),
    env.DB.prepare("UPDATE sandbox_wallets SET default_card=COALESCE(default_card,?),pending_intent=NULL WHERE user_id=? AND pending_intent=?")
      .bind(cardId,user,id)
  ]);
  return inserted.meta.changes===1 ? {status:"saved",card_id:cardId} : {status:"idle"};
}

export async function walletRequest(env:Context,user:User,action:string,body:Body,
  postalRule:Parameters<typeof validateBilling>[2],stateRequired:Parameters<typeof validateBilling>[3]) {
  if (action==="list") {
    const row=await walletFor(env,user.id);
    const cards=await env.DB.prepare(`SELECT id,brand,last4,exp_month,exp_year,id IS ? AS is_default
      FROM sandbox_cards WHERE user_id=? ORDER BY is_default DESC,rowid`).bind(row?.default_card??null,user.id).all();
    return {cards:cards.results,pending:Boolean(row?.pending_intent),request_id:row?.pending_intent ? row.last_request : undefined};
  }
  if (action==="setup") {
    const billing=validateBilling(body,user,postalRule,stateRequired);
    return {client_secret:await begin(env,user.id,uuid(body.request_id)),billing};
  }
  if (action==="sync" || action==="cancel") {
    only(body,["request_id"]);
    const requestId=action==="cancel" || body.request_id!==undefined ? uuid(body.request_id) : undefined;
    return reconcile(env,user.id,action==="cancel",requestId);
  }
  only(body,["id"]);
  const id=uuid(body.id,"id");
  const row=await customer(env,user.id);
  const {card,pm}=await owned(env,row,id,action==="remove");
  if (action==="default") {
    const changed=await env.DB.prepare(`UPDATE sandbox_wallets SET default_card=? WHERE user_id=? AND
      EXISTS(SELECT 1 FROM sandbox_cards WHERE id=? AND user_id=?)`).bind(card.id,user.id,card.id,user.id).run();
    if (!changed.meta.changes) missing();
  } else if (action==="remove") {
    await detach(env,pm);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sandbox_cards WHERE user_id=? AND id=?").bind(user.id,card.id),
      env.DB.prepare(`UPDATE sandbox_wallets SET default_card=(SELECT id FROM sandbox_cards WHERE user_id=? ORDER BY rowid LIMIT 1)
        WHERE user_id=? AND default_card=?`).bind(user.id,user.id,card.id)
    ]);
  } else missing();
  return {status:"ok"};
}
