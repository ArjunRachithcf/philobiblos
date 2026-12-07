-- The third and fourth security gates' fixes: people notices kept across a restart (pending_notice), an idea's name
-- unique with name_dup (0, or what keeps apart a name another person's hidden idea holds; the name itself stays as
-- people see it), merge and rename log rows of a private idea seen only by their maker (private_to, removed with
-- them), and the people log's kinds (rows of 0034's log get theirs from their wording; a combined change of role and
-- name files as 'role', the weightier).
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
-- idea's name was UNIQUE in its CREATE TABLE (0000), which no ALTER drops: the table is made again. The migrator runs in
-- one transaction with foreign keys on, where PRAGMA foreign_keys does nothing; deferred, the rows that point at idea
-- are checked at the commit. The rows go back in after the new table has the old name, so each one pointing at an
-- idea finds it again (a renamed copy would not count).
PRAGMA defer_foreign_keys = ON;--> statement-breakpoint
CREATE TABLE `__idea_rows` AS SELECT `id`, `name`, `merged_into` FROM `idea`;--> statement-breakpoint
DROP TABLE `idea`;--> statement-breakpoint
CREATE TABLE `idea` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`merged_into` text REFERENCES idea(id),
	`name_dup` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
INSERT INTO `idea`(`id`, `name`, `merged_into`, `name_dup`) SELECT `id`, `name`, `merged_into`, 0 FROM `__idea_rows`;--> statement-breakpoint
DROP TABLE `__idea_rows`;--> statement-breakpoint
CREATE UNIQUE INDEX `idea_name_dup` ON `idea` (`name`,`name_dup`);--> statement-breakpoint
ALTER TABLE `idea_merge` ADD `private_to` text REFERENCES person(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `idea_rename` ADD `private_to` text REFERENCES person(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `person_change` ADD `kind` text DEFAULT 'other' NOT NULL;;--> statement-breakpoint
UPDATE `person_change` SET `kind` = CASE
  WHEN `change` LIKE 'added as %' THEN 'added' WHEN `change` LIKE 'approved as %' THEN 'approved'
  WHEN `change` = 'declined' THEN 'declined' WHEN `change` = 'removed' THEN 'removed'
  WHEN `change` LIKE 'recovery %' THEN 'recovery' WHEN `change` LIKE 'role %' THEN 'role'
  WHEN `change` LIKE 'name %' THEN 'name' WHEN `change` LIKE 'handle %' THEN 'handle' ELSE 'other' END;
