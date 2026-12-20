CREATE TABLE package_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  session_count INTEGER NOT NULL CHECK (session_count > 0),
  price INTEGER NOT NULL CHECK (price >= 0),
  validity_days INTEGER NOT NULL CHECK (validity_days > 0),
  max_members INTEGER NOT NULL CHECK (max_members > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE purchased_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_chat_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  session_count INTEGER NOT NULL CHECK (session_count > 0),
  price INTEGER NOT NULL CHECK (price >= 0),
  max_members INTEGER NOT NULL CHECK (max_members > 0),
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at INTEGER NOT NULL
);

CREATE TABLE package_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES purchased_packages(id),
  display_name TEXT NOT NULL,
  chat_id TEXT,
  session_limit INTEGER CHECK (session_limit IS NULL OR session_limit > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE UNIQUE INDEX package_member_chat_unique ON package_members(package_id, chat_id) WHERE chat_id IS NOT NULL AND active = 1;

CREATE TABLE package_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES purchased_packages(id),
  member_id INTEGER NOT NULL REFERENCES package_members(id),
  request_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  voided_at INTEGER
);

CREATE TRIGGER package_member_limit BEFORE INSERT ON package_members
WHEN NEW.active = 1 AND (
  SELECT COUNT(*) FROM package_members WHERE package_id = NEW.package_id AND active = 1
) >= (SELECT max_members FROM purchased_packages WHERE id = NEW.package_id)
BEGIN
  SELECT RAISE(ABORT, 'package member limit');
END;

CREATE TRIGGER package_member_reactivation_limit BEFORE UPDATE OF active ON package_members
WHEN OLD.active = 0 AND NEW.active = 1 AND (
  SELECT COUNT(*) FROM package_members WHERE package_id = NEW.package_id AND active = 1
) >= (SELECT max_members FROM purchased_packages WHERE id = NEW.package_id)
BEGIN
  SELECT RAISE(ABORT, 'package member limit');
END;

CREATE TRIGGER package_member_identity_immutable BEFORE UPDATE OF package_id ON package_members
WHEN NEW.package_id != OLD.package_id
BEGIN
  SELECT RAISE(ABORT, 'member package cannot be changed');
END;

CREATE TRIGGER package_redemption_validate BEFORE INSERT ON package_redemptions
BEGIN
  SELECT CASE WHEN NEW.voided_at IS NOT NULL THEN RAISE(ABORT, 'new redemption cannot be voided') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM purchased_packages WHERE id = NEW.package_id AND status = 'active' AND expires_at > NEW.created_at
  ) THEN RAISE(ABORT, 'package inactive or expired') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM package_members WHERE id = NEW.member_id AND package_id = NEW.package_id AND active = 1
  ) THEN RAISE(ABORT, 'package member not active') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM package_redemptions WHERE package_id = NEW.package_id AND voided_at IS NULL
  ) >= (SELECT session_count FROM purchased_packages WHERE id = NEW.package_id)
  THEN RAISE(ABORT, 'package sessions exhausted') END;
  SELECT CASE WHEN (
    SELECT session_limit FROM package_members WHERE id = NEW.member_id
  ) IS NOT NULL AND (
    SELECT COUNT(*) FROM package_redemptions WHERE member_id = NEW.member_id AND voided_at IS NULL
  ) >= (SELECT session_limit FROM package_members WHERE id = NEW.member_id)
  THEN RAISE(ABORT, 'member session limit') END;
END;

CREATE TRIGGER package_redemption_no_delete BEFORE DELETE ON package_redemptions
BEGIN
  SELECT RAISE(ABORT, 'redemption cannot be deleted');
END;

CREATE TRIGGER package_redemption_immutable BEFORE UPDATE ON package_redemptions
WHEN NEW.id != OLD.id OR NEW.package_id != OLD.package_id OR NEW.member_id != OLD.member_id OR NEW.request_key != OLD.request_key OR NEW.created_at != OLD.created_at OR OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'redemption cannot be modified');
END;
