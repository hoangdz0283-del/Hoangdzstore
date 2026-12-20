ALTER TABLE orders
ADD COLUMN payment_provider TEXT CHECK (
    payment_provider IS NULL OR payment_provider = 'vnpay_sandbox'
);

CREATE TABLE IF NOT EXISTS vnpay_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    txn_ref TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'REVIEW')),
    transaction_no TEXT,
    response_code TEXT,
    transaction_status TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    paid_at TEXT
);

CREATE INDEX IF NOT EXISTS vnpay_transactions_order_created_idx
ON vnpay_transactions(order_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS vnpay_transactions_one_pending_order_idx
ON vnpay_transactions(order_id) WHERE status = 'PENDING';
