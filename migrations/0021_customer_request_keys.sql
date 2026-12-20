ALTER TABLE requests ADD COLUMN customer_key TEXT;
CREATE UNIQUE INDEX requests_customer_key ON requests(chat_id, customer_key) WHERE customer_key IS NOT NULL;
