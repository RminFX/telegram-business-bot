ALTER TABLE services ADD COLUMN branch_ids TEXT CHECK (branch_ids IS NULL OR (json_valid(branch_ids) AND json_type(branch_ids) = 'array' AND json_array_length(branch_ids) > 0));
