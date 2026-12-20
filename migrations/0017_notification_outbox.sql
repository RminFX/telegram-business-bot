CREATE TABLE notification_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT (unixepoch()),
  lease_token TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  sent_at INTEGER
);

CREATE INDEX notification_outbox_due ON notification_outbox(status, next_attempt, lease_until);

CREATE TRIGGER notify_package_approval AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.buyer_chat_id, 'پکیج ' || NEW.product_name || ' پس از تأیید پرداخت لازم فعال شد. از بخش پکیج‌های من می‌توانید مانده را ببینید.');
END;

CREATE TRIGGER notify_gift_approval AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.buyer_chat_id, 'پرداخت لازم برای فعال‌سازی تأیید شد. برای دریافت کد وارد بخش کارت‌های من شوید. اعتبار از ' || CASE WHEN NEW.validity_start = 'approval' THEN 'زمان تأیید پرداخت' ELSE 'زمان دریافت کد' END || ' شروع می‌شود.');
END;

CREATE TRIGGER notify_request_review AFTER UPDATE OF status ON requests
WHEN OLD.status = 'pending_review' AND NEW.status IN ('payment_approved', 'needs_followup')
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, CASE WHEN NEW.status = 'payment_approved' THEN 'پرداخت تأیید شد. زمان نوبت پس از هماهنگی اعلام می‌شود.' ELSE 'فیش نیاز به پیگیری دارد. می‌توانید از بخش درخواست‌های من فیش تازه بفرستید یا با پشتیبانی تماس بگیرید.' END);
END;

CREATE TRIGGER notify_request_scheduled AFTER UPDATE OF status ON requests
WHEN OLD.status = 'payment_approved' AND NEW.status = 'scheduled'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, 'زمان جلسه شما پس از هماهنگی ثبت شد: ' || NEW.scheduled_time);
END;
