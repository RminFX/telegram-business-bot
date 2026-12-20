ALTER TABLE requests ADD COLUMN location TEXT NOT NULL DEFAULT 'center' CHECK (location IN ('center', 'home'));
ALTER TABLE requests ADD COLUMN base_price INTEGER CHECK (base_price IS NULL OR (base_price >= 0 AND base_price <= 1000000000000));
ALTER TABLE requests ADD COLUMN travel_cost INTEGER CHECK (travel_cost IS NULL OR (travel_cost >= 0 AND travel_cost <= 1000000000000));
ALTER TABLE requests ADD COLUMN deposit_percent_snapshot INTEGER CHECK (deposit_percent_snapshot IS NULL OR deposit_percent_snapshot BETWEEN 1 AND 100);
ALTER TABLE requests ADD COLUMN quote_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE requests ADD COLUMN accepted_quote_version INTEGER;

CREATE TABLE travel_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  previous_version INTEGER NOT NULL,
  travel_cost INTEGER NOT NULL CHECK (travel_cost BETWEEN 0 AND 1000000000000),
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (request_id, previous_version)
);

CREATE TRIGGER travel_quote_validate BEFORE INSERT ON travel_quotes
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND location = 'home' AND base_price IS NOT NULL AND status IN ('awaiting_quote', 'quote_offered') AND quote_version = NEW.previous_version) THEN RAISE(ABORT, 'invalid travel quote') END;
END;

CREATE TRIGGER travel_quote_apply AFTER INSERT ON travel_quotes
BEGIN
  UPDATE requests SET travel_cost = NEW.travel_cost, price = base_price + NEW.travel_cost,
    deposit_amount = CASE WHEN deposit_percent_snapshot IS NULL THEN NULL ELSE ((base_price + NEW.travel_cost) / 100) * deposit_percent_snapshot + (((base_price + NEW.travel_cost) % 100) * deposit_percent_snapshot + 99) / 100 END,
    quote_version = quote_version + 1, status = 'quote_offered' WHERE id = NEW.request_id;
  INSERT INTO notification_outbox (chat_id, text)
    SELECT chat_id, 'هزینه رفت‌وآمد درخواست شماره ' || id || ' اعلام شد. برای بررسی و تأیید، بخش درخواست‌های من را باز کنید. تا پیش از تأیید مبلغ پرداخت نکنید.' FROM requests WHERE id = NEW.request_id;
END;

CREATE TRIGGER travel_quotes_no_update BEFORE UPDATE ON travel_quotes BEGIN SELECT RAISE(ABORT, 'travel quote history is immutable'); END;
CREATE TRIGGER travel_quotes_no_delete BEFORE DELETE ON travel_quotes BEGIN SELECT RAISE(ABORT, 'travel quote history is immutable'); END;
