CREATE TRIGGER package_order_followup_notification AFTER UPDATE OF status ON package_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'awaiting_receipt' AND NEW.receipt_file_id IS NOT NULL
BEGIN
  INSERT INTO notification_outbox (chat_id, text)
  VALUES (NEW.buyer_chat_id, 'فیش سفارش پکیج شما نیاز به پیگیری دارد. برای ارسال دوباره فیش به بخش پکیج‌های من بروید یا با پشتیبانی تماس بگیرید.');
END;

CREATE TRIGGER gift_order_followup_notification AFTER UPDATE OF status ON gift_orders
WHEN OLD.status = 'pending_review' AND NEW.status = 'awaiting_receipt' AND NEW.receipt_file_id IS NOT NULL
BEGIN
  INSERT INTO notification_outbox (chat_id, text)
  VALUES (NEW.buyer_chat_id, 'فیش سفارش کارت هدیه شما نیاز به پیگیری دارد. برای ارسال دوباره فیش به بخش کارت‌های من بروید یا با پشتیبانی تماس بگیرید.');
END;
