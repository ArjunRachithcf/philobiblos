-- Free sentences (philobiblos#34 slice 7, ADR 0011): what a person feels and wants to read about, private to them (a
-- kid's under 13 to the household's adults), and what reading one proposed (themes, titles), counted nowhere until tapped.
CREATE TABLE `sentence` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`written_by` text,
	`text` text NOT NULL,
	`created_at` text NOT NULL,
	`proposed_at` text,
	`proposed_by` text,
	`run_id` text,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`written_by`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`run_id`) REFERENCES `ai_run`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "sentence_proposed_by" CHECK("sentence"."proposed_by" IS NULL OR "sentence"."proposed_by" IN ('ai','match'))
);
--> statement-breakpoint
CREATE INDEX `sentence_person` ON `sentence` (`person_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `sentence_proposal` (
	`id` text PRIMARY KEY NOT NULL,
	`sentence_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`author` text,
	`why` text,
	`state` text DEFAULT 'proposed' NOT NULL,
	`decided_at` text,
	FOREIGN KEY (`sentence_id`) REFERENCES `sentence`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sentence_proposal_kind" CHECK("sentence_proposal"."kind" IN ('theme','title')),
	CONSTRAINT "sentence_proposal_state" CHECK("sentence_proposal"."state" IN ('proposed','taken','dismissed'))
);
--> statement-breakpoint
CREATE INDEX `sentence_proposal_sentence` ON `sentence_proposal` (`sentence_id`);