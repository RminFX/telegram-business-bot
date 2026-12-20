CREATE TABLE setup_drafts (
  chat_id TEXT PRIMARY KEY,
  brand_name TEXT,
  support TEXT,
  payment TEXT,
  deposit_percent INTEGER CHECK (deposit_percent IS NULL OR deposit_percent BETWEEN 1 AND 100)
);
