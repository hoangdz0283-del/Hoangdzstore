ALTER TABLE card_research_attempts ADD COLUMN session_digest TEXT;
ALTER TABLE card_research_attempts ADD COLUMN method_digest TEXT;
CREATE UNIQUE INDEX card_research_single_method ON card_research_attempts(method_digest) WHERE method_digest IS NOT NULL;
