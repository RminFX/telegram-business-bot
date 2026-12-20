ALTER TABLE purchased_packages ADD COLUMN issue_key TEXT;
CREATE UNIQUE INDEX purchased_packages_issue_key ON purchased_packages(issue_key) WHERE issue_key IS NOT NULL;

CREATE TRIGGER package_add_buyer AFTER INSERT ON purchased_packages
BEGIN
  INSERT INTO package_members (package_id, display_name, chat_id) VALUES (NEW.id, 'خریدار', NEW.buyer_chat_id);
END;
