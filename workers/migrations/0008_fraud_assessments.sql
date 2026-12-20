CREATE TABLE IF NOT EXISTS fraud_assessments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    gnn_probability REAL,
    gnn_model_version TEXT,
    gnn_status TEXT NOT NULL DEFAULT 'unavailable',
    risk_score INTEGER NOT NULL CHECK (risk_score >= 0 AND risk_score <= 100),
    risk_level TEXT NOT NULL CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
    adaptive_decision TEXT NOT NULL CHECK (adaptive_decision IN ('ALLOW', 'CHALLENGE', 'REVIEW', 'DENY')),
    authentication_status TEXT NOT NULL DEFAULT 'none',
    reasons_json TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS fraud_assessments_decision_idx
    ON fraud_assessments(adaptive_decision, risk_level, created_at DESC);
