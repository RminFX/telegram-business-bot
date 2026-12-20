ALTER TABLE notification_outbox ADD COLUMN branch_request_id INTEGER;
ALTER TABLE notification_outbox ADD COLUMN branch_receipt_version INTEGER;
ALTER TABLE notification_outbox ADD COLUMN suppressed_at INTEGER;

CREATE TRIGGER branch_receipt_notification AFTER UPDATE OF status ON requests
WHEN OLD.status = 'awaiting_receipt' AND NEW.status = 'pending_review' AND NEW.branch_id IS NOT NULL
BEGIN
  INSERT INTO notification_outbox (chat_id, text, branch_request_id, branch_receipt_version)
  SELECT staff.chat_id, 'فیش درخواست شماره ' || NEW.id || ' در انتظار بررسی است. پنل شعبه را باز کنید.', NEW.id, NEW.receipt_version
  FROM branch_staff staff JOIN branches branch ON branch.id = staff.branch_id
  WHERE staff.branch_id = NEW.branch_id AND branch.active = 1;
END;
