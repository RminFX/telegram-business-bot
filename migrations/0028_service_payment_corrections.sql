CREATE TABLE service_payment_corrections (
  payment_id INTEGER PRIMARY KEY REFERENCES service_payments(id),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER service_payment_correction_validate BEFORE INSERT ON service_payment_corrections
WHEN NOT EXISTS (SELECT 1 FROM service_payments WHERE id = NEW.payment_id)
BEGIN SELECT RAISE(ABORT, 'payment does not exist'); END;

CREATE TRIGGER service_payment_correction_no_update BEFORE UPDATE ON service_payment_corrections BEGIN SELECT RAISE(ABORT, 'corrections are immutable'); END;
CREATE TRIGGER service_payment_correction_no_delete BEFORE DELETE ON service_payment_corrections BEGIN SELECT RAISE(ABORT, 'corrections are immutable'); END;

DROP TRIGGER service_payment_validate;
CREATE TRIGGER service_payment_validate BEFORE INSERT ON service_payments
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM requests WHERE id = NEW.request_id
      AND status IN ('payment_approved', 'scheduled', 'completed')
      AND NEW.amount <= price - COALESCE((SELECT SUM(p.amount) FROM service_payments p WHERE p.request_id = NEW.request_id AND NOT EXISTS (SELECT 1 FROM service_payment_corrections c WHERE c.payment_id = p.id)), 0)
  ) THEN RAISE(ABORT, 'invalid service payment') END;
END;
