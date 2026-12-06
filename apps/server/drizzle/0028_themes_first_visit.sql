-- Starter themes and the first visit (philobiblos#34 slice 5, ADR 0011): a person's picked or typed themes, private to
-- them (a kid's to the household's adults) and never in the shared idea vocabulary, the ones they picked themselves
-- hidden while they are a kid; and when a person finished or skipped their first visit. Every member here before it has
-- had theirs; someone still waiting gets it once approved, like every later arrival.
CREATE TABLE `theme` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`key` text NOT NULL,
	`starter` text,
	`name` text,
	`picked_by` text,
	`picked_at` text NOT NULL,
	`hidden` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`picked_by`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "theme_starter_or_name" CHECK(("theme"."starter" IS NULL) <> ("theme"."name" IS NULL)),
	CONSTRAINT "theme_hidden" CHECK("theme"."hidden" IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `theme_person_key` ON `theme` (`person_id`,`key`,`hidden`);--> statement-breakpoint
ALTER TABLE `person` ADD `first_visit_at` text;--> statement-breakpoint
UPDATE `person` SET `first_visit_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `state` = 'active';
