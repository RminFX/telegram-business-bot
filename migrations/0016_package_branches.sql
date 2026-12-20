ALTER TABLE package_products ADD COLUMN branch_ids TEXT CHECK (branch_ids IS NULL OR (json_valid(branch_ids) AND json_type(branch_ids) = 'array' AND json_array_length(branch_ids) > 0));
ALTER TABLE package_orders ADD COLUMN branch_ids TEXT CHECK (branch_ids IS NULL OR (json_valid(branch_ids) AND json_type(branch_ids) = 'array' AND json_array_length(branch_ids) > 0));
ALTER TABLE purchased_packages ADD COLUMN branch_ids TEXT CHECK (branch_ids IS NULL OR (json_valid(branch_ids) AND json_type(branch_ids) = 'array' AND json_array_length(branch_ids) > 0));
ALTER TABLE package_redemptions ADD COLUMN branch_id INTEGER REFERENCES branches(id);

DROP TRIGGER package_order_fulfillment;
CREATE TRIGGER package_order_fulfillment AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, issue_key, branch_ids)
  VALUES (NEW.buyer_chat_id, NEW.product_name, NEW.session_count, NEW.price, NEW.max_members, unixepoch() + NEW.validity_days * 86400, unixepoch(), 'package-order-' || NEW.id, NEW.branch_ids);
END;

CREATE TRIGGER package_redemption_branch_validate BEFORE INSERT ON package_redemptions
BEGIN
  SELECT CASE WHEN NEW.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM branches WHERE id = NEW.branch_id AND active = 1) THEN RAISE(ABORT, 'branch unavailable') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM purchased_packages WHERE id = NEW.package_id AND branch_ids IS NOT NULL AND (NEW.branch_id IS NULL OR NOT EXISTS (SELECT 1 FROM json_each(purchased_packages.branch_ids) WHERE value = NEW.branch_id))) THEN RAISE(ABORT, 'branch not allowed') END;
END;

CREATE TRIGGER package_redemption_branch_immutable BEFORE UPDATE OF branch_id ON package_redemptions
WHEN NEW.branch_id IS NOT OLD.branch_id
BEGIN
  SELECT RAISE(ABORT, 'redemption branch cannot be modified');
END;
