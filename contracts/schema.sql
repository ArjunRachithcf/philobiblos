-- Philobiblos database schema v8 (SQLite). Source of truth: the migrations must build exactly this (apps/server/test).
-- Conventions: ids are text (ULID), timestamps ISO-8601 UTC text, money in hundredths of the household's currency (household_settings.currency), as integers.

PRAGMA foreign_keys = ON;

-- People ---------------------------------------------------------------
CREATE TABLE person (
  id            TEXT PRIMARY KEY NOT NULL,
  external_id   TEXT UNIQUE,              -- HomersLab person id when PHILOBIBLOS_MODE=homerslab
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','adult','kid')),
  birth_year    INTEGER,                  -- kids: drives age band
  settings_json TEXT NOT NULL DEFAULT '{}', -- per-person: mix, unread_limit, counterpoints, takeaways, takeaways_to_claude (default off), fiction, weights
  handle        TEXT,                     -- short lower-case name for the backlog's for:/by: (e.g. 'alex'); unique
  -- ADR 0011, philobiblos#34 slice 1: waiting for an admin's approval, or a member. A waiting person is an adult
  -- without a handle (given at approval), counts nowhere and sees nothing.
  state         TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('waiting','active') AND (state = 'active' OR (role = 'adult' AND handle IS NULL))),
  ceiling       TEXT CHECK (ceiling IN ('admin','adult','kid')), -- HomersLab: the Homeward role sent last; the Philobiblos role is never above it
  arrived_at    TEXT,                     -- when they first came
  seen_at       TEXT,                     -- HomersLab: when the edge last sent them (to the hour); `join` pushes stop for an admin it no longer sends
  admitted_link TEXT,                     -- slice 3: the join link whose rules let them in (kept after it goes)
  admitted_by   TEXT,                     -- slice 3: the admin who made that link (kept after they go)
  admitted_domain TEXT,                   -- slice 4a: the mail domain that matched (never the address)
  first_visit_at TEXT,                    -- slice 5: when they finished or skipped their first visit; NULL: it opens for them
  passkey_enrolled INTEGER NOT NULL DEFAULT 0 -- 1 once they enrolled a passkey, ever (kept when they become a kid): an admin's invite is refused for them
);
CREATE UNIQUE INDEX person_handle ON person(handle);

-- Sign-in (standalone; ADR 0010) ---------------------------------------
CREATE TABLE passkey (                     -- WebAuthn credentials; user verification required at enrolment and sign-in
  id              TEXT PRIMARY KEY NOT NULL, -- credential id (base64url)
  person_id       TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  public_key      BLOB NOT NULL,
  counter         INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT NOT NULL DEFAULT '[]',
  backed_up       INTEGER NOT NULL DEFAULT 0,
  label           TEXT NOT NULL,           -- e.g. 'Laptop'
  created_at      TEXT NOT NULL,
  last_used_at    TEXT,
  invited_by      TEXT REFERENCES person(id) ON DELETE SET NULL -- whose invite made it (null: the setup link, or the person's own)
);

CREATE TABLE session (                     -- a signed-in browser; the cookie holds a random value, this table its hash
  id           TEXT PRIMARY KEY NOT NULL,  -- SHA-256 of the cookie value
  person_id    TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at   TEXT NOT NULL,              -- absolute end; idle sessions end earlier (see ADR 0010)
  passkey_id   TEXT REFERENCES passkey(id) ON DELETE CASCADE, -- the passkey that signed in: removing it ends the session
  legacy_cookie INTEGER NOT NULL DEFAULT 0 -- 1: made before __Host-philobiblos_session, may come under an old name
);

CREATE TABLE invite (                      -- one-time link to enrol a passkey (ADR 0010)
  id          TEXT PRIMARY KEY NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('setup','admin','self','recovery')), -- the first admin's; an admin's invite;
                                           -- your own for another device; `philobiblos recover`'s
  person_id   TEXT REFERENCES person(id) ON DELETE CASCADE, -- null for 'setup' (the admin is created when it is used)
  token_hash  TEXT NOT NULL UNIQUE,        -- SHA-256 of the link's token; the token itself is never stored
  created_by  TEXT REFERENCES person(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT
);

-- Joining with a link (standalone; ADR 0011, philobiblos#34 slice 2) ----
CREATE TABLE home_network (                -- the household's networks: a join link opens only from one; none listed, no link
  cidr      TEXT PRIMARY KEY NOT NULL,     -- normalised CIDR, e.g. 192.0.2.0/24
  added_by  TEXT REFERENCES person(id) ON DELETE SET NULL,
  added_at  TEXT NOT NULL
);

CREATE TABLE join_link (                   -- a household join link; its waiting people are declined when it is revoked
  id          TEXT PRIMARY KEY NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,        -- SHA-256 of the link's token (in its #fragment); the token is never stored
  created_by  TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, -- an admin; their links go when they stop being one
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  max_uses    INTEGER NOT NULL DEFAULT 5,
  uses        INTEGER NOT NULL DEFAULT 0,  -- counted at a passkey's enrolment, in the same transaction
  -- its rules (slice 3), which only narrow the household's
  automatic          INTEGER NOT NULL DEFAULT 0, -- 1: whoever matches every rule is let in at once, as an adult (never an admin)
  refuse_non_matches INTEGER NOT NULL DEFAULT 0, -- 1: whoever does not match is refused instead of waiting
  networks_json      TEXT,                 -- JSON array of CIDRs inside the household's networks; NULL: all of them
  mail_domain        TEXT,                 -- slice 4a: an address at this domain, verified by a code; NULL: no mail rule
  CHECK (max_uses BETWEEN 1 AND 10 AND uses BETWEEN 0 AND max_uses)
);

CREATE TABLE join_request (                -- a waiting person's request: what the admin who decides sees
  person_id         TEXT PRIMARY KEY NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  join_link_id      TEXT REFERENCES join_link(id) ON DELETE SET NULL,
  from_home_network INTEGER NOT NULL,
  matches_rules     INTEGER,               -- whether they matched the link's own rules (slice 3); NULL: it has none
  verified_address  TEXT                   -- slice 4a: the address a code verified; gone with the request
);

CREATE TABLE join_code (                   -- slice 4a: a code asked for on a join page, before the passkey (at most 30 minutes)
  id            TEXT PRIMARY KEY NOT NULL,
  request_hash  TEXT NOT NULL UNIQUE,      -- SHA-256 of the request token only that page holds
  join_link_id  TEXT REFERENCES join_link(id) ON DELETE CASCADE, -- NULL: a link that does not open (no mail went out)
  address       TEXT,                      -- the address being verified; NULL when no mail went out
  mac           BLOB,                      -- HMAC of the code (key from the sealing key, HKDF info "join-code"); NULL: no live code
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,             -- the code's 10 minutes
  tries         INTEGER NOT NULL DEFAULT 0,
  verified_at   TEXT,
  CHECK (tries BETWEEN 0 AND 5)
);
CREATE INDEX join_code_address ON join_code(address);

CREATE TABLE join_code_sent (              -- slice 4a: the codes sent in the last day, for the send limits
  id            INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  sent_at       TEXT NOT NULL,
  join_link_id  TEXT NOT NULL,             -- a plain id: the count outlives the link for its day
  address_mac   TEXT NOT NULL              -- an HMAC of the address (the same key), never the address
);
CREATE INDEX join_code_sent_at ON join_code_sent(sent_at);

CREATE TABLE declined_person (           -- HomersLab, slice 4b: whom an admin declined; the mail-domain rule skips them until an admin approves them
  mac         TEXT PRIMARY KEY NOT NULL,  -- HMAC-SHA-256 of the Homeward id, key HKDF(sealing key, 'declined-person'); never the id
  declined_at TEXT NOT NULL
);

CREATE TABLE household_settings (
  id                INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  budget_min_c      INTEGER NOT NULL DEFAULT 10000,
  budget_max_c      INTEGER NOT NULL DEFAULT 15000,
  adult_picks       INTEGER NOT NULL DEFAULT 2,
  new_authors_only  INTEGER NOT NULL DEFAULT 1,
  ai_provider       TEXT NOT NULL DEFAULT 'ollama' CHECK (ai_provider IN ('claude','ollama','none')),
  ai_jobs_json      TEXT NOT NULL DEFAULT '{"read":true,"link":true,"suggest":true,"explain":true,"wildcards":true}',
  cycle_day         INTEGER NOT NULL DEFAULT 1,
  cycle_time        TEXT NOT NULL DEFAULT '20:17',
  timezone          TEXT NOT NULL DEFAULT 'Europe/Zurich',  -- the household's one zone; the row is made at the first start with PHILOBIBLOS_TZ, never read after
  ai_models_json    TEXT NOT NULL DEFAULT '{}',  -- the AI's models (Ollama's text and vision model, Claude's); the Claude key is sealed, never here
  ai_leaves_accepted TEXT,                      -- JSON: the lines of what leaves with Claude an admin accepted; Claude runs only while they cover it
  ai_daily_tokens   INTEGER NOT NULL DEFAULT 200000, -- the household's Claude allowance: tokens in any 24 hours, every run together
  currency          TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')), -- ISO 4217, the household's one currency; null until chosen (PHILOBIBLOS_CURRENCY at the first start, or Settings)
  unknown_price_c   INTEGER NOT NULL DEFAULT 2500 CHECK (unknown_price_c BETWEEN 0 AND 1000000000000), -- what a price nobody knows counts as (ADR 0008), in hundredths of the currency
  price_high_c      INTEGER,                    -- the household's own price limits (philobiblos#40), hundredths: above high a book is dear,
  price_max_c       INTEGER,                    -- above max an adult's candidate is left out; both null = they follow the unknown price
  open_library      INTEGER NOT NULL DEFAULT 1, -- 1: book data from Open Library (ISBNs and titles leave); 0: matching is local only (philobiblos#34 slice 6)
  edge_mail_domain  TEXT,                       -- HomersLab's mail-domain rule (slice 4b): a verified address there (X-HomersLab-Email) is an adult at once; NULL: none
  CHECK ((price_high_c IS NULL AND price_max_c IS NULL) OR (price_high_c IS NOT NULL AND price_max_c IS NOT NULL AND price_high_c BETWEEN 1 AND price_max_c AND price_max_c <= 1000000000000))
);

CREATE TABLE month_override (             -- "just this month" budget changes
  month       TEXT PRIMARY KEY NOT NULL,             -- 'YYYY-MM'
  budget_min_c INTEGER, budget_max_c INTEGER, note TEXT
);

-- Books ------------------------------------------------------------------
CREATE TABLE book (
  id           TEXT PRIMARY KEY NOT NULL,
  title        TEXT NOT NULL,
  subtitle     TEXT,
  authors_json TEXT NOT NULL DEFAULT '[]',
  isbn13       TEXT UNIQUE,
  language     TEXT DEFAULT 'en',
  audience     TEXT NOT NULL CHECK (audience IN ('adult','kids')),
  is_fiction   INTEGER NOT NULL DEFAULT 0,
  age_band     TEXT CHECK (age_band IN ('0-2','3-5','6-8','9-12')),
  cover_path   TEXT,                       -- cached locally under /data/covers
  norm_key     TEXT NOT NULL,              -- normalised title+first author for matching
  created_at   TEXT NOT NULL
);
CREATE INDEX book_norm ON book(norm_key);

CREATE TABLE book_offer (                  -- price estimates and retailer ids
  book_id     TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  source      TEXT NOT NULL,               -- a connector's id (its price lookup) | 'seed' | 'quote' | 'invoice' | 'manual'
  external_id TEXT,                        -- e.g. A0000000000
  price_c     INTEGER,
  availability TEXT,                       -- raw text, informational only
  seen_at     TEXT NOT NULL,
  PRIMARY KEY (book_id, source)
);

CREATE TABLE book_meta (                   -- Open Library's facts about a book; looked up once, refreshed by hand
  book_id       TEXT PRIMARY KEY NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  source        TEXT NOT NULL,             -- 'openlibrary'
  external_id   TEXT,                      -- e.g. /works/OL0000000W
  description   TEXT,                      -- at most 2000 characters
  subjects_json TEXT NOT NULL DEFAULT '[]',
  cover_id      TEXT,                      -- the source's cover id; the image is fetched, re-encoded and kept as book.cover_path
  status        TEXT NOT NULL CHECK (status IN ('found','not_found')),
  fetched_at    TEXT NOT NULL
);

CREATE TABLE copy (                        -- the household owns it
  id         TEXT PRIMARY KEY NOT NULL,
  book_id    TEXT NOT NULL REFERENCES book(id),
  source     TEXT NOT NULL CHECK (source IN ('order','invoice','manual','seed')),
  order_id   TEXT REFERENCES "order"(id),
  price_c    INTEGER,
  acquired_at TEXT NOT NULL
);

CREATE TABLE reading (                     -- one person's relationship with a book
  person_id  TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  book_id    TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('to_read','reading','read','abandoned')),
  feedback   TEXT CHECK (feedback IN ('loved','meh','not_yet')), -- kids
  takeaway   TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  hidden_takeaway TEXT,                     -- kept aside while the person is a kid; theirs again as an adult
  PRIMARY KEY (person_id, book_id)
);

-- Knowledge --------------------------------------------------------------
CREATE TABLE idea (
  id        TEXT PRIMARY KEY NOT NULL,
  name      TEXT NOT NULL,              -- as people see it, never marked
  merged_into TEXT REFERENCES idea(id),
  name_dup  INTEGER NOT NULL DEFAULT 0  -- 0, or what keeps apart a name another person's hidden idea holds (round 4)
);
CREATE UNIQUE INDEX idea_name_dup ON idea (name, name_dup);

CREATE TABLE book_idea (
  book_id    TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  idea_id    TEXT NOT NULL REFERENCES idea(id),
  layer      TEXT NOT NULL CHECK (layer IN ('intro','core','deep','counterpoint')),
  confidence REAL NOT NULL,
  state      TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','confirmed','rejected')),
  ai_run_id  TEXT REFERENCES ai_run(id),
  reviewed_by TEXT REFERENCES person(id) ON DELETE SET NULL, -- who confirmed or rejected it; only a person does
  reviewed_at TEXT,
  private_to TEXT REFERENCES person(id) ON DELETE CASCADE, -- written from this person's takeaways: theirs alone (philobiblos#3)
  import_id  TEXT REFERENCES book_import(id) ON DELETE SET NULL, -- proposed from an import's book data (private_to: its importer); counts only once confirmed
  PRIMARY KEY (book_id, idea_id)
);

CREATE TABLE idea_proposal (              -- a new idea the AI proposed for a book: a name only, no idea row until a person confirms it
  id          TEXT PRIMARY KEY NOT NULL,
  book_id     TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  layer       TEXT NOT NULL CHECK (layer IN ('intro','core','deep','counterpoint')),
  confidence  REAL NOT NULL,
  state       TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','confirmed','rejected')),
  ai_run_id   TEXT REFERENCES ai_run(id),
  idea_id     TEXT REFERENCES idea(id),     -- the idea it became once confirmed
  reviewed_by TEXT REFERENCES person(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  private_to  TEXT REFERENCES person(id) ON DELETE CASCADE,
  import_id   TEXT REFERENCES book_import(id) ON DELETE SET NULL -- proposed from an import's book data, as in book_idea
);
CREATE UNIQUE INDEX idea_proposal_book_name ON idea_proposal (book_id, name);

CREATE TABLE idea_merge (                  -- who merged which idea into which, and when; an admin can undo it
  id             TEXT PRIMARY KEY NOT NULL,
  idea_id        TEXT NOT NULL REFERENCES idea(id),
  into_id        TEXT NOT NULL REFERENCES idea(id),
  repointed_json TEXT NOT NULL DEFAULT '[]', -- ideas that pointed at idea_id and were re-pointed at into_id
  merged_by      TEXT REFERENCES person(id) ON DELETE SET NULL,
  merged_at      TEXT NOT NULL,
  undone_by      TEXT REFERENCES person(id) ON DELETE SET NULL,
  undone_at      TEXT,
  private_to     TEXT REFERENCES person(id) ON DELETE CASCADE -- made while the idea was only private rows': its maker's alone
);

CREATE TABLE person_change (               -- who was added, approved, renamed, re-roled or removed, by whom, when
  id         TEXT PRIMARY KEY NOT NULL,
  person_id  TEXT REFERENCES person(id) ON DELETE SET NULL,
  name       TEXT NOT NULL,                -- copied: the row outlives the person
  change     TEXT NOT NULL,
  by_id      TEXT REFERENCES person(id) ON DELETE SET NULL,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'other' -- added, approved, declined, role, name, handle, removed, recovery
);

CREATE TABLE pending_notice (              -- people notices past the hourly limit, kept across a restart (round 3)
  id         TEXT PRIMARY KEY NOT NULL,     -- p:<person id> to tell, or d:<device id> of a device the change ends
  person_id  TEXT REFERENCES person(id) ON DELETE CASCADE,
  endpoint   TEXT,                          -- a device's, copied: its own row goes with the change
  p256dh     TEXT,
  auth       TEXT,
  at         TEXT NOT NULL
);

CREATE TABLE idea_rename (                 -- who renamed which idea of the shared vocabulary, from what to what, and when
  id          TEXT PRIMARY KEY NOT NULL,
  idea_id     TEXT NOT NULL REFERENCES idea(id),
  from_name   TEXT NOT NULL,
  to_name     TEXT NOT NULL,
  renamed_by  TEXT REFERENCES person(id) ON DELETE SET NULL,
  renamed_at  TEXT NOT NULL,
  private_to  TEXT REFERENCES person(id) ON DELETE CASCADE -- made while the idea was only private rows': its maker's alone
);

CREATE TABLE book_link (                   -- candidate builds on a book (the "↳" links), with a reason
  from_book  TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  to_book    TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  confidence REAL NOT NULL,
  state      TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','confirmed','rejected')),
  ai_run_id  TEXT REFERENCES ai_run(id),
  reviewed_by TEXT REFERENCES person(id) ON DELETE SET NULL, -- who confirmed or rejected it; only a person does
  reviewed_at TEXT,
  private_to TEXT REFERENCES person(id) ON DELETE CASCADE, -- written from this person's takeaways: theirs alone (philobiblos#3)
  PRIMARY KEY (from_book, to_book)
);

CREATE TABLE redundancy (                  -- c repeats r (e.g. a summary of a book already read)
  book_id TEXT NOT NULL REFERENCES book(id), repeats_book TEXT NOT NULL REFERENCES book(id),
  reason TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'proposed', PRIMARY KEY (book_id, repeats_book)
);

CREATE TABLE theme (                       -- a person's picked or typed theme (ADR 0011, philobiblos#34 slice 5): private to its owner
  id         TEXT PRIMARY KEY NOT NULL,      -- (a kid's to the household's adults); never in the shared vocabulary (idea)
  person_id  TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,                  -- 's:<starter key>' or 't:<the typed name, case-folded>': one of each a person
  starter    TEXT,                           -- the starter list's key (locales/themes/); NULL: typed
  name       TEXT,                           -- typed: its name; NULL: a starter theme, named in the household's language
  picked_by  TEXT REFERENCES person(id) ON DELETE SET NULL, -- who picked it: the person, or an adult for a kid
  picked_at  TEXT NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0,     -- 1: one they picked themselves, hidden while they are a kid; back when an adult again
  CHECK ((starter IS NULL) <> (name IS NULL)),
  CHECK (hidden IN (0, 1))
);
CREATE UNIQUE INDEX theme_person_key ON theme(person_id, key, hidden);

CREATE TABLE book_import (                 -- an import of one person's books (ADR 0011, philobiblos#34 slice 6): its importer's own
  id           TEXT PRIMARY KEY NOT NULL,
  person_id    TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, -- whose books: the importer, or a kid an adult imported for
  imported_by  TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  format       TEXT NOT NULL CHECK (format IN ('goodreads','storygraph','generic','pasted')),
  owned        INTEGER NOT NULL DEFAULT 0,      -- 1: "I own these" was ticked
  state        TEXT NOT NULL CHECK (state IN ('resolving','done')), -- resolving: Open Library is still asked about it
  summary_json TEXT NOT NULL DEFAULT '{}',      -- rows and skipped rows (numbers and Philobiblos's reasons; never the file's text)
  created_at   TEXT NOT NULL
);
CREATE INDEX book_import_by ON book_import(imported_by, created_at);

CREATE TABLE import_book (                 -- the books an import named
  import_id TEXT NOT NULL REFERENCES book_import(id) ON DELETE CASCADE,
  book_id   TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  added     INTEGER NOT NULL DEFAULT 0,      -- 1: the import added it to the household
  proposed  INTEGER NOT NULL DEFAULT 0,      -- 1: its book data was read for proposals (or there is none to read)
  PRIMARY KEY (import_id, book_id)
);

CREATE TABLE import_row (                  -- an import's row that names no book yet: waiting for Open Library, or for its importer (Inbox)
  import_id   TEXT NOT NULL REFERENCES book_import(id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,              -- its row in the file
  title       TEXT,
  author      TEXT,
  isbn13      TEXT,
  status      TEXT NOT NULL CHECK (status IN ('to_read','reading','read','abandoned')),
  finished_at TEXT,
  owned       INTEGER NOT NULL DEFAULT 0,    -- 1: owned once added
  state       TEXT NOT NULL CHECK (state IN ('pending','unmatched')),
  PRIMARY KEY (import_id, idx)
);

CREATE TABLE book_theme (                  -- kids
  book_id TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  theme   TEXT NOT NULL,                   -- one of the 14 in spec §7
  PRIMARY KEY (book_id, theme)
);

-- Backlog ----------------------------------------------------------------
CREATE TABLE candidate (
  person_id   TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, -- adult or kid it is for
  book_id     TEXT NOT NULL REFERENCES book(id) ON DELETE CASCADE,
  origin      TEXT NOT NULL CHECK (origin IN ('wishlist','to_buy','share','ai','manual','seed')),
  share_id    TEXT REFERENCES share(id),
  state       TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','not_for_me','snoozed','picked','owned')),
  added_at    TEXT NOT NULL,
  touched_at  TEXT NOT NULL,
  score       REAL,                        -- cache; recomputed by packages/scoring
  score_parts_json TEXT,
  move        TEXT,
  snoozed_until TEXT,                      -- a snoozed candidate opens again after this
  PRIMARY KEY (person_id, book_id)
);

CREATE TABLE saved_filter (                -- the Backlog's saved filters, per person (contracts/backlog-query.md)
  id          TEXT PRIMARY KEY NOT NULL,
  person_id   TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  q           TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- Orders -----------------------------------------------------------------
CREATE TABLE "order" (
  id          TEXT PRIMARY KEY NOT NULL,
  month       TEXT NOT NULL,               -- 'YYYY-MM'
  status      TEXT NOT NULL CHECK (status IN ('picked','drafted','quoted','invoiced','closed')),
  mail_thread_ref TEXT,                    -- Message-ID/References that tie the bookshop's mails to this order
  estimate_c  INTEGER, quoted_c INTEGER, invoiced_c INTEGER,
  created_at  TEXT NOT NULL
);
CREATE TABLE order_line (
  order_id  TEXT NOT NULL REFERENCES "order"(id) ON DELETE CASCADE,
  book_id   TEXT NOT NULL REFERENCES book(id),
  for_person TEXT NOT NULL REFERENCES person(id),
  move      TEXT,                          -- Deepen/Connect/... or kids theme
  why       TEXT,
  estimate_c INTEGER, quoted_c INTEGER, delivery TEXT,
  state     TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned','quoted','unavailable','delivered','rolled_over')),
  why_audience TEXT,                       -- who may read the AI's why (NULL: everyone); its person when built on something private to them
  copy_id   TEXT REFERENCES copy(id) ON DELETE SET NULL, -- the copy a tap made (no-shop mode): set while the tap can be undone; a later invoice of the book takes the copy and clears it
  tapped_from TEXT,                        -- the line's state the tap found ('planned' | 'quoted'): what the undo puts back
  PRIMARY KEY (order_id, book_id)
);
-- An order's quote or an invoice a person typed in or imported from a CSV (philobiblos#27 slice 4: any shop, or none).
-- Structured fields only: the books it named (ids), quantities and amounts; never the text typed.
CREATE TABLE order_entry (
  id          TEXT PRIMARY KEY NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('quote','invoice')),
  source      TEXT NOT NULL CHECK (source IN ('typed','csv')),
  number      TEXT,                        -- an invoice's number, counted once per shop (a quote has none)
  shop        TEXT NOT NULL DEFAULT '',    -- an invoice's shop: an enabled connector's id, or the household's label ('': none)
  order_id    TEXT REFERENCES "order"(id), -- a quote's order
  person_id   TEXT REFERENCES person(id) ON DELETE SET NULL, -- who recorded it
  total_c     INTEGER NOT NULL,
  lines_json  TEXT NOT NULL,               -- [{ bookId, qty, priceC, available }]
  created_at  TEXT NOT NULL,
  undo_json   TEXT,                        -- an invoice's: what it did, to undo it (philobiblos#45); NULL for a quote or before then
  duplicate_of TEXT,                       -- an invoice answered "the same" as a mailed one (mail_seen.message_id): it counted nothing (philobiblos#58)
  CHECK (kind = 'invoice' OR number IS NULL),
  CHECK (kind = 'invoice' OR shop = '')
);
CREATE UNIQUE INDEX order_entry_number ON order_entry(upper(shop), upper(number));
CREATE INDEX order_entry_duplicate_of ON order_entry(duplicate_of); -- whether a mail is taken already (philobiblos#58)

-- Sources ----------------------------------------------------------------
CREATE TABLE share (
  id         TEXT PRIMARY KEY NOT NULL,
  person_id  TEXT NOT NULL REFERENCES person(id),
  url        TEXT, note TEXT,
  media_json TEXT NOT NULL DEFAULT '[]',   -- stored image/frame paths: the media worker's re-encoded JPEGs only
  status     TEXT NOT NULL CHECK (status IN ('received','reading','done','failed')),
  found_json TEXT,                         -- AI extraction result (contracts/ai/extract_titles.schema.json)
  created_at TEXT NOT NULL,
  title      TEXT, caption TEXT,            -- what the phone sent with it (untrusted: marked so in prompts, shown as text)
  media_total INTEGER NOT NULL DEFAULT 0,  -- files received; progress = kept + refused of this
  media_refused INTEGER NOT NULL DEFAULT 0,-- files the media worker refused (not an image, too many pixels, unreadable)
  error      TEXT,                         -- Philobiblos's own words when it failed
  token_id   TEXT REFERENCES share_token(id) ON DELETE SET NULL, -- the share token it came with (NULL: a session)
  ai_read_at TEXT                          -- when the AI read it: daily AI reads counted per person and per token
);

CREATE TABLE inbox_decision (              -- what a person decided in the Inbox (M3 e); idx -1: the whole item dismissed
  item        TEXT NOT NULL,               -- 's_<share id>' or 'm_<hash of the mail's key>'
  idx         INTEGER NOT NULL,
  decision    TEXT NOT NULL CHECK (decision IN ('added','skipped','dismissed')),
  person_id   TEXT REFERENCES person(id) ON DELETE SET NULL, -- who decided
  book_id     TEXT REFERENCES book(id) ON DELETE SET NULL,   -- the book it added
  decided_at  TEXT NOT NULL,
  PRIMARY KEY (item, idx)
);

CREATE TABLE mail_seen (                   -- IMAP messages already read (ADR 0007); mail is hostile input
  message_id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, parsed_json TEXT, parser_version TEXT NOT NULL, seen_at TEXT NOT NULL,
  auth_json  TEXT,                         -- sender, DKIM and ARC results as checked; nothing acts on a mail that fails them
  accepted   INTEGER NOT NULL DEFAULT 0    -- 1 only if the sender and authentication checks passed
);

CREATE TABLE mail_cursor (                 -- where the mail reader stopped, per folder (ADR 0007)
  folder       TEXT PRIMARY KEY NOT NULL,
  uid_validity INTEGER NOT NULL,           -- the folder's UIDVALIDITY; when it changes, reading starts over (mail_seen keeps it idempotent)
  last_uid     INTEGER NOT NULL,
  config_key   TEXT NOT NULL,              -- the checks' settings it read under; when they change, the window is read again
  updated_at   TEXT NOT NULL
);

CREATE TABLE share_token (                 -- phone share tokens (ADR 0009): per person, write-only to /api/shares
  id          TEXT PRIMARY KEY NOT NULL,
  person_id   TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,               -- e.g. 'iPhone Shortcut'
  token_hash  TEXT NOT NULL UNIQUE,        -- SHA-256 of the token; the token is shown once and never stored
  created_at  TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at  TEXT
);

CREATE TABLE sealed_secret (               -- the delivery address (ADR 0009); the card number is never stored
  key         TEXT PRIMARY KEY NOT NULL,            -- 'order_address'
  ciphertext  BLOB NOT NULL,               -- AES-256-GCM; the key is outside the database (PHILOBIBLOS_SEALING_KEY_FILE)
  key_id      TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE ai_run (
  id TEXT PRIMARY KEY NOT NULL, job TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  prompt_version TEXT NOT NULL, input_hash TEXT NOT NULL, output_json TEXT, cost_c INTEGER, -- input_hash: HMAC keyed from the sealing key (HKDF info "ai-input")
  started_at TEXT NOT NULL, finished_at TEXT, error TEXT,
  takeaways_of TEXT REFERENCES person(id) ON DELETE CASCADE, -- whose takeaways the input held; purged when they opt out
  person_id    TEXT REFERENCES person(id) ON DELETE CASCADE, -- whose request it served (a share's sharer, a suggestion's person); NULL: the household's
  tokens       INTEGER NOT NULL DEFAULT 0, -- tokens the provider counted (input and output, every attempt): the daily allowance sums them
  share_token_id TEXT REFERENCES share_token(id) ON DELETE SET NULL -- a share's run: the token it came with (its part of the allowance)
);
CREATE INDEX ai_run_cache ON ai_run (job, prompt_version, input_hash); -- identical input + prompt version reuses the output
CREATE INDEX ai_run_spend ON ai_run (provider, started_at);

CREATE TABLE sentence (                    -- a free sentence (ADR 0011, philobiblos#34 slice 7): what a person wants to read about
  id          TEXT PRIMARY KEY NOT NULL,   -- private to them; a kid's (under 13, by birth year) written by and private to the adults
  person_id   TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  written_by  TEXT REFERENCES person(id) ON DELETE SET NULL, -- an adult's own: them; a kid's: an adult (who sees it follows from this)
  text        TEXT NOT NULL,               -- one plain line, at most 500 characters
  created_at  TEXT NOT NULL,
  proposed_at TEXT,                        -- NULL: the AI is still to read it
  proposed_by TEXT,                        -- 'ai' or 'match' (plain matching against the vocabulary, without AI)
  run_id      TEXT REFERENCES ai_run(id) ON DELETE SET NULL, -- the run that read it; its stored answer is forgotten with the sentence
  CHECK (proposed_by IS NULL OR proposed_by IN ('ai','match'))
);
CREATE INDEX sentence_person ON sentence(person_id, created_at);

CREATE TABLE sentence_proposal (           -- what reading a sentence proposed; counts nowhere until its person taps it
  id          TEXT PRIMARY KEY NOT NULL,
  sentence_id TEXT NOT NULL REFERENCES sentence(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,               -- 'theme' (a name) or 'title' (a book)
  name        TEXT NOT NULL,               -- the theme's name or the book's title
  author      TEXT,
  why         TEXT,
  state       TEXT NOT NULL DEFAULT 'proposed', -- 'taken': a theme or a backlog candidate now; 'dismissed'
  decided_at  TEXT,
  CHECK (kind IN ('theme','title')),
  CHECK (state IN ('proposed','taken','dismissed'))
);
CREATE INDEX sentence_proposal_sentence ON sentence_proposal(sentence_id);

CREATE TABLE job_run (
  id TEXT PRIMARY KEY NOT NULL, job TEXT NOT NULL, status TEXT NOT NULL, detail TEXT, started_at TEXT NOT NULL, finished_at TEXT,
  period TEXT                                -- a scheduled run's period ('YYYY-MM' for the monthly refresh); null when run by hand
);

-- Web Push (push/push.ts): an adult's browsers. The endpoint is a known push service's (https); the keys are the
-- browser's (P-256 point, 16-byte secret). The application server key is sealed (sealed_secret 'vapid_private_key').
CREATE TABLE push_subscription (
  id           TEXT PRIMARY KEY NOT NULL,
  person_id    TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  endpoint     TEXT NOT NULL UNIQUE,
  p256dh       TEXT NOT NULL,
  auth         TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  last_sent_at TEXT
);
CREATE INDEX push_subscription_person ON push_subscription(person_id);

-- The scheduler's claim on a period (jobs/schedule.ts): one row per job and period, so a period runs once whatever
-- restarts, overlaps or clocks do. A claim holds a lease; a retry waits for next_try_at; steps_json lists the steps
-- done, so a retry resumes after them.
CREATE TABLE job_period (
  job         TEXT NOT NULL,
  period      TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running','retry','done','gave_up','void')),  -- void: a later month's row from a clock that was wrong
  attempts    INTEGER NOT NULL DEFAULT 0,
  steps_json  TEXT NOT NULL DEFAULT '[]',
  lease_until TEXT,
  next_try_at TEXT,
  run_id      TEXT REFERENCES job_run(id) ON DELETE SET NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (job, period)
);

-- The bookshop connectors an admin enabled (connectors/enabled.ts, philobiblos#27), each for the version (the SHA-256 of
-- its file) they read in Settings: a connector whose file changed allows nothing until an admin enables it again.
CREATE TABLE connector_enabled (
  id          TEXT PRIMARY KEY NOT NULL,
  version     TEXT NOT NULL,
  enabled_by  TEXT REFERENCES person(id) ON DELETE SET NULL,
  enabled_at  TEXT NOT NULL
);

-- Privacy of proposals (philobiblos#3): private_to follows the AI run's takeaways_of, whoever writes the row.
CREATE TRIGGER book_link_private_to_check_insert BEFORE INSERT ON book_link
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NOT NULL AND NEW.private_to IS NOT (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id)
BEGIN SELECT RAISE(ABORT, 'book_link.private_to must be its run''s takeaways_of'); END;
CREATE TRIGGER book_link_private_to_check_update BEFORE UPDATE OF ai_run_id, private_to ON book_link
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NOT (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id)
BEGIN SELECT RAISE(ABORT, 'book_link.private_to must be its run''s takeaways_of'); END;
CREATE TRIGGER book_link_private_to_fill AFTER INSERT ON book_link
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NULL AND (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id) IS NOT NULL
BEGIN UPDATE book_link SET private_to = (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id) WHERE from_book = NEW.from_book AND to_book = NEW.to_book; END;
CREATE TRIGGER book_idea_private_to_check_insert BEFORE INSERT ON book_idea
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NOT NULL AND NEW.private_to IS NOT (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id)
BEGIN SELECT RAISE(ABORT, 'book_idea.private_to must be its run''s takeaways_of'); END;
CREATE TRIGGER book_idea_private_to_check_update BEFORE UPDATE OF ai_run_id, private_to ON book_idea
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NOT (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id)
BEGIN SELECT RAISE(ABORT, 'book_idea.private_to must be its run''s takeaways_of'); END;
CREATE TRIGGER book_idea_private_to_fill AFTER INSERT ON book_idea
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NULL AND (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id) IS NOT NULL
BEGIN UPDATE book_idea SET private_to = (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id) WHERE book_id = NEW.book_id AND idea_id = NEW.idea_id; END;
CREATE TRIGGER book_link_private_to_kept BEFORE UPDATE OF private_to ON book_link
WHEN OLD.private_to IS NOT NULL AND NEW.private_to IS NOT OLD.private_to
BEGIN SELECT RAISE(ABORT, 'book_link.private_to never changes once set (delete the row instead)'); END;
CREATE TRIGGER book_idea_private_to_kept BEFORE UPDATE OF private_to ON book_idea
WHEN OLD.private_to IS NOT NULL AND NEW.private_to IS NOT OLD.private_to
BEGIN SELECT RAISE(ABORT, 'book_idea.private_to never changes once set (delete the row instead)'); END;
CREATE TRIGGER ai_run_takeaways_of_fixed BEFORE UPDATE OF takeaways_of ON ai_run
WHEN NEW.takeaways_of IS NOT OLD.takeaways_of AND (EXISTS (SELECT 1 FROM book_link WHERE ai_run_id = OLD.id) OR EXISTS (SELECT 1 FROM book_idea WHERE ai_run_id = OLD.id))
BEGIN SELECT RAISE(ABORT, 'ai_run.takeaways_of is fixed once the run has proposals'); END;
CREATE TRIGGER ai_run_with_takeaways_delete BEFORE DELETE ON ai_run
WHEN OLD.takeaways_of IS NOT NULL AND (EXISTS (SELECT 1 FROM book_link WHERE ai_run_id = OLD.id) OR EXISTS (SELECT 1 FROM book_idea WHERE ai_run_id = OLD.id))
BEGIN SELECT RAISE(ABORT, 'a run with takeaways goes only after its proposals are deleted or let go (purgeTakeawayRuns)'); END;
-- An insert over a private row (INSERT OR REPLACE) must itself name the same private_to; leaving it to the fill trigger
-- is refused too, since that runs after the insert.
CREATE TRIGGER book_link_private_not_replaced BEFORE INSERT ON book_link
WHEN EXISTS (SELECT 1 FROM book_link WHERE from_book = NEW.from_book AND to_book = NEW.to_book AND private_to IS NOT NULL AND private_to IS NOT NEW.private_to)
BEGIN SELECT RAISE(ABORT, 'book_link: a private row is never replaced (INSERT OR REPLACE) without its private_to'); END;
CREATE TRIGGER book_idea_private_not_replaced BEFORE INSERT ON book_idea
WHEN EXISTS (SELECT 1 FROM book_idea WHERE book_id = NEW.book_id AND idea_id = NEW.idea_id AND private_to IS NOT NULL AND private_to IS NOT NEW.private_to)
BEGIN SELECT RAISE(ABORT, 'book_idea: a private row is never replaced (INSERT OR REPLACE) without its private_to'); END;
-- A new idea's proposal (M3 g): private_to is its run's takeaways_of, and never changes.
CREATE TRIGGER idea_proposal_private_to_check_insert BEFORE INSERT ON idea_proposal
WHEN NEW.ai_run_id IS NOT NULL AND NEW.private_to IS NOT (SELECT takeaways_of FROM ai_run WHERE id = NEW.ai_run_id)
BEGIN SELECT RAISE(ABORT, 'idea_proposal.private_to must be its run''s takeaways_of'); END;
CREATE TRIGGER idea_proposal_private_to_kept BEFORE UPDATE OF private_to ON idea_proposal
WHEN NEW.private_to IS NOT OLD.private_to
BEGIN SELECT RAISE(ABORT, 'idea_proposal.private_to never changes (delete the row instead)'); END;

-- A book's isbn13 (philobiblos#59): 13 digits beginning 978 or 979, or none; it is put into a price lookup's URL.
CREATE TRIGGER book_isbn13_check_insert BEFORE INSERT ON book
WHEN NEW.isbn13 IS NOT NULL AND NOT (length(NEW.isbn13) = 13 AND NEW.isbn13 GLOB '97[89][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')
BEGIN SELECT RAISE(ABORT, 'CHECK book.isbn13: 13 digits beginning 978 or 979'); END;
CREATE TRIGGER book_isbn13_check_update BEFORE UPDATE OF isbn13 ON book
WHEN NEW.isbn13 IS NOT NULL AND NOT (length(NEW.isbn13) = 13 AND NEW.isbn13 GLOB '97[89][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')
BEGIN SELECT RAISE(ABORT, 'CHECK book.isbn13: 13 digits beginning 978 or 979'); END;
