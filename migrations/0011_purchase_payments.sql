ALTER TABLE package_orders ADD COLUMN confirmed_amount INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_amount >= 0 AND confirmed_amount <= price);
ALTER TABLE gift_orders ADD COLUMN confirmed_amount INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_amount >= 0 AND confirmed_amount <= price);

CREATE TABLE purchase_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('package', 'gift')),
  order_id INTEGER NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  request_key TEXT NOT NULL UNIQUE,
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER purchase_payment_validate BEFORE INSERT ON purchase_payments
BEGIN
  SELECT CASE WHEN NEW.kind = 'package' AND NOT EXISTS (SELECT 1 FROM package_orders WHERE id = NEW.order_id AND status = 'approved' AND NEW.amount <= price - confirmed_amount) THEN RAISE(ABORT, 'invalid package payment') END;
  SELECT CASE WHEN NEW.kind = 'gift' AND NOT EXISTS (SELECT 1 FROM gift_orders WHERE id = NEW.order_id AND status IN ('approved', 'issued') AND NEW.amount <= price - confirmed_amount) THEN RAISE(ABORT, 'invalid gift payment') END;
END;

CREATE TRIGGER purchase_payment_apply AFTER INSERT ON purchase_payments
BEGIN
  UPDATE package_orders SET confirmed_amount = confirmed_amount + NEW.amount WHERE NEW.kind = 'package' AND id = NEW.order_id;
  UPDATE gift_orders SET confirmed_amount = confirmed_amount + NEW.amount WHERE NEW.kind = 'gift' AND id = NEW.order_id;
END;

CREATE TRIGGER purchase_payment_no_update BEFORE UPDATE ON purchase_payments BEGIN SELECT RAISE(ABORT, 'payment records are immutable'); END;
CREATE TRIGGER purchase_payment_no_delete BEFORE DELETE ON purchase_payments BEGIN SELECT RAISE(ABORT, 'payment records are immutable'); END;

CREATE TRIGGER package_order_initial_payment AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved' AND COALESCE(NEW.activation_amount, NEW.price) > 0
BEGIN
  INSERT INTO purchase_payments (kind, order_id, amount, request_key, recorded_by) VALUES ('package', NEW.id, COALESCE(NEW.activation_amount, NEW.price), 'initial-package-' || NEW.id, 'approval');
END;

CREATE TRIGGER gift_order_initial_payment AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved' AND COALESCE(NEW.activation_amount, NEW.price) > 0
BEGIN
  INSERT INTO purchase_payments (kind, order_id, amount, request_key, recorded_by) VALUES ('gift', NEW.id, COALESCE(NEW.activation_amount, NEW.price), 'initial-gift-' || NEW.id, 'approval');
END;

INSERT INTO purchase_payments (kind, order_id, amount, request_key, recorded_by) SELECT 'package', id, COALESCE(activation_amount, price), 'initial-package-' || id, 'legacy-approval' FROM package_orders WHERE status = 'approved' AND COALESCE(activation_amount, price) > 0;
INSERT INTO purchase_payments (kind, order_id, amount, request_key, recorded_by) SELECT 'gift', id, COALESCE(activation_amount, price), 'initial-gift-' || id, 'legacy-approval' FROM gift_orders WHERE status IN ('approved', 'issued') AND COALESCE(activation_amount, price) > 0;
