ALTER TABLE package_products ADD COLUMN activation_percent INTEGER NOT NULL DEFAULT 100 CHECK (activation_percent BETWEEN 1 AND 100);
ALTER TABLE package_orders ADD COLUMN activation_amount INTEGER CHECK (activation_amount IS NULL OR activation_amount >= 0);
ALTER TABLE gift_products ADD COLUMN activation_percent INTEGER NOT NULL DEFAULT 100 CHECK (activation_percent BETWEEN 1 AND 100);
ALTER TABLE gift_products ADD COLUMN validity_start TEXT NOT NULL DEFAULT 'claim' CHECK (validity_start IN ('approval', 'claim'));
ALTER TABLE gift_orders ADD COLUMN activation_amount INTEGER CHECK (activation_amount IS NULL OR activation_amount >= 0);
ALTER TABLE gift_orders ADD COLUMN validity_start TEXT NOT NULL DEFAULT 'claim' CHECK (validity_start IN ('approval', 'claim'));
ALTER TABLE gift_orders ADD COLUMN approved_at INTEGER;

DROP TRIGGER gift_order_fulfillment;
CREATE TRIGGER gift_order_fulfillment AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'approved' AND NEW.status = 'issued'
BEGIN
  INSERT INTO gift_cards (code_hash, service_name, created_at, expires_at)
  VALUES (NEW.code_hash, NEW.service_name,
    CASE WHEN NEW.validity_start = 'approval' THEN NEW.approved_at ELSE NEW.issued_at END,
    CASE WHEN NEW.validity_start = 'approval' THEN NEW.approved_at ELSE NEW.issued_at END + NEW.validity_days * 86400);
END;
