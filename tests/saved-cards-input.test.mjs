import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Exercise the actual storefront functions without mounting Stripe or sending requests.
const source = readFileSync(new URL("../js/saved-cards.js", import.meta.url), "utf8");
const checkout = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
function extract(js, name, indent = "") {
    const start = js.search(new RegExp("^" + indent + "(?:async )?function " + name + "\\(", "m"));
    const end = js.indexOf("\n" + indent + "}", start);
    assert.ok(start >= 0 && end > start, name);
    return js.slice(start, end + indent.length + 2);
}
const rules = [
    ...["checkoutPostalRule", "checkoutStateRequired"].map(name => extract(checkout, name)),
    ...["clean", "hostedError", "validSavedAddress", "fieldMessage", "validateField"]
        .map(name => extract(source, name, "    "))
].join("\n");

function form() {
    const hosted = ["number", "expiry", "cvc"];
    const hostedState = {};
    const currentUser = {address:"Đường thử nghiệm"};
    const billing = Object.fromEntries(["country","state","city","phone","postalCode","line1","line2"]
        .map(key => [key, {value:"", maxLength:100}]));
    billing.country.value = "VN";
    const controls = {...billing, name:{value:"",maxLength:120}, consent:{checked:false}, use_saved:{checked:false}};
    const errors = new Map();
    const context = {
        hosted, hostedState, currentUser, billing,
        field: key => controls[key], controlFor: key => key,
        fieldError: (key, message) => errors.set(key,message),
        vietnam: () => billing.country.value === "VN",
        region: () => billing.state.value === "Hà Nội",
        localities: [{name:"Phường Ba Đình"}]
    };
    const check = runInNewContext(rules + "\nvalidateField", context);
    return {check, controls, errors, hosted, hostedState, currentUser};
}

test("hosted fields use SDK readiness, empty, incomplete, error and complete states independently", () => {
    const {check, hosted, hostedState, errors} = form();
    for (const key of hosted) {
        assert.equal(check(key),"");
        const state = hostedState[key] = {ready:true,empty:true,complete:false,error:""};
        assert.match(check(key),/Vui lòng nhập/);
        state.empty = false;
        assert.match(check(key),/đầy đủ/);
        state.error = "invalid";
        assert.match(check(key),/kiểm tra lại/);
    }
    hostedState.expiry.error = "invalid_expiry_year_past";
    assert.match(check("expiry"),/đã qua/);
    Object.assign(hostedState.number,{complete:true,error:""});
    assert.equal(check("number"),"");
    assert.ok(errors.get("expiry") && errors.get("cvc"));
});

test("name, consent and profile address are validated independently from hidden billing data", () => {
    const {check, controls, currentUser} = form();
    for (const name of ["    ", "?", "123"]) {
        controls.name.value = name;
        assert.ok(check("name"));
    }
    for (const name of ["  Nguyễn   Ánh ", "  José  O’Neil "]) {
        controls.name.value = name;
        assert.equal(check("name"),"");
    }
    assert.ok(check("consent"));
    controls.consent.checked = true;
    assert.equal(check("consent"),"");
    controls.use_saved.checked = true;
    assert.equal(check("line1"),"");
    assert.equal(check("use_saved"),"");
    currentUser.address = "a   b";
    assert.ok(check("use_saved"));
    controls.use_saved.checked = false;
    assert.ok(check("line1"));
});

test("private billing enforces the selected province, phone and country-dependent rules", () => {
    const {check, controls} = form();
    controls.state.value = "Hà Nội";
    controls.city.value = "Đặc khu Côn Đảo";
    assert.ok(check("city"));
    controls.city.value = "Phường Ba Đình";
    assert.equal(check("city"),"");
    controls.phone.value = "123";
    assert.ok(check("phone"));
    controls.phone.value = "+84900000000";
    assert.equal(check("phone"),"");
    controls.country.value = "US";
    controls.state.value = "";
    controls.postalCode.value = "abc";
    assert.ok(check("state"));
    assert.ok(check("postalCode"));
    controls.country.value = "HK";
    controls.postalCode.value = "";
    assert.equal(check("state"),"");
    assert.equal(check("postalCode"),"");
});

test("a confirmed setup gets one reconciliation on 502, for the same active request only", async () => {
    const status = {};
    const calls = [];
    const page = {
        generation: 1, pendingRequest: "attempt", dialog: {open:true},
        activeAccount: () => true, draftOwner:7, currentUser:{id:7}, byId: () => status,
        pending: () => { status.textContent = "Đang kiểm tra trạng thái…"; },
        post: async (action, body) => {
            calls.push([action, body.request_id]);
            throw Object.assign(new Error("temporary"), {status:502});
        }
    };
    const sync = runInNewContext([extract(source,"currentView","    "),extract(source,"sync","    "),
        "sync"].join("\n"), page);
    await assert.rejects(sync(false,true), {status:502});
    assert.deepEqual(calls,[["sync","attempt"],["sync","attempt"]]);
    assert.match(status.textContent,/Đang kiểm tra trạng thái/);
    calls.length = 0;
    await assert.rejects(sync(false), {status:502});
    await assert.rejects(sync(true), {status:502});
    assert.deepEqual(calls,[["sync","attempt"],["cancel","attempt"]]);
    const stale = sync(false,true);
    page.generation++;
    page.pendingRequest = "another";
    await assert.rejects(stale, {status:502});
    assert.equal(calls.length,3);
    assert.deepEqual(calls[2],["sync","attempt"]);
    const another = sync(false,true);
    page.currentUser.id++;
    await assert.rejects(another, {status:502});
    assert.equal(calls.length,4);
});

test("partial input is a hint during correction, specific expiry messages require SDK evidence", () => {
    const {check,controls,hostedState} = form();
    controls.name.value = "Á";
    assert.match(check("name",true),/Tiếp tục/);
    assert.match(check("name"),/ít nhất/);
    controls.name.value = "Nguyễn ".repeat(14);
    assert.equal(check("name"),"");
    controls.phone.value = "+849";
    assert.match(check("phone",true),/Tiếp tục/);
    assert.match(check("phone"),/9 chữ số/);
    const expiry = hostedState.expiry = {ready:true,empty:false,complete:false,error:"incomplete_expiry"};
    assert.match(check("expiry",true),/Tiếp tục/);
    assert.match(check("expiry"),/đầy đủ/);
    expiry.error = "invalid_expiry_month";
    assert.match(check("expiry"),/tháng/);
    expiry.error = "invalid_expiry_year";
    assert.match(check("expiry"),/năm/);
    expiry.error = "unknown_reason";
    assert.doesNotMatch(check("expiry"),/đã qua|tháng|năm|unknown_reason/);
    Object.assign(expiry,{complete:true,error:""});
    assert.equal(check("expiry"),"");
});

test("wallet field feedback preserves other descriptions and their invalid state", () => {
    const attrs = new Map([["aria-describedby","guide"],["aria-invalid","false"]]);
    const control = {
        getAttribute: k => attrs.get(k) ?? null,
        setAttribute: (k,v) => attrs.set(k,v), removeAttribute: k => attrs.delete(k)
    };
    const help = {id:"wallet-error-name", hidden:true};
    const update = runInNewContext(extract(source,"fieldError","    ") + "\nfieldError", {
        errors:new Map([[control,help]]), priorInvalid:new WeakMap(), byId:()=>({dataset:{}})
    });
    update(control,"Thiếu tên");
    update(control,"Cần kiểm tra");
    assert.equal(attrs.get("aria-describedby"),"guide wallet-error-name");
    attrs.set("aria-describedby","guide wallet-error-name more");
    update(control,"");
    assert.equal(attrs.get("aria-describedby"),"guide more");
    assert.equal(attrs.get("aria-invalid"),"false");
    assert.ok(help.hidden);
});

test("previous wallet reads and failures cannot replace a reopened view, even for the same user", async () => {
    let deliver;
    const state = {
        generation:1, draftOwner:7, currentUser:{id:7}, dialog:{open:true}, activeAccount:()=>true,
        pending:()=>{}, requestOptions:()=>({}), endpoint:"wallet", busy:false,
        customerApiRequest:()=>new Promise(resolve => { deliver = resolve; }),
        pendingRequest:"new", clearAlert:()=>{}, byId:()=>({textContent:""}),
        add:()=>{}, submit:()=>{}
    };
    const setup = extract(source,"currentView","    ");
    const {list,run} = runInNewContext([setup,extract(source,"list","    "),extract(source,"run","    "),
        "({list,run})"].join("\n"),state);
    const stale = list();
    state.generation++;
    deliver({pending:true, request_id:"old"});
    await stale;
    assert.equal(state.pendingRequest,"new");
    state.dialog.setAttribute = () => {};
    const failed = run(() => new Promise((_,reject) => {deliver=reject;}));
    state.generation++;
    deliver(new Error("old"));
    await failed;
    assert.equal(state.busy,true);
});
