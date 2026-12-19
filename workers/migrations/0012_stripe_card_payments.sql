CREATE TABLE stripe_card_orders (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id),
    intent_id TEXT UNIQUE,
    started_at TEXT NOT NULL
);
CREATE TABLE stripe_card_failures (
    order_id INTEGER NOT NULL REFERENCES stripe_card_orders(order_id),
    payment_method_id TEXT NOT NULL,
    authentication_failed INTEGER NOT NULL,
    PRIMARY KEY (order_id, payment_method_id)
);
