-- AI runs' input hashes keyed (philobiblos#89, ai/run.ts inputKey): a run's input_hash is now an HMAC keyed from the
-- sealing key. The rows before it hold the plain SHA-256 of their whole prompt, which a copy of the database could check a
-- guessed free sentence or takeaway against, even after it was removed; they keep their spend and output, and lose only
-- their cache hits (no HMAC in hex is this value).
UPDATE `ai_run` SET `input_hash` = 'before-hmac';
