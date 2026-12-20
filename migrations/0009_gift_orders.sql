CREATE TABLE gift_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  validity_days INTEGER NOT NULL CHECK (validity_days > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE gift_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_chat_id TEXT NOT NULL,
  service_name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  validity_days INTEGER NOT NULL CHECK (validity_days > 0),
  receipt_file_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_receipt', 'pending_review', 'approved', 'issued', 'cancelled')),
  code_hash TEXT,
  code_ciphertext TEXT,
  code_nonce TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  issued_at INTEGER,
  CHECK ((status = 'issued' AND code_hash IS NOT NULL AND code_ciphertext IS NOT NULL AND code_nonce IS NOT NULL AND issued_at IS NOT NULL) OR (status != 'issued' AND code_hash IS NULL AND code_ciphertext IS NULL AND code_nonce IS NULL AND issued_at IS NULL))
);

CREATE TRIGGER gift_order_fulfillment AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'approved' AND NEW.status = 'issued'
BEGIN
  INSERT INTO gift_cards (code_hash, service_name, created_at, expires_at)
  VALUES (NEW.code_hash, NEW.service_name, NEW.issued_at, NEW.issued_at + NEW.validity_days * 86400);
END;
