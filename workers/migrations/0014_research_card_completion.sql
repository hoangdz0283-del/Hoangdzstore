ALTER TABLE stripe_card_orders ADD COLUMN research_completed_at INTEGER
  CHECK (research_completed_at IS NULL OR (research_only=1 AND intent_id IS NULL));
