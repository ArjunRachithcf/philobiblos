-- Imports and book data (philobiblos#34 slice 6, ADR 0011): a person's import (a Goodreads, StoryGraph or plain CSV, or
-- pasted ISBNs and titles), the books it named and the rows that wait for Open Library or for its importer; an import's
-- proposals marked as its own (they never count until confirmed); and the admins' switch for Open Library, on as before.
CREATE TABLE `book_import` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`imported_by` text NOT NULL,
	`format` text NOT NULL,
	`owned` integer DEFAULT 0 NOT NULL,
	`state` text NOT NULL,
	`summary_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`imported_by`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "book_import_format" CHECK("book_import"."format" IN ('goodreads','storygraph','generic','pasted')),
	CONSTRAINT "book_import_state" CHECK("book_import"."state" IN ('resolving','done'))
);
--> statement-breakpoint
CREATE INDEX `book_import_by` ON `book_import` (`imported_by`,`created_at`);--> statement-breakpoint
CREATE TABLE `import_book` (
	`import_id` text NOT NULL,
	`book_id` text NOT NULL,
	`added` integer DEFAULT 0 NOT NULL,
	`proposed` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`import_id`, `book_id`),
	FOREIGN KEY (`import_id`) REFERENCES `book_import`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `book`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `import_row` (
	`import_id` text NOT NULL,
	`idx` integer NOT NULL,
	`title` text,
	`author` text,
	`isbn13` text,
	`status` text NOT NULL,
	`finished_at` text,
	`owned` integer DEFAULT 0 NOT NULL,
	`state` text NOT NULL,
	PRIMARY KEY(`import_id`, `idx`),
	FOREIGN KEY (`import_id`) REFERENCES `book_import`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "import_row_status" CHECK("import_row"."status" IN ('to_read','reading','read','abandoned')),
	CONSTRAINT "import_row_state" CHECK("import_row"."state" IN ('pending','unmatched'))
);
--> statement-breakpoint
ALTER TABLE `book_idea` ADD `import_id` text REFERENCES book_import(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `household_settings` ADD `open_library` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `idea_proposal` ADD `import_id` text REFERENCES book_import(id) ON DELETE SET NULL;