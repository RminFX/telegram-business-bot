ALTER TABLE package_products ADD COLUMN location_policy TEXT NOT NULL DEFAULT 'all' CHECK (location_policy IN ('all', 'center', 'home'));
ALTER TABLE package_orders ADD COLUMN location_policy TEXT NOT NULL DEFAULT 'all' CHECK (location_policy IN ('all', 'center', 'home'));
ALTER TABLE purchased_packages ADD COLUMN location_policy TEXT NOT NULL DEFAULT 'all' CHECK (location_policy IN ('all', 'center', 'home'));
ALTER TABLE package_redemptions ADD COLUMN location TEXT CHECK (location IS NULL OR location IN ('center', 'home'));

DROP TRIGGER package_order_fulfillment;
CREATE TRIGGER package_order_fulfillment AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, issue_key, branch_ids, therapist_ids, service_ids, location_policy)
  VALUES (NEW.buyer_chat_id, NEW.product_name, NEW.session_count, NEW.price, NEW.max_members, unixepoch() + NEW.validity_days * 86400, unixepoch(), 'package-order-' || NEW.id, NEW.branch_ids, NEW.therapist_ids, NEW.service_ids, NEW.location_policy);
END;

CREATE TRIGGER package_redemption_location_validate BEFORE INSERT ON package_redemptions
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM purchased_packages p WHERE p.id = NEW.package_id AND p.location_policy != 'all' AND NEW.location IS NOT p.location_policy) THEN RAISE(ABORT, 'location not allowed') END;
  SELECT CASE WHEN NEW.location IS NOT NULL AND NEW.service_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM services s WHERE s.id = NEW.service_id AND s.active = 1 AND ((NEW.location = 'center' AND s.center_enabled = 1) OR (NEW.location = 'home' AND s.home_price IS NOT NULL))) THEN RAISE(ABORT, 'service location unavailable') END;
END;

CREATE TRIGGER package_redemption_location_immutable BEFORE UPDATE OF location ON package_redemptions WHEN NEW.location IS NOT OLD.location BEGIN SELECT RAISE(ABORT, 'redemption location cannot be modified'); END;
CREATE TRIGGER package_order_location_immutable BEFORE UPDATE OF location_policy ON package_orders WHEN NEW.location_policy IS NOT OLD.location_policy BEGIN SELECT RAISE(ABORT, 'order location cannot be modified'); END;
CREATE TRIGGER purchased_package_location_immutable BEFORE UPDATE OF location_policy ON purchased_packages WHEN NEW.location_policy IS NOT OLD.location_policy BEGIN SELECT RAISE(ABORT, 'package location cannot be modified'); END;
