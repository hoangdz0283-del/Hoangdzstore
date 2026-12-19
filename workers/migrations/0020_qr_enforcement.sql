ALTER TABLE fraud_assessments ADD COLUMN enforcement_action TEXT
    CHECK (enforcement_action IN ('monitor_only', 'reconcile'));
