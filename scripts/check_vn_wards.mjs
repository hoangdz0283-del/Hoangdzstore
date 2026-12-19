// https://provinces.open-api.vn/api/v2/?depth=2 (sau sáp nhập 07/2025), tải 2026-12-19.
// Mã tỉnh 2 chữ số, mã cấp xã 5 chữ số, giữ nguyên tiền tố tên.
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
const load = path => JSON.parse(readFileSync("data/" + path, "utf8"));
const provinces = load("vn-provinces.json");
assert.equal(provinces.length, 34);
assert.equal(new Set(provinces.map(p => p.code)).size, 34);
assert.equal(readdirSync("data/wards").length, 34);
const codes = new Set();
const prefixes = {phuong:"Phường ", xa:"Xã ", "dac-khu":"Đặc khu "};
for (const province of provinces) {
  assert.match(province.code, /^\d{2}$/);
  const wards = load("wards/" + province.code + ".json");
  assert(wards.length > 0);
  for (const {code,name,type} of wards) {
    assert.match(code, /^\d{5}$/);
    assert(!codes.has(code), code);
    codes.add(code);
    assert(Object.hasOwn(prefixes,type) && name.startsWith(prefixes[type]), name);
    assert.equal(name, name.normalize("NFC"));
    assert(!name.includes("\uFFFD"));
  }
}
assert.equal(codes.size, 3321);
console.log(provinces.length, "tỉnh/thành,", codes.size, "đơn vị cấp xã");
