DROP TRIGGER notify_package_approval;
CREATE TRIGGER notify_package_approval AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.buyer_chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.buyer_chat_id) = 'en' THEN 'Package ' || NEW.product_name || ' was activated after payment approval. View the remaining sessions in My packages.' ELSE 'پکیج ' || NEW.product_name || ' پس از تأیید پرداخت لازم فعال شد. از بخش پکیج‌های من می‌توانید مانده را ببینید.' END);
END;

DROP TRIGGER notify_gift_approval;
CREATE TRIGGER notify_gift_approval AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'approved'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.buyer_chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.buyer_chat_id) = 'en' THEN 'The required payment was approved. Open My gift cards to claim the code. Validity begins ' || CASE WHEN NEW.validity_start = 'approval' THEN 'at payment approval.' ELSE 'when the code is claimed.' END ELSE 'پرداخت لازم برای فعال‌سازی تأیید شد. برای دریافت کد وارد بخش کارت‌های من شوید. اعتبار از ' || CASE WHEN NEW.validity_start = 'approval' THEN 'زمان تأیید پرداخت' ELSE 'زمان دریافت کد' END || ' شروع می‌شود.' END);
END;

DROP TRIGGER notify_request_review;
CREATE TRIGGER notify_request_review AFTER UPDATE OF status ON requests
WHEN OLD.status = 'pending_review' AND NEW.status IN ('payment_approved', 'needs_followup')
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.chat_id) = 'en' THEN CASE WHEN NEW.status = 'payment_approved' THEN 'Payment approved. The appointment time will be arranged with you.' ELSE 'Your receipt needs follow-up. Send a new receipt from My requests or contact support.' END ELSE CASE WHEN NEW.status = 'payment_approved' THEN 'پرداخت تأیید شد. زمان نوبت پس از هماهنگی اعلام می‌شود.' ELSE 'فیش نیاز به پیگیری دارد. می‌توانید از بخش درخواست‌های من فیش تازه بفرستید یا با پشتیبانی تماس بگیرید.' END END);
END;

DROP TRIGGER notify_request_scheduled;
CREATE TRIGGER notify_request_scheduled AFTER UPDATE OF status ON requests
WHEN OLD.status = 'payment_approved' AND NEW.status = 'scheduled'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.chat_id) = 'en' THEN 'Your appointment time has been arranged: ' ELSE 'زمان جلسه شما پس از هماهنگی ثبت شد: ' END || NEW.scheduled_time);
END;

DROP TRIGGER package_order_followup_notification;
CREATE TRIGGER package_order_followup_notification AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'awaiting_receipt' AND NEW.receipt_file_id IS NOT NULL
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.buyer_chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.buyer_chat_id) = 'en' THEN 'Your package receipt needs follow-up. Resend it from My packages or contact support.' ELSE 'فیش سفارش پکیج شما نیاز به پیگیری دارد. برای ارسال دوباره فیش به بخش پکیج‌های من بروید یا با پشتیبانی تماس بگیرید.' END);
END;

DROP TRIGGER gift_order_followup_notification;
CREATE TRIGGER gift_order_followup_notification AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'awaiting_receipt' AND NEW.receipt_file_id IS NOT NULL
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.buyer_chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.buyer_chat_id) = 'en' THEN 'Your gift card receipt needs follow-up. Resend it from My gift cards or contact support.' ELSE 'فیش سفارش کارت هدیه شما نیاز به پیگیری دارد. برای ارسال دوباره فیش به بخش کارت‌های من بروید یا با پشتیبانی تماس بگیرید.' END);
END;

DROP TRIGGER appointment_reminder;
CREATE TRIGGER appointment_reminder AFTER UPDATE OF scheduled_at ON requests
WHEN NEW.status = 'scheduled' AND NEW.scheduled_at IS NOT NULL
  AND COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_minutes'), 1440) > 0
BEGIN
  INSERT INTO notification_outbox (chat_id, text, next_attempt, reminder_request_id, reminder_scheduled_at, reminder_schedule_version)
  VALUES (NEW.chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.chat_id) = 'en' THEN 'Appointment reminder: ' ELSE 'یادآوری جلسه: ' END || NEW.scheduled_time,
    MAX(unixepoch(), NEW.scheduled_at - 60 * COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_minutes'), 1440)),
    NEW.id, NEW.scheduled_at, NEW.schedule_version);
END;

DROP TRIGGER notify_request_rescheduled;
CREATE TRIGGER notify_request_rescheduled AFTER UPDATE OF schedule_version ON requests
WHEN OLD.status = 'scheduled' AND NEW.status = 'scheduled'
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.chat_id) = 'en' THEN 'Your appointment time changed: ' ELSE 'زمان جلسه شما تغییر کرد: ' END || NEW.scheduled_time);
END;

DROP TRIGGER notify_request_closed;
CREATE TRIGGER notify_request_closed AFTER UPDATE OF schedule_version ON requests
WHEN OLD.status IN ('payment_approved', 'scheduled') AND NEW.status IN ('completed', 'cancelled')
BEGIN
  INSERT INTO notification_outbox (chat_id, text) VALUES (NEW.chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || NEW.chat_id) = 'en' THEN CASE WHEN NEW.status = 'completed' THEN 'Your appointment was marked completed.' ELSE 'Your appointment request was cancelled. Contact support about any payment.' END ELSE CASE WHEN NEW.status = 'completed' THEN 'جلسه شما برگزارشده ثبت شد.' ELSE 'درخواست جلسه شما لغو شد. برای پیگیری پرداخت با پشتیبانی هماهنگ کنید.' END END);
END;

DROP TRIGGER package_invitation_claim;
CREATE TRIGGER package_invitation_claim AFTER UPDATE ON package_invitations
WHEN OLD.claimed_at IS NULL AND NEW.claimed_at IS NOT NULL
BEGIN
  UPDATE package_members SET chat_id = NEW.claimed_by WHERE id = NEW.member_id AND chat_id IS NULL AND active = 1;
  INSERT INTO notification_outbox (chat_id, text)
  SELECT p.buyer_chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || p.buyer_chat_id) = 'en' THEN 'The Telegram account for ' || m.display_name || ' was linked to package ' || p.product_name || '.' ELSE 'حساب تلگرام عضو «' || m.display_name || '» به پکیج «' || p.product_name || '» متصل شد.' END
  FROM package_members m JOIN purchased_packages p ON p.id = m.package_id WHERE m.id = NEW.member_id;
END;

DROP TRIGGER therapist_assignment_apply;
CREATE TRIGGER therapist_assignment_apply AFTER INSERT ON therapist_assignments
BEGIN
  UPDATE requests SET therapist_id = NEW.therapist_id, therapist_name = NEW.therapist_name, therapist_version = therapist_version + 1 WHERE id = NEW.request_id;
  INSERT INTO notification_outbox (chat_id, text)
  SELECT chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || chat_id) = 'en' THEN CASE WHEN NEW.therapist_name IS NULL THEN 'The business will arrange a therapist for your request.' ELSE 'Your therapist is ' || NEW.therapist_name || '. The appointment time will be arranged separately.' END ELSE CASE WHEN NEW.therapist_name IS NULL THEN 'ماساژور درخواست شما با مدیر هماهنگ می‌شود.' ELSE 'ماساژور درخواست شما «' || NEW.therapist_name || '» ثبت شد. زمان جلسه جداگانه هماهنگ می‌شود.' END END FROM requests WHERE id = NEW.request_id;
END;

DROP TRIGGER travel_quote_apply;
CREATE TRIGGER travel_quote_apply AFTER INSERT ON travel_quotes
BEGIN
  UPDATE requests SET travel_cost = NEW.travel_cost, price = base_price + NEW.travel_cost,
    deposit_amount = CASE WHEN deposit_percent_snapshot IS NULL THEN NULL ELSE ((base_price + NEW.travel_cost) / 100) * deposit_percent_snapshot + (((base_price + NEW.travel_cost) % 100) * deposit_percent_snapshot + 99) / 100 END,
    quote_version = quote_version + 1, status = 'quote_offered' WHERE id = NEW.request_id;
  INSERT INTO notification_outbox (chat_id, text)
    SELECT chat_id, CASE WHEN (SELECT value FROM settings WHERE key = 'customer_language:' || chat_id) = 'en' THEN 'A travel quote is ready for request ' || id || '. Open My requests to review and accept it. Do not pay before accepting the amount.' ELSE 'هزینه رفت‌وآمد درخواست شماره ' || id || ' اعلام شد. برای بررسی و تأیید، بخش درخواست‌های من را باز کنید. تا پیش از تأیید مبلغ پرداخت نکنید.' END FROM requests WHERE id = NEW.request_id;
END;
