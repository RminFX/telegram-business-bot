ALTER TABLE package_products ADD COLUMN therapist_ids TEXT CHECK (therapist_ids IS NULL OR (json_valid(therapist_ids) AND json_type(therapist_ids) = 'array' AND json_array_length(therapist_ids) > 0));
ALTER TABLE package_orders ADD COLUMN therapist_ids TEXT CHECK (therapist_ids IS NULL OR (json_valid(therapist_ids) AND json_type(therapist_ids) = 'array' AND json_array_length(therapist_ids) > 0));
ALTER TABLE purchased_packages ADD COLUMN therapist_ids TEXT CHECK (therapist_ids IS NULL OR (json_valid(therapist_ids) AND json_type(therapist_ids) = 'array' AND json_array_length(therapist_ids) > 0));
ALTER TABLE package_redemptions ADD COLUMN therapist_id INTEGER REFERENCES therapists(id);
ALTER TABLE package_redemptions ADD COLUMN therapist_name TEXT;

DROP TRIGGER package_order_fulfillment;
CREATE TRIGGER package_order_fulfillment AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, issue_key, branch_ids, therapist_ids)
  VALUES (NEW.buyer_chat_id, NEW.product_name, NEW.session_count, NEW.price, NEW.max_members, unixepoch() + NEW.validity_days * 86400, unixepoch(), 'package-order-' || NEW.id, NEW.branch_ids, NEW.therapist_ids);
END;

CREATE TRIGGER package_redemption_therapist_validate BEFORE INSERT ON package_redemptions
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM purchased_packages p WHERE p.id = NEW.package_id AND p.therapist_ids IS NOT NULL AND (NEW.therapist_id IS NULL OR NOT EXISTS (SELECT 1 FROM json_each(p.therapist_ids) WHERE value = NEW.therapist_id))) THEN RAISE(ABORT, 'therapist not allowed') END;
  SELECT CASE WHEN NEW.therapist_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM therapists t WHERE t.id = NEW.therapist_id AND t.active = 1 AND t.name = NEW.therapist_name AND (t.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.branch_ids) WHERE value = NEW.branch_id))) THEN RAISE(ABORT, 'therapist unavailable') END;
  SELECT CASE WHEN NEW.therapist_id IS NULL AND NEW.therapist_name IS NOT NULL THEN RAISE(ABORT, 'invalid therapist') END;
END;

CREATE TRIGGER package_redemption_therapist_immutable BEFORE UPDATE OF therapist_id, therapist_name ON package_redemptions
WHEN NEW.therapist_id IS NOT OLD.therapist_id OR NEW.therapist_name IS NOT OLD.therapist_name
BEGIN
  SELECT RAISE(ABORT, 'redemption therapist cannot be modified');
END;
