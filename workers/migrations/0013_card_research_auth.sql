ALTER TABLE stripe_card_orders ADD COLUMN research_only INTEGER NOT NULL DEFAULT 0 CHECK(research_only IN (0,1));
CREATE TABLE card_research_attempts (
    attempt_id TEXT PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES stripe_card_orders(order_id) ON DELETE CASCADE,
    outcome TEXT NOT NULL CHECK(outcome IN ('pending','verified','failed','cancelled','expired')),
    started_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX card_research_pending ON card_research_attempts(order_id) WHERE outcome='pending';
CREATE INDEX card_research_order ON card_research_attempts(order_id);
