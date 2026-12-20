ALTER TABLE setup_drafts ADD COLUMN branch_name TEXT CHECK (branch_name IS NULL OR length(branch_name) BETWEEN 1 AND 100);
ALTER TABLE setup_drafts ADD COLUMN service_name TEXT CHECK (service_name IS NULL OR length(service_name) BETWEEN 1 AND 100);
ALTER TABLE setup_drafts ADD COLUMN service_duration INTEGER CHECK (service_duration IS NULL OR service_duration BETWEEN 1 AND 1440);
ALTER TABLE setup_drafts ADD COLUMN service_price INTEGER CHECK (service_price IS NULL OR service_price BETWEEN 0 AND 1000000000000);
