-- The mail-domain rule under HomersLab (philobiblos#34 slice 4b, ADR 0011): the household's domain; whoever the edge
-- sends with a verified address there (X-HomersLab-Email) is let in at once as an adult. NULL: no rule. And whom an
-- admin declined (an HMAC of the Homeward id), whom the rule skips until an admin approves them.
CREATE TABLE `declined_person` (
	`mac` text PRIMARY KEY NOT NULL,
	`declined_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `household_settings` ADD `edge_mail_domain` text;