ALTER TABLE gift_products ADD COLUMN location_policy TEXT NOT NULL DEFAULT 'all' CHECK (location_policy IN ('all', 'center', 'home'));
ALTER TABLE gift_orders ADD COLUMN location_policy TEXT NOT NULL DEFAULT 'all' CHECK (location_policy IN ('all', 'center', 'home'));
ALTER TABLE gift_cards ADD COLUMN location_policy TEXT NOT NULL DEFAULT 'all' CHECK (location_policy IN ('all', 'center', 'home'));
ALTER TABLE gift_cards ADD COLUMN redeemed_location TEXT CHECK (redeemed_location IS NULL OR redeemed_location IN ('center', 'home'));

DROP TRIGGER gift_order_fulfillment;
CREATE TRIGGER gift_order_fulfillment AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'approved' AND NEW.status = 'issued'
BEGIN
  INSERT INTO gift_cards (code_hash, service_name, created_at, expires_at, location_policy)
  VALUES (NEW.code_hash, NEW.service_name,
    CASE WHEN NEW.validity_start = 'approval' THEN NEW.approved_at ELSE NEW.issued_at END,
    CASE WHEN NEW.validity_start = 'approval' THEN NEW.approved_at ELSE NEW.issued_at END + NEW.validity_days * 86400, NEW.location_policy);
END;

CREATE TRIGGER gift_card_location_validate BEFORE UPDATE OF status, redeemed_location ON gift_cards
WHEN (NEW.status = 'redeemed' AND NEW.location_policy != 'all' AND NEW.redeemed_location IS NOT NEW.location_policy)
  OR (NEW.status != 'redeemed' AND NEW.redeemed_location IS NOT NULL)
  OR (OLD.status = 'redeemed' AND NEW.redeemed_location IS NOT OLD.redeemed_location)
BEGIN SELECT RAISE(ABORT, 'gift location invalid'); END;
CREATE TRIGGER gift_card_policy_immutable BEFORE UPDATE OF location_policy ON gift_cards WHEN NEW.location_policy IS NOT OLD.location_policy BEGIN SELECT RAISE(ABORT, 'gift location cannot be modified'); END;
CREATE TRIGGER gift_order_location_immutable BEFORE UPDATE OF location_policy ON gift_orders WHEN NEW.location_policy IS NOT OLD.location_policy BEGIN SELECT RAISE(ABORT, 'order location cannot be modified'); END;
