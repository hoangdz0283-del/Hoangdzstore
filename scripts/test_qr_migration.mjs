import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
const dir = new URL("../workers/migrations/", import.meta.url);
const apply = name => db.exec(readFileSync(new URL(name, dir), "utf8"));
const files = readdirSync(dir).filter(name => /^\d{4}_.*\.sql$/.test(name) && Number(name.slice(0,4)) <= 19).sort();
assert.equal(files.length, 19);
files.forEach(apply);
db.exec(`
  INSERT INTO users(full_name,email,email_normalized,password_hash) VALUES ('Fixture','a@example.test','a@example.test','unused');
  INSERT INTO orders(user_id,recipient_name,recipient_phone,shipping_address,total_amount) VALUES (1,'Fixture','0','Fixture',10000);
  INSERT INTO fraud_assessments(order_id,checkout_id,risk_score,risk_level,adaptive_decision,review_status,created_at)
    VALUES (1,'original',70,'high','REVIEW','pending',CURRENT_TIMESTAMP);
  INSERT INTO vnpay_transactions(order_id,txn_ref,request_key,amount,status,created_at,updated_at,expires_at)
    VALUES (1,'ref','key',10000,'PENDING',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
  INSERT INTO vnpay_payment_events(transaction_id,event_fingerprint,event_type,response_code,transaction_status,created_at,
    vnp_card_type,vnp_bank_code,callback_source) VALUES (1,'event','UNKNOWN','00','00',CURRENT_TIMESTAMP,'ATM','TEST','RETURN');
`);
const snapshot = () => ["users","orders","fraud_assessments","vnpay_transactions","vnpay_payment_events"]
  .map(table => db.prepare("SELECT * FROM " + table).all());
const before = snapshot();
apply("0020_qr_enforcement.sql");
before[2][0].enforcement_action = null;
assert.deepEqual(snapshot(), before);
assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
db.close();
console.log("PASS isolated 0019 -> 0020: unchanged legacy rows, null action, valid foreign keys");
