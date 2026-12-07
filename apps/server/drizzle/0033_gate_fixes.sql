-- The first security gate's fixes. person.passkey_enrolled: 1 once a person enrolled a passkey, ever, kept when they
-- become a kid (which removes their passkeys), so an admin's invite (a first passkey only) is refused for them for good;
-- everyone with a passkey now has. idea_rename: renames of the shared vocabulary, logged as merges are.
CREATE TABLE `idea_rename` (
	`id` text PRIMARY KEY NOT NULL,
	`idea_id` text NOT NULL,
	`from_name` text NOT NULL,
	`to_name` text NOT NULL,
	`renamed_by` text,
	`renamed_at` text NOT NULL,
	FOREIGN KEY (`idea_id`) REFERENCES `idea`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`renamed_by`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `person` ADD `passkey_enrolled` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `person` SET `passkey_enrolled` = 1 WHERE EXISTS (SELECT 1 FROM `passkey` WHERE `passkey`.`person_id` = `person`.`id`);
