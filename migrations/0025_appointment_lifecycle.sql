ALTER TABLE requests ADD COLUMN schedule_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE requests ADD COLUMN status_actor TEXT;
ALTER TABLE requests ADD COLUMN status_note TEXT;
ALTER TABLE notification_outbox ADD COLUMN reminder_schedule_version INTEGER;
UPDATE notification_outbox SET reminder_schedule_version = 0 WHERE reminder_request_id IS NOT NULL;

DROP TRIGGER appointment_reminder;
CREATE TRIGGER appointment_reminder AFTER UPDATE OF scheduled_at ON requests
WHEN NEW.status = 'scheduled' AND NEW.scheduled_at IS NOT NULL
  AND COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_minutes'), 1440) > 0
BEGIN
  INSERT INTO notification_outbox (chat_id, text, next_attempt, reminder_request_id, reminder_scheduled_at, reminder_schedule_version)
  VALUES (NEW.chat_id, 'یادآوری جلسه: ' || NEW.scheduled_time,
    MAX(unixepoch(), NEW.scheduled_at - 60 * COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_minutes'), 1440)),
    NEW.id, NEW.scheduled_at, NEW.schedule_version);
END;

CREATE TABLE appointment_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  scheduled_time TEXT,
  actor TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER appointment_event AFTER UPDATE OF schedule_version ON requests
WHEN NEW.schedule_version > OLD.schedule_version
BEGIN
  INSERT INTO appointment_events (request_id, previous_status, new_status, scheduled_time, actor, note)
  VALUES (NEW.id, OLD.status, NEW.status, NEW.scheduled_time, NEW.status_actor, NEW.status_note);
END;

CREATE TRIGGER appointment_events_no_update BEFORE UPDATE ON appointment_events BEGIN SELECT RAISE(ABORT, 'immutable appointment history'); END;
CREATE TRIGGER appointment_events_no_delete BEFORE DELETE ON appointment_events BEGIN SELECT RAISE(ABORT, 'immutable appointment history'); END;

CREATE TRIGGER notify_request_rescheduled AFTER UPDATE OF schedule_version ON requests
WHEN OLD.status = 'scheduled' AND NEW.status = 'scheduled'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, 'زمان جلسه شما تغییر کرد: ' || NEW.scheduled_time);
END;

CREATE TRIGGER notify_request_closed AFTER UPDATE OF schedule_version ON requests
WHEN OLD.status IN ('payment_approved', 'scheduled') AND NEW.status IN ('completed', 'cancelled')
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, CASE WHEN NEW.status = 'completed' THEN 'جلسه شما برگزارشده ثبت شد.' ELSE 'درخواست جلسه شما لغو شد. برای پیگیری پرداخت با پشتیبانی هماهنگ کنید.' END);
END;
