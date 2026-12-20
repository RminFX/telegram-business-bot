CREATE TABLE branch_staff (
  chat_id TEXT NOT NULL,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (chat_id, branch_id)
);
