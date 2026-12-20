ALTER TABLE requests ADD COLUMN scheduled_at INTEGER;
ALTER TABLE notification_outbox ADD COLUMN reminder_request_id INTEGER;
ALTER TABLE notification_outbox ADD COLUMN reminder_scheduled_at INTEGER;

CREATE TRIGGER appointment_reminder AFTER UPDATE OF scheduled_at ON requests
WHEN NEW.status = 'scheduled' AND NEW.scheduled_at IS NOT NULL
  AND COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_minutes'), 1440) > 0
BEGIN
  INSERT INTO notification_outbox (chat_id, text, next_attempt, reminder_request_id, reminder_scheduled_at)
  VALUES (NEW.chat_id, 'یادآوری جلسه: ' || NEW.scheduled_time,
    MAX(unixepoch(), NEW.scheduled_at - 60 * COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_minutes'), 1440)),
    NEW.id, NEW.scheduled_at);
END;
