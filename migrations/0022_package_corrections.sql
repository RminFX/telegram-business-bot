CREATE TABLE package_redemption_corrections (
  redemption_id INTEGER PRIMARY KEY REFERENCES package_redemptions(id),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER package_correction_validate BEFORE INSERT ON package_redemption_corrections
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM package_redemptions WHERE id = NEW.redemption_id AND voided_at IS NULL)
  THEN RAISE(ABORT, 'redemption unavailable') END;
END;

CREATE TRIGGER package_correction_apply AFTER INSERT ON package_redemption_corrections
BEGIN
  UPDATE package_redemptions SET voided_at = NEW.created_at WHERE id = NEW.redemption_id AND voided_at IS NULL;
END;

CREATE TRIGGER package_redemption_void_requires_correction BEFORE UPDATE OF voided_at ON package_redemptions
WHEN NEW.voided_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM package_redemption_corrections WHERE redemption_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'correction required');
END;

CREATE TRIGGER package_correction_no_update BEFORE UPDATE ON package_redemption_corrections
BEGIN
  SELECT RAISE(ABORT, 'correction cannot be modified');
END;

CREATE TRIGGER package_correction_no_delete BEFORE DELETE ON package_redemption_corrections
BEGIN
  SELECT RAISE(ABORT, 'correction cannot be deleted');
END;
