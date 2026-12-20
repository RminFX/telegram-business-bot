CREATE TABLE package_invitations (
  member_id INTEGER PRIMARY KEY REFERENCES package_members(id),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER,
  claimed_by TEXT,
  CHECK ((claimed_at IS NULL AND claimed_by IS NULL) OR (claimed_at IS NOT NULL AND claimed_by IS NOT NULL))
);

CREATE TRIGGER package_invitation_claim_validate BEFORE UPDATE ON package_invitations
WHEN OLD.claimed_at IS NOT NULL OR (NEW.claimed_at IS NOT NULL AND (
  NEW.token_hash != OLD.token_hash OR NEW.member_id != OLD.member_id OR NEW.created_at != OLD.created_at OR NEW.expires_at != OLD.expires_at OR
  NOT EXISTS (SELECT 1 FROM package_members m JOIN purchased_packages p ON p.id = m.package_id WHERE m.id = OLD.member_id AND m.active = 1 AND m.chat_id IS NULL AND p.status = 'active' AND p.expires_at > NEW.claimed_at AND OLD.expires_at > NEW.claimed_at) OR
  EXISTS (SELECT 1 FROM package_members m JOIN package_members existing ON existing.package_id = m.package_id AND existing.active = 1 AND existing.chat_id = NEW.claimed_by WHERE m.id = OLD.member_id)
))
BEGIN
  SELECT RAISE(ABORT, 'invitation unavailable');
END;

CREATE TRIGGER package_invitation_claim AFTER UPDATE ON package_invitations
WHEN OLD.claimed_at IS NULL AND NEW.claimed_at IS NOT NULL
BEGIN
  UPDATE package_members SET chat_id = NEW.claimed_by WHERE id = NEW.member_id AND chat_id IS NULL AND active = 1;
  INSERT INTO notification_outbox (chat_id, text)
  SELECT p.buyer_chat_id, 'حساب تلگرام عضو «' || m.display_name || '» به پکیج «' || p.product_name || '» متصل شد.'
  FROM package_members m JOIN purchased_packages p ON p.id = m.package_id WHERE m.id = NEW.member_id;
END;

CREATE TRIGGER package_invitation_no_delete BEFORE DELETE ON package_invitations
BEGIN
  SELECT RAISE(ABORT, 'invitation history is immutable');
END;
