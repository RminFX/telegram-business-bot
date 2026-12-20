ALTER TABLE requests ADD COLUMN deposit_amount INTEGER CHECK (deposit_amount IS NULL OR deposit_amount >= 0);
