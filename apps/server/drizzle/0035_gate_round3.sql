-- The third security gate's fixes: people notices kept across a restart (pending_notice), merge and rename log rows of
-- a private idea seen only by their maker (private_to, removed with them), and the people log's kinds (rows of 0034's
-- log get theirs from their wording; a combined change of role and name files as 'role', the weightier).
CREATE TABLE `pending_notice` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text,
	`endpoint` text,
	`p256dh` text,
	`auth` text,
	`at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `idea_merge` ADD `private_to` text REFERENCES person(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `idea_rename` ADD `private_to` text REFERENCES person(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `person_change` ADD `kind` text DEFAULT 'other' NOT NULL;;--> statement-breakpoint
UPDATE `person_change` SET `kind` = CASE
  WHEN `change` LIKE 'added as %' THEN 'added' WHEN `change` LIKE 'approved as %' THEN 'approved'
  WHEN `change` = 'declined' THEN 'declined' WHEN `change` = 'removed' THEN 'removed'
  WHEN `change` LIKE 'recovery %' THEN 'recovery' WHEN `change` LIKE 'role %' THEN 'role'
  WHEN `change` LIKE 'name %' THEN 'name' WHEN `change` LIKE 'handle %' THEN 'handle' ELSE 'other' END;
