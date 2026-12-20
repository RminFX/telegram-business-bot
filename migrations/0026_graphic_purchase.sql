ALTER TABLE package_products ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gift_products ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE package_orders ADD COLUMN customer_key TEXT;
ALTER TABLE gift_orders ADD COLUMN customer_key TEXT;

CREATE UNIQUE INDEX package_orders_customer_key ON package_orders(buyer_chat_id, customer_key) WHERE customer_key IS NOT NULL;
CREATE UNIQUE INDEX gift_orders_customer_key ON gift_orders(buyer_chat_id, customer_key) WHERE customer_key IS NOT NULL;

CREATE TRIGGER package_product_version AFTER UPDATE ON package_products
WHEN NEW.version = OLD.version
BEGIN
  UPDATE package_products SET version = OLD.version + 1 WHERE id = NEW.id;
END;

CREATE TRIGGER gift_product_version AFTER UPDATE ON gift_products
WHEN NEW.version = OLD.version
BEGIN
  UPDATE gift_products SET version = OLD.version + 1 WHERE id = NEW.id;
END;
