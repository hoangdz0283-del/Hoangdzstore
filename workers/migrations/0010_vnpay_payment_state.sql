ALTER TABLE vnpay_transactions
ADD COLUMN payment_state TEXT NOT NULL DEFAULT 'PAYMENT_PENDING'
CHECK (payment_state IN (
    'PAYMENT_PENDING',
    'PAYMENT_AUTH_FAILED',
    'PAYMENT_FAILED',
    'PAYMENT_CANCELLED',
    'PAYMENT_EXPIRED',
    'PAYMENT_PROCESSING',
    'PAYMENT_SUCCEEDED',
    'UNDER_REVIEW',
    'UNKNOWN'
));

ALTER TABLE vnpay_transactions
ADD COLUMN failure_category TEXT
CHECK (failure_category IS NULL OR failure_category IN (
    'authentication_failed',
    'payment_declined',
    'customer_cancelled',
    'expired',
    'processing',
    'under_review',
    'unknown'
));

UPDATE vnpay_transactions
SET payment_state = CASE status
    WHEN 'PAID' THEN 'PAYMENT_SUCCEEDED'
    WHEN 'FAILED' THEN 'PAYMENT_FAILED'
    WHEN 'REVIEW' THEN 'UNDER_REVIEW'
    ELSE 'PAYMENT_PENDING'
END;

CREATE TABLE vnpay_payment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER NOT NULL REFERENCES vnpay_transactions(id) ON DELETE RESTRICT,
    event_fingerprint TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'PAYMENT_AUTH_FAILED',
        'PAYMENT_FAILED',
        'PAYMENT_CANCELLED',
        'PAYMENT_EXPIRED',
        'PAYMENT_PROCESSING',
        'PAYMENT_SUCCEEDED',
        'UNDER_REVIEW',
        'UNKNOWN'
    )),
    response_code TEXT NOT NULL,
    transaction_status TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX vnpay_payment_events_transaction_idx
ON vnpay_payment_events(transaction_id, created_at DESC, id DESC);
