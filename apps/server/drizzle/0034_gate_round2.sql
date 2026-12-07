-- The second security gate's fixes. person_change: the admins' log of changes to people. reading.hidden_takeaway: a
-- takeaway kept aside while its person is a kid. session.legacy_cookie: only sessions made before the __Host- cookie may
-- come under an old cookie name (every session that exists now). The backfill of 0033 counted only people with a passkey
-- as having enrolled; anyone who ever acted as themselves (a session, words they wrote, takeaways, themes they picked,
-- shares, imports, devices, Inbox decisions, saved filters, home networks; not a first visit, which people an admin
-- added or imported have too) or is a kid now (whose passkeys becoming a kid removed) counts too, so no admin invite
-- enrols a passkey as them.
CREATE TABLE `person_change` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text,
	`name` text NOT NULL,
	`change` text NOT NULL,
	`by_id` text,
	`at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`by_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `reading` ADD `hidden_takeaway` text;--> statement-breakpoint
ALTER TABLE `session` ADD `legacy_cookie` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `session` SET `legacy_cookie` = 1;--> statement-breakpoint
UPDATE `reading` SET `hidden_takeaway` = `takeaway`, `takeaway` = NULL WHERE `takeaway` IS NOT NULL AND `person_id` IN (SELECT `id` FROM `person` WHERE `role` = 'kid');--> statement-breakpoint
UPDATE `person` SET `passkey_enrolled` = 1 WHERE `role` = 'kid'
  OR EXISTS (SELECT 1 FROM `session` WHERE `session`.`person_id` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `sentence` WHERE `sentence`.`written_by` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `theme` WHERE `theme`.`picked_by` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `share` WHERE `share`.`person_id` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `share_token` WHERE `share_token`.`person_id` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `reading` WHERE `reading`.`person_id` = `person`.`id` AND (`reading`.`takeaway` IS NOT NULL OR `reading`.`hidden_takeaway` IS NOT NULL))
  OR EXISTS (SELECT 1 FROM `book_import` WHERE `book_import`.`imported_by` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `push_subscription` WHERE `push_subscription`.`person_id` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `inbox_decision` WHERE `inbox_decision`.`person_id` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `ai_run` WHERE `ai_run`.`takeaways_of` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `saved_filter` WHERE `saved_filter`.`person_id` = `person`.`id`)
  OR EXISTS (SELECT 1 FROM `home_network` WHERE `home_network`.`added_by` = `person`.`id`);
