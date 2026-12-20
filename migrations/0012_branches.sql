CREATE TABLE branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  address TEXT NOT NULL DEFAULT '',
  map_url TEXT NOT NULL DEFAULT '',
  working_hours TEXT NOT NULL DEFAULT '',
  payment TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

ALTER TABLE customer_sessions ADD COLUMN branch_id INTEGER REFERENCES branches(id);
ALTER TABLE requests ADD COLUMN branch_id INTEGER REFERENCES branches(id);
ALTER TABLE requests ADD COLUMN branch_name TEXT;
ALTER TABLE requests ADD COLUMN branch_payment TEXT;
