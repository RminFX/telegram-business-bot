ALTER TABLE requests ADD COLUMN service_id INTEGER REFERENCES services(id);
ALTER TABLE requests ADD COLUMN therapist_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE therapist_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  previous_version INTEGER NOT NULL,
  previous_id INTEGER REFERENCES therapists(id),
  previous_name TEXT,
  therapist_id INTEGER REFERENCES therapists(id),
  therapist_name TEXT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (request_id, previous_version),
  CHECK ((therapist_id IS NULL AND therapist_name IS NULL) OR (therapist_id IS NOT NULL AND therapist_name IS NOT NULL))
);

CREATE TRIGGER therapist_assignment_validate BEFORE INSERT ON therapist_assignments
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM requests r WHERE r.id = NEW.request_id AND r.therapist_version = NEW.previous_version
      AND r.therapist_id IS NEW.previous_id AND r.therapist_name IS NEW.previous_name
      AND r.status IN ('awaiting_receipt', 'pending_review', 'needs_followup', 'payment_approved', 'scheduled')
      AND (NEW.therapist_id IS NULL OR EXISTS (
        SELECT 1 FROM therapists t WHERE t.id = NEW.therapist_id AND t.name = NEW.therapist_name AND t.active = 1
          AND (t.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.branch_ids) WHERE value = r.branch_id))
          AND (t.service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.service_ids) WHERE value = r.service_id))
      ))
  ) THEN RAISE(ABORT, 'therapist assignment invalid') END;
END;

CREATE TRIGGER therapist_assignment_apply AFTER INSERT ON therapist_assignments
BEGIN
  UPDATE requests SET therapist_id = NEW.therapist_id, therapist_name = NEW.therapist_name, therapist_version = therapist_version + 1 WHERE id = NEW.request_id;
  INSERT INTO notification_outbox (chat_id, text)
  SELECT chat_id, CASE WHEN NEW.therapist_name IS NULL THEN 'ماساژور درخواست شما با مدیر هماهنگ می‌شود.' ELSE 'ماساژور درخواست شما «' || NEW.therapist_name || '» ثبت شد. زمان جلسه جداگانه هماهنگ می‌شود.' END FROM requests WHERE id = NEW.request_id;
END;

CREATE TRIGGER therapist_assignments_no_update BEFORE UPDATE ON therapist_assignments BEGIN SELECT RAISE(ABORT, 'assignment history is immutable'); END;
CREATE TRIGGER therapist_assignments_no_delete BEFORE DELETE ON therapist_assignments BEGIN SELECT RAISE(ABORT, 'assignment history is immutable'); END;
