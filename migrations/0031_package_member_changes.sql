ALTER TABLE package_members ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE package_member_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES package_members(id),
  previous_revision INTEGER NOT NULL,
  previous_name TEXT NOT NULL,
  previous_limit INTEGER,
  previous_active INTEGER NOT NULL,
  new_name TEXT NOT NULL CHECK (length(trim(new_name)) BETWEEN 1 AND 100),
  new_limit INTEGER CHECK (new_limit IS NULL OR new_limit BETWEEN 1 AND 1000),
  new_active INTEGER NOT NULL CHECK (new_active IN (0, 1)),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (member_id, previous_revision)
);

CREATE TRIGGER package_member_change_validate BEFORE INSERT ON package_member_changes
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM package_members m JOIN purchased_packages p ON p.id = m.package_id
    WHERE m.id = NEW.member_id AND m.revision = NEW.previous_revision AND m.display_name = NEW.previous_name
      AND m.session_limit IS NEW.previous_limit AND m.active = NEW.previous_active
      AND (NEW.new_active = 1 OR m.chat_id IS NULL OR m.chat_id != p.buyer_chat_id)
      AND (NEW.new_limit IS NULL OR NEW.new_limit >= (SELECT COUNT(*) FROM package_redemptions r WHERE r.member_id = m.id AND r.voided_at IS NULL))
  ) THEN RAISE(ABORT, 'member change invalid') END;
END;

CREATE TRIGGER package_member_change_apply AFTER INSERT ON package_member_changes
BEGIN
  UPDATE package_members SET display_name = NEW.new_name, session_limit = NEW.new_limit, active = NEW.new_active, revision = revision + 1 WHERE id = NEW.member_id;
  UPDATE package_invitations SET expires_at = MIN(expires_at, unixepoch()) WHERE member_id = NEW.member_id AND claimed_at IS NULL AND NEW.previous_active = 1 AND NEW.new_active = 0;
END;

CREATE TRIGGER package_member_changes_no_update BEFORE UPDATE ON package_member_changes BEGIN SELECT RAISE(ABORT, 'member history is immutable'); END;
CREATE TRIGGER package_member_changes_no_delete BEFORE DELETE ON package_member_changes BEGIN SELECT RAISE(ABORT, 'member history is immutable'); END;
