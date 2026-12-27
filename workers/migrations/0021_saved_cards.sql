-- Stripe Sandbox identifiers and display metadata only. Existing orders are untouched.
CREATE TABLE IF NOT EXISTS sandbox_wallets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL UNIQUE,
  customer_id TEXT UNIQUE,
  default_card TEXT,
  pending_intent TEXT UNIQUE,
  last_request TEXT
);
CREATE TABLE IF NOT EXISTS sandbox_cards (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES sandbox_wallets(user_id) ON DELETE CASCADE,
  method_id TEXT NOT NULL UNIQUE,
  brand TEXT NOT NULL,
  last4 TEXT NOT NULL CHECK(length(last4)=4),
  exp_month INTEGER NOT NULL CHECK(exp_month BETWEEN 1 AND 12),
  exp_year INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sandbox_cards_user ON sandbox_cards(user_id);
