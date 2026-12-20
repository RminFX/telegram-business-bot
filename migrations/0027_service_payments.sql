CREATE TABLE service_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  request_key TEXT NOT NULL UNIQUE,
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX service_payments_request ON service_payments(request_id, id);

CREATE TRIGGER service_payment_validate BEFORE INSERT ON service_payments
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM requests WHERE id = NEW.request_id
      AND status IN ('payment_approved', 'scheduled', 'completed')
      AND NEW.amount <= price - COALESCE((SELECT SUM(amount) FROM service_payments WHERE request_id = NEW.request_id), 0)
  ) THEN RAISE(ABORT, 'invalid service payment') END;
END;

CREATE TRIGGER service_payment_no_update BEFORE UPDATE ON service_payments BEGIN SELECT RAISE(ABORT, 'payment records are immutable'); END;
CREATE TRIGGER service_payment_no_delete BEFORE DELETE ON service_payments BEGIN SELECT RAISE(ABORT, 'payment records are immutable'); END;
