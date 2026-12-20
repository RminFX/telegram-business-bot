CREATE TABLE gift_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code_hash TEXT NOT NULL UNIQUE,
  service_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  redeemed_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'cancelled')),
  CHECK ((status = 'redeemed' AND redeemed_at IS NOT NULL) OR (status != 'redeemed' AND redeemed_at IS NULL))
);

CREATE TRIGGER gift_card_no_delete BEFORE DELETE ON gift_cards
BEGIN
  SELECT RAISE(ABORT, 'gift card cannot be deleted');
END;
