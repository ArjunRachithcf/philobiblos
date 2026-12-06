-- The mail-domain rule under HomersLab (philobiblos#34 slice 4b, ADR 0011): the household's domain; whoever the edge
-- sends with a verified address there (X-HomersLab-Email) is let in at once as an adult. NULL: no rule.
ALTER TABLE `household_settings` ADD `edge_mail_domain` text;