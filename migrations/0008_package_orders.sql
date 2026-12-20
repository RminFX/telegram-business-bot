CREATE TABLE package_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_chat_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  session_count INTEGER NOT NULL CHECK (session_count > 0),
  price INTEGER NOT NULL CHECK (price >= 0),
  validity_days INTEGER NOT NULL CHECK (validity_days > 0),
  max_members INTEGER NOT NULL CHECK (max_members > 0),
  receipt_file_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_receipt', 'pending_review', 'approved', 'cancelled')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER package_order_fulfillment AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, issue_key)
  VALUES (NEW.buyer_chat_id, NEW.product_name, NEW.session_count, NEW.price, NEW.max_members, unixepoch() + NEW.validity_days * 86400, unixepoch(), 'package-order-' || NEW.id);
END;
