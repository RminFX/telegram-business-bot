ALTER TABLE requests ADD COLUMN rules_text TEXT;
ALTER TABLE requests ADD COLUMN rules_language TEXT CHECK (rules_language IS NULL OR rules_language IN ('fa', 'en'));
ALTER TABLE requests ADD COLUMN rules_accepted_at INTEGER;
ALTER TABLE package_orders ADD COLUMN rules_text TEXT;
ALTER TABLE package_orders ADD COLUMN rules_language TEXT CHECK (rules_language IS NULL OR rules_language IN ('fa', 'en'));
ALTER TABLE package_orders ADD COLUMN rules_accepted_at INTEGER;
ALTER TABLE gift_orders ADD COLUMN rules_text TEXT;
ALTER TABLE gift_orders ADD COLUMN rules_language TEXT CHECK (rules_language IS NULL OR rules_language IN ('fa', 'en'));
ALTER TABLE gift_orders ADD COLUMN rules_accepted_at INTEGER;

CREATE TRIGGER request_policies_immutable BEFORE UPDATE OF rules_text, rules_language, rules_accepted_at ON requests
WHEN OLD.rules_accepted_at IS NOT NULL AND (NEW.rules_text IS NOT OLD.rules_text OR NEW.rules_language IS NOT OLD.rules_language OR NEW.rules_accepted_at IS NOT OLD.rules_accepted_at)
BEGIN SELECT RAISE(ABORT, 'accepted policies are immutable'); END;
CREATE TRIGGER package_order_policies_immutable BEFORE UPDATE OF rules_text, rules_language, rules_accepted_at ON package_orders
WHEN OLD.rules_accepted_at IS NOT NULL AND (NEW.rules_text IS NOT OLD.rules_text OR NEW.rules_language IS NOT OLD.rules_language OR NEW.rules_accepted_at IS NOT OLD.rules_accepted_at)
BEGIN SELECT RAISE(ABORT, 'accepted policies are immutable'); END;
CREATE TRIGGER gift_order_policies_immutable BEFORE UPDATE OF rules_text, rules_language, rules_accepted_at ON gift_orders
WHEN OLD.rules_accepted_at IS NOT NULL AND (NEW.rules_text IS NOT OLD.rules_text OR NEW.rules_language IS NOT OLD.rules_language OR NEW.rules_accepted_at IS NOT OLD.rules_accepted_at)
BEGIN SELECT RAISE(ABORT, 'accepted policies are immutable'); END;
