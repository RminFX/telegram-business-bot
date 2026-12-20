ALTER TABLE requests ADD COLUMN customer_phone TEXT;
ALTER TABLE requests ADD COLUMN phone_policy TEXT NOT NULL DEFAULT 'off' CHECK (phone_policy IN ('off', 'optional', 'required'));
