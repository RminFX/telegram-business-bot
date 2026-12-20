ALTER TABLE services ADD COLUMN home_price INTEGER CHECK (home_price IS NULL OR (home_price >= 0 AND home_price <= 1000000000000));
