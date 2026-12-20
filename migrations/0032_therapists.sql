CREATE TABLE therapists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  branch_ids TEXT CHECK (branch_ids IS NULL OR (json_valid(branch_ids) AND json_type(branch_ids) = 'array' AND json_array_length(branch_ids) > 0)),
  service_ids TEXT CHECK (service_ids IS NULL OR (json_valid(service_ids) AND json_type(service_ids) = 'array' AND json_array_length(service_ids) > 0))
);

ALTER TABLE customer_sessions ADD COLUMN therapist_id INTEGER REFERENCES therapists(id);
ALTER TABLE requests ADD COLUMN therapist_id INTEGER REFERENCES therapists(id);
ALTER TABLE requests ADD COLUMN therapist_name TEXT;
