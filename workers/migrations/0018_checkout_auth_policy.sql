-- Preserve the original assessment when routing unfinished legacy challenges.
CREATE TABLE checkout_policy_history (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    checkout_id TEXT NOT NULL,
    old_decision TEXT NOT NULL, old_method TEXT NOT NULL, old_status TEXT NOT NULL,
    old_review TEXT NOT NULL, reasons_json TEXT NOT NULL, risk_score INTEGER NOT NULL,
    new_decision TEXT NOT NULL, actor_id INTEGER, changed_at TEXT DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO checkout_policy_history(order_id,checkout_id,old_decision,old_method,old_status,old_review,reasons_json,risk_score,new_decision)
SELECT f.order_id,f.checkout_id,f.adaptive_decision,f.authentication_method,f.authentication_status,f.review_status,
       f.reasons_json,f.risk_score,CASE WHEN s.research_only=1 THEN 'CHALLENGE' ELSE 'REVIEW' END
FROM fraud_assessments f JOIN orders o ON o.id=f.order_id LEFT JOIN stripe_card_orders s ON s.order_id=o.id
WHERE f.adaptive_decision='CHALLENGE' AND f.authentication_status='required' AND f.review_status='not_required'
AND o.status='pending' AND o.payment_status='unpaid' AND s.research_completed_at IS NULL;
UPDATE fraud_assessments SET adaptive_decision=h.new_decision,
 authentication_method=CASE h.new_decision WHEN 'CHALLENGE' THEN 'research_3ds' ELSE 'manual_review' END,
 authentication_status=CASE h.new_decision WHEN 'CHALLENGE' THEN 'required' ELSE 'none' END,
 review_status=CASE h.new_decision WHEN 'CHALLENGE' THEN 'not_required' ELSE 'pending' END
FROM checkout_policy_history h WHERE h.order_id=fraud_assessments.order_id;
