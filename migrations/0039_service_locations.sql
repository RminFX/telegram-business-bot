ALTER TABLE services ADD COLUMN center_enabled INTEGER NOT NULL DEFAULT 1 CHECK (center_enabled IN (0, 1));
