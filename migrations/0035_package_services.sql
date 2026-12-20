ALTER TABLE package_products ADD COLUMN service_ids TEXT CHECK (service_ids IS NULL OR (json_valid(service_ids) AND json_type(service_ids) = 'array' AND json_array_length(service_ids) > 0));
ALTER TABLE package_orders ADD COLUMN service_ids TEXT CHECK (service_ids IS NULL OR (json_valid(service_ids) AND json_type(service_ids) = 'array' AND json_array_length(service_ids) > 0));
ALTER TABLE purchased_packages ADD COLUMN service_ids TEXT CHECK (service_ids IS NULL OR (json_valid(service_ids) AND json_type(service_ids) = 'array' AND json_array_length(service_ids) > 0));
ALTER TABLE package_redemptions ADD COLUMN service_id INTEGER REFERENCES services(id);
ALTER TABLE package_redemptions ADD COLUMN service_name TEXT;

DROP TRIGGER package_order_fulfillment;
CREATE TRIGGER package_order_fulfillment AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, issue_key, branch_ids, therapist_ids, service_ids)
  VALUES (NEW.buyer_chat_id, NEW.product_name, NEW.session_count, NEW.price, NEW.max_members, unixepoch() + NEW.validity_days * 86400, unixepoch(), 'package-order-' || NEW.id, NEW.branch_ids, NEW.therapist_ids, NEW.service_ids);
END;

CREATE TRIGGER package_redemption_service_validate BEFORE INSERT ON package_redemptions
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM purchased_packages p WHERE p.id = NEW.package_id AND p.service_ids IS NOT NULL AND (NEW.service_id IS NULL OR NOT EXISTS (SELECT 1 FROM json_each(p.service_ids) WHERE value = NEW.service_id))) THEN RAISE(ABORT, 'service not allowed') END;
  SELECT CASE WHEN NEW.service_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM services s WHERE s.id = NEW.service_id AND s.active = 1 AND s.name = NEW.service_name AND (s.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(s.branch_ids) WHERE value = NEW.branch_id))) THEN RAISE(ABORT, 'service unavailable') END;
  SELECT CASE WHEN NEW.service_id IS NULL AND NEW.service_name IS NOT NULL THEN RAISE(ABORT, 'invalid service') END;
  SELECT CASE WHEN NEW.therapist_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM therapists t WHERE t.id = NEW.therapist_id AND (t.service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.service_ids) WHERE value = NEW.service_id))) THEN RAISE(ABORT, 'therapist service unavailable') END;
END;

CREATE TRIGGER package_redemption_service_immutable BEFORE UPDATE OF service_id, service_name ON package_redemptions
WHEN NEW.service_id IS NOT OLD.service_id OR NEW.service_name IS NOT OLD.service_name
BEGIN
  SELECT RAISE(ABORT, 'redemption service cannot be modified');
END;
