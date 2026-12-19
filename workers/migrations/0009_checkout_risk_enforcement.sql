ALTER TABLE fraud_assessments ADD COLUMN checkout_id TEXT;
ALTER TABLE fraud_assessments ADD COLUMN features_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE fraud_assessments ADD COLUMN entities_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE fraud_assessments ADD COLUMN risk_factors_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE fraud_assessments ADD COLUMN gnn_factors_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE fraud_assessments ADD COLUMN inference_ms REAL;
ALTER TABLE fraud_assessments ADD COLUMN graph_neighbors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fraud_assessments ADD COLUMN authentication_method TEXT NOT NULL DEFAULT 'none';
ALTER TABLE fraud_assessments ADD COLUMN review_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (review_status IN ('not_required', 'pending', 'approved', 'rejected'));
ALTER TABLE fraud_assessments ADD COLUMN reviewed_by INTEGER REFERENCES users(id);
ALTER TABLE fraud_assessments ADD COLUMN reviewed_at TEXT;
CREATE UNIQUE INDEX fraud_assessments_checkout_id_idx ON fraud_assessments(checkout_id);

CREATE TABLE fraud_denials (
    checkout_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    gnn_probability REAL NOT NULL,
    gnn_model_version TEXT NOT NULL,
    gnn_status TEXT NOT NULL,
    risk_score INTEGER NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
    risk_level TEXT NOT NULL CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
    adaptive_decision TEXT NOT NULL CHECK (adaptive_decision = 'DENY'),
    reasons_json TEXT NOT NULL,
    features_json TEXT NOT NULL,
    entities_json TEXT NOT NULL,
    risk_factors_json TEXT NOT NULL,
    gnn_factors_json TEXT NOT NULL,
    inference_ms REAL NOT NULL,
    graph_neighbors INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX fraud_denials_user_created_idx ON fraud_denials(user_id, created_at DESC);

CREATE TABLE checkout_challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    method TEXT NOT NULL CHECK (method IN ('email_otp', 'passkey')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'failed', 'cancelled', 'expired')),
    external_challenge_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at TEXT NOT NULL,
    verified_at TEXT,
    UNIQUE(order_id, method)
);

CREATE TABLE admin_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_user_id INTEGER NOT NULL REFERENCES users(id),
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX admin_audit_logs_created_idx ON admin_audit_logs(created_at DESC, id DESC);
