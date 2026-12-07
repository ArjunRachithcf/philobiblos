// Drizzle schema of contracts/schema.sql (the source of truth). test/migrations.contract.test.ts checks that the
// migrations build the same tables, columns, keys, indexes and CHECK constraints as that file.
import { sql } from 'drizzle-orm';
import { blob, check, index, uniqueIndex, integer, primaryKey, real, sqliteTable, text, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

// People ---------------------------------------------------------------
export const person = sqliteTable('person', {
  id: text('id').primaryKey(),
  externalId: text('external_id').unique(),
  name: text('name').notNull(),
  role: text('role', { enum: ['admin', 'adult', 'kid'] }).notNull(),
  birthYear: integer('birth_year'),
  settingsJson: text('settings_json').notNull().default('{}'),
  handle: text('handle'),
  // Waiting for an admin's approval (ADR 0011, philobiblos#34 slice 1), or a member. A waiting person is an adult with
  // no handle (it is given at approval), counts nowhere and sees nothing (household/waiting.ts).
  state: text('state', { enum: ['waiting', 'active'] }).notNull().default('active'),
  // Under HomersLab: the Homeward role the edge sent last, the ceiling of the Philobiblos role. Null standalone.
  ceiling: text('ceiling', { enum: ['admin', 'adult', 'kid'] }),
  // When they first came (a waiting person's request; null for people from before).
  arrivedAt: text('arrived_at'),
  // Under HomersLab: when the edge last sent them (at most an hour off), so `join` pushes stop for an admin Homeward
  // removed (philobiblos#34 slice 2; push/push.ts joinNotifier). Null standalone.
  seenAt: text('seen_at'),
  // Let in by a join link's rules (philobiblos#34 slice 3): the link and the admin who made it, kept after the link or
  // the admin goes (plain ids, no keys), so an admin can find whom a link let in. Null for everyone else.
  admittedLink: text('admitted_link'),
  admittedBy: text('admitted_by'),
  // The mail domain that matched a link's mail-domain rule (slice 4a): never the address itself.
  admittedDomain: text('admitted_domain'),
  // When they finished or skipped their first visit (ADR 0011, philobiblos#34 slice 5); null: it opens for them. People
  // from before it, and an imported household, have had theirs.
  firstVisitAt: text('first_visit_at'),
  // 1 once they enrolled a passkey, ever: kept when they become a kid (which removes the passkeys), so an admin's invite,
  // which is for a first passkey only, is refused for them for good (recovery: `philobiblos recover` on the server).
  passkeyEnrolled: integer('passkey_enrolled').notNull().default(0),
}, (t) => [
  check('person_role', sql`${t.role} IN ('admin','adult','kid')`), uniqueIndex('person_handle').on(t.handle),
  check('person_state', sql`${t.state} IN ('waiting','active') AND (${t.state} = 'active' OR (${t.role} = 'adult' AND ${t.handle} IS NULL))`),
  check('person_ceiling', sql`${t.ceiling} IN ('admin','adult','kid')`),
]);

// Sign-in (standalone; ADR 0010) ---------------------------------------
export const passkey = sqliteTable('passkey', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  publicKey: blob('public_key', { mode: 'buffer' }).notNull(),
  counter: integer('counter').notNull().default(0),
  transportsJson: text('transports_json').notNull().default('[]'),
  backedUp: integer('backed_up').notNull().default(0),
  label: text('label').notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
  invitedBy: text('invited_by').references(() => person.id, { onDelete: 'set null' }),
});

export const session = sqliteTable('session', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  passkeyId: text('passkey_id').references(() => passkey.id, { onDelete: 'cascade' }),
  /** 1 for a session made before the cookie became __Host-philobiblos_session: only those may come under an old name. */
  legacyCookie: integer('legacy_cookie').notNull().default(0),
});

export const invite = sqliteTable('invite', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['setup', 'admin', 'self', 'recovery'] }).notNull(),
  personId: text('person_id').references(() => person.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  createdBy: text('created_by').references(() => person.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  usedAt: text('used_at'),
}, (t) => [check('invite_kind', sql`${t.kind} IN ('setup','admin','self','recovery')`)]);

// Joining with a link (standalone; ADR 0011, philobiblos#34 slice 2) ----
// The household's networks (Settings → People → Home network): a join link opens only from one of them, and with none
// listed no link can be made. CIDRs, normalised (household/networks.ts).
export const homeNetwork = sqliteTable('home_network', {
  cidr: text('cidr').primaryKey(),
  addedBy: text('added_by').references(() => person.id, { onDelete: 'set null' }),
  addedAt: text('added_at').notNull(),
});

// A household join link: the token in the link's #fragment, only its SHA-256 here. A use counts at a passkey's enrolment.
export const joinLink = sqliteTable('join_link', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  createdBy: text('created_by').notNull().references(() => person.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  maxUses: integer('max_uses').notNull().default(5),
  uses: integer('uses').notNull().default(0),
  // Its rules (philobiblos#34 slice 3), which only narrow the household's: whoever matches every one is let in at once
  // as an adult when `automatic` is 1; who does not waits, or is refused when `refuse_non_matches` is 1. networks_json:
  // ranges inside the household's networks the link opens from (a JSON array of CIDRs; null: all of the household's).
  automatic: integer('automatic').notNull().default(0),
  refuseNonMatches: integer('refuse_non_matches').notNull().default(0),
  networksJson: text('networks_json'),
  // Slice 4a: an address at this domain, verified by a 6-digit code (household/join-code.ts); null: no mail rule.
  mailDomain: text('mail_domain'),
}, (t) => [check('join_link_uses', sql`${t.maxUses} BETWEEN 1 AND 10 AND ${t.uses} BETWEEN 0 AND ${t.maxUses}`)]);

// What a waiting person's request says, for the admin who decides (the waiting list): the link they used and whether
// they came from the household's networks, and whether they matched the link's own rules (slice 3; null: it has none
// beyond the household's). Gone when they are decided or lapse.
export const joinRequest = sqliteTable('join_request', {
  personId: text('person_id').primaryKey().references(() => person.id, { onDelete: 'cascade' }),
  joinLinkId: text('join_link_id').references(() => joinLink.id, { onDelete: 'set null' }),
  fromHomeNetwork: integer('from_home_network').notNull(),
  matchesRules: integer('matches_rules'),
  // Slice 4a: the address a code verified, for the admin who decides; gone with the request.
  verifiedAddress: text('verified_address'),
});

// A code asked for on a join page, before the passkey (slice 4a, household/join-code.ts): bound to the request token
// only that page holds (its SHA-256 here) and to its link; the code kept only as an HMAC whose key is derived from the
// sealing key. A row for a request that sent nothing has no address and no code, so it answers like any other. Gone
// at the enrolment, or 30 minutes after it was made.
export const joinCode = sqliteTable('join_code', {
  id: text('id').primaryKey(),
  requestHash: text('request_hash').notNull().unique(),
  joinLinkId: text('join_link_id').references(() => joinLink.id, { onDelete: 'cascade' }),
  address: text('address'),
  mac: blob('mac', { mode: 'buffer' }),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  tries: integer('tries').notNull().default(0),
  verifiedAt: text('verified_at'),
}, (t) => [check('join_code_tries', sql`${t.tries} BETWEEN 0 AND 5`), index('join_code_address').on(t.address)]);

// The codes sent in the last day (slice 4a): what the send limits count. An HMAC of the address, never the address.
export const joinCodeSent = sqliteTable('join_code_sent', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sentAt: text('sent_at').notNull(),
  joinLinkId: text('join_link_id').notNull(),
  addressMac: text('address_mac').notNull(),
}, (t) => [index('join_code_sent_at').on(t.sentAt)]);

// Under HomersLab, people an admin declined (philobiblos#34 slice 4b, household/declined.ts): the mail-domain rule skips
// them until an admin approves them. An HMAC of the Homeward id (key from the sealing key), never the id itself.
export const declinedPerson = sqliteTable('declined_person', {
  mac: text('mac').primaryKey(),
  declinedAt: text('declined_at').notNull(),
});

export const householdSettings = sqliteTable('household_settings', {
  id: integer('id').primaryKey(),
  budgetMinC: integer('budget_min_c').notNull().default(10000),
  budgetMaxC: integer('budget_max_c').notNull().default(15000),
  adultPicks: integer('adult_picks').notNull().default(2),
  newAuthorsOnly: integer('new_authors_only').notNull().default(1),
  aiProvider: text('ai_provider', { enum: ['claude', 'ollama', 'none'] }).notNull().default('ollama'),
  aiJobsJson: text('ai_jobs_json').notNull().default('{"read":true,"link":true,"suggest":true,"explain":true,"wildcards":true}'),
  cycleDay: integer('cycle_day').notNull().default(1),
  cycleTime: text('cycle_time').notNull().default('20:17'),
  timezone: text('timezone').notNull().default('Europe/Zurich'),
  // The AI's models (M3 g): {"ollama": {"model", "visionModel"}, "claude": {"model"}}; the Claude key is sealed, never here.
  aiModelsJson: text('ai_models_json').notNull().default('{}'),
  // The lines of Settings' "what leaves" an admin accepted with Claude (JSON array; ai/settings.ts leavesAccepted).
  aiLeavesAccepted: text('ai_leaves_accepted'),
  // The household's AI allowance with Claude: tokens (input and output) in any 24 hours, across every run (ai/run.ts).
  aiDailyTokens: integer('ai_daily_tokens').notNull().default(200000),
  // The household's currency (ISO 4217; household/money.ts): every amount is in hundredths of it. Null until it is chosen
  // (PHILOBIBLOS_CURRENCY at the first start, or an admin in Settings); a connector counts only in it.
  currency: text('currency'),
  // What a price nobody knows counts as in the month and the scores, in hundredths of the currency (ADR 0008).
  unknownPriceC: integer('unknown_price_c').notNull().default(2500),
  // The household's own price limits (philobiblos#40), in hundredths of the currency: above high a book is dear, above
  // max an adult's candidate is left out. Both null: they follow the unknown price (packages/scoring price.ts).
  priceHighC: integer('price_high_c'),
  priceMaxC: integer('price_max_c'),
  // Open Library (ADR 0011, philobiblos#34 slice 6): 1 lets book data be looked up (ISBNs and titles leave for
  // openlibrary.org, covers' ids for covers.openlibrary.org); 0 keeps every match local and both hosts off the egress
  // allowlist. Admins turn it off in Settings ("Book data and what leaves").
  openLibrary: integer('open_library').notNull().default(1),
  // The mail-domain rule under HomersLab (ADR 0011, philobiblos#34 slice 4b, household/edge-mail.ts): whoever the edge
  // sends with a verified address at exactly this domain is let in at once as an adult. Null: no rule. Matches no one
  // unless the manifest asks the edge for the address, and never a public mail provider's domain.
  edgeMailDomain: text('edge_mail_domain'),
}, (t) => [
  check('household_settings_one', sql`${t.id} = 1`),
  check('household_settings_ai_provider', sql`${t.aiProvider} IN ('claude','ollama','none')`),
  check('household_settings_currency', sql`${t.currency} IS NULL OR (length(${t.currency}) = 3 AND ${t.currency} GLOB '[A-Z][A-Z][A-Z]')`),
  // AMOUNT_CEILING_C (packages/contracts money.ts): no currency's amounts are capped at one currency's size.
  check('household_settings_unknown_price', sql`${t.unknownPriceC} BETWEEN 0 AND 1000000000000`),
  check('household_settings_price_limits', sql`(${t.priceHighC} IS NULL AND ${t.priceMaxC} IS NULL) OR (${t.priceHighC} IS NOT NULL AND ${t.priceMaxC} IS NOT NULL AND ${t.priceHighC} BETWEEN 1 AND ${t.priceMaxC} AND ${t.priceMaxC} <= 1000000000000)`),
]);

export const monthOverride = sqliteTable('month_override', {
  month: text('month').primaryKey(),
  budgetMinC: integer('budget_min_c'),
  budgetMaxC: integer('budget_max_c'),
  note: text('note'),
});

// Books ------------------------------------------------------------------
export const book = sqliteTable('book', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  subtitle: text('subtitle'),
  authorsJson: text('authors_json').notNull().default('[]'),
  isbn13: text('isbn13').unique(),
  language: text('language').default('en'),
  audience: text('audience', { enum: ['adult', 'kids'] }).notNull(),
  isFiction: integer('is_fiction').notNull().default(0),
  ageBand: text('age_band', { enum: ['0-2', '3-5', '6-8', '9-12'] }),
  coverPath: text('cover_path'),
  normKey: text('norm_key').notNull(),
  createdAt: text('created_at').notNull(),
}, (t) => [
  check('book_audience', sql`${t.audience} IN ('adult','kids')`),
  check('book_age_band', sql`${t.ageBand} IN ('0-2','3-5','6-8','9-12')`),
  index('book_norm').on(t.normKey),
]);

export const bookOffer = sqliteTable('book_offer', {
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  externalId: text('external_id'),
  priceC: integer('price_c'),
  availability: text('availability'),
  seenAt: text('seen_at').notNull(),
}, (t) => [primaryKey({ columns: [t.bookId, t.source] })]);

// What Open Library says about a book (contracts/connectors.md "Metadata"): looked up once, refreshed by hand.
export const bookMeta = sqliteTable('book_meta', {
  bookId: text('book_id').primaryKey().references(() => book.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  externalId: text('external_id'),
  description: text('description'),
  subjectsJson: text('subjects_json').notNull().default('[]'),
  coverId: text('cover_id'),
  status: text('status', { enum: ['found', 'not_found'] }).notNull(),
  fetchedAt: text('fetched_at').notNull(),
}, (t) => [check('book_meta_status', sql`${t.status} IN ('found','not_found')`)]);

export const copy = sqliteTable('copy', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull().references(() => book.id),
  source: text('source', { enum: ['order', 'invoice', 'manual', 'seed'] }).notNull(),
  orderId: text('order_id').references(() => order.id),
  priceC: integer('price_c'),
  acquiredAt: text('acquired_at').notNull(),
}, (t) => [check('copy_source', sql`${t.source} IN ('order','invoice','manual','seed')`)]);

export const reading = sqliteTable('reading', {
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  status: text('status', { enum: ['to_read', 'reading', 'read', 'abandoned'] }).notNull(),
  feedback: text('feedback', { enum: ['loved', 'meh', 'not_yet'] }),
  takeaway: text('takeaway'),
  finishedAt: text('finished_at'),
  updatedAt: text('updated_at').notNull(),
  /** A takeaway kept aside while its person is a kid (people.ts becameKid), theirs again when they are an adult. */
  hiddenTakeaway: text('hidden_takeaway'),
}, (t) => [
  primaryKey({ columns: [t.personId, t.bookId] }),
  check('reading_status', sql`${t.status} IN ('to_read','reading','read','abandoned')`),
  check('reading_feedback', sql`${t.feedback} IN ('loved','meh','not_yet')`),
]);

// Knowledge --------------------------------------------------------------
export const idea = sqliteTable('idea', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  mergedInto: text('merged_into').references((): AnySQLiteColumn => idea.id),
  /**
   * 0, or what keeps apart an idea named as another someone cannot see (round 4, knowledge/private-ideas.ts): the name
   * itself stays as people see it. Never sent, never sorted or searched on.
   */
  nameDup: integer('name_dup').notNull().default(0),
}, (t) => [uniqueIndex('idea_name_dup').on(t.name, t.nameDup)]);

export const bookIdea = sqliteTable('book_idea', {
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  ideaId: text('idea_id').notNull().references(() => idea.id),
  layer: text('layer', { enum: ['intro', 'core', 'deep', 'counterpoint'] }).notNull(),
  confidence: real('confidence').notNull(),
  state: text('state', { enum: ['proposed', 'confirmed', 'rejected'] }).notNull().default('proposed'),
  aiRunId: text('ai_run_id').references(() => aiRun.id),
  // Who decided (null: nobody yet, or the seed). Only a person moves a proposal to confirmed or rejected.
  reviewedBy: text('reviewed_by').references(() => person.id, { onDelete: 'set null' }),
  reviewedAt: text('reviewed_at'),
  // Written from this person's takeaways (philobiblos#3): only they see its reason and decide it. Kept when the run is purged.
  privateTo: text('private_to').references(() => person.id, { onDelete: 'cascade' }),
  // Proposed from an import's book data (philobiblos#34 slice 6; private_to is its importer): never counts until confirmed.
  importId: text('import_id').references((): AnySQLiteColumn => bookImport.id, { onDelete: 'set null' }),
}, (t) => [
  primaryKey({ columns: [t.bookId, t.ideaId] }),
  check('book_idea_layer', sql`${t.layer} IN ('intro','core','deep','counterpoint')`),
  check('book_idea_state', sql`${t.state} IN ('proposed','confirmed','rejected')`),
]);

// A new idea the AI proposed for a book (M3 g): only a name on a proposal. No idea row exists for it until a person
// confirms it (knowledge/knowledge.ts reviewIdeaProposal), so a name a model made up never joins the household's
// vocabulary, and never reaches another prompt, on the model's word alone.
export const ideaProposal = sqliteTable('idea_proposal', {
  id: text('id').primaryKey(),
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  layer: text('layer', { enum: ['intro', 'core', 'deep', 'counterpoint'] }).notNull(),
  confidence: real('confidence').notNull(),
  state: text('state', { enum: ['proposed', 'confirmed', 'rejected'] }).notNull().default('proposed'),
  aiRunId: text('ai_run_id').references(() => aiRun.id),
  // The idea it became once confirmed (an existing one of that name, or a new one).
  ideaId: text('idea_id').references(() => idea.id),
  reviewedBy: text('reviewed_by').references(() => person.id, { onDelete: 'set null' }),
  reviewedAt: text('reviewed_at'),
  privateTo: text('private_to').references(() => person.id, { onDelete: 'cascade' }),
  // Proposed from an import's book data (philobiblos#34 slice 6), as in book_idea.
  importId: text('import_id').references((): AnySQLiteColumn => bookImport.id, { onDelete: 'set null' }),
}, (t) => [
  uniqueIndex('idea_proposal_book_name').on(t.bookId, t.name),
  check('idea_proposal_layer', sql`${t.layer} IN ('intro','core','deep','counterpoint')`),
  check('idea_proposal_state', sql`${t.state} IN ('proposed','confirmed','rejected')`),
]);

// A merge leaves the rows as they were: an idea points at the one it went into (one step; merging again re-points), and
// readers resolve it. The log says who merged and when, and what was re-pointed, so an admin can undo it.
export const ideaMerge = sqliteTable('idea_merge', {
  id: text('id').primaryKey(),
  ideaId: text('idea_id').notNull().references(() => idea.id),
  intoId: text('into_id').notNull().references(() => idea.id),
  repointedJson: text('repointed_json').notNull().default('[]'),
  mergedBy: text('merged_by').references(() => person.id, { onDelete: 'set null' }),
  mergedAt: text('merged_at').notNull(),
  undoneBy: text('undone_by').references(() => person.id, { onDelete: 'set null' }),
  undoneAt: text('undone_at'),
  /** Made while the idea was only someone's private rows': theirs alone to see in the log (round 3). */
  privateTo: text('private_to').references(() => person.id, { onDelete: 'cascade' }),
});

// Renames of the shared vocabulary's ideas (gate fixes): who, when, from what to what, as merges are logged.
/**
 * Changes to the household's people (gate round 2): who was added, approved, renamed, given another role or removed,
 * by whom and when, for the admins (GET /people/changes). The person's name is copied: the row outlives them.
 */
export const personChange = sqliteTable('person_change', {
  id: text('id').primaryKey(),
  personId: text('person_id').references(() => person.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  change: text('change').notNull(),
  byId: text('by_id').references(() => person.id, { onDelete: 'set null' }),
  at: text('at').notNull(),
  /** added, approved, declined, role, name, handle, removed, recovery (round 3: the log's filter and its first page). */
  kind: text('kind').notNull().default('other'),
});

/**
 * The people notices waiting past the hourly limit (round 3: push/push.ts peopleNotifier), kept so a restart drops none:
 * `p:<person id>` for a person to tell, `d:<device id>` for a device of a person made a kid or removed, copied because
 * the device's own row goes with the change. Sent and deleted together, at the latest PEOPLE_PUSH.coalesceMs on.
 */
export const pendingNotice = sqliteTable('pending_notice', {
  id: text('id').primaryKey(),
  personId: text('person_id').references(() => person.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint'),
  p256dh: text('p256dh'),
  auth: text('auth'),
  at: text('at').notNull(),
});

export const ideaRename = sqliteTable('idea_rename', {
  id: text('id').primaryKey(),
  ideaId: text('idea_id').notNull().references(() => idea.id),
  fromName: text('from_name').notNull(),
  toName: text('to_name').notNull(),
  renamedBy: text('renamed_by').references(() => person.id, { onDelete: 'set null' }),
  renamedAt: text('renamed_at').notNull(),
  /** Made while the idea was only someone's private rows': theirs alone to see in the log (round 3). */
  privateTo: text('private_to').references(() => person.id, { onDelete: 'cascade' }),
});

export const bookLink = sqliteTable('book_link', {
  fromBook: text('from_book').notNull().references(() => book.id, { onDelete: 'cascade' }),
  toBook: text('to_book').notNull().references(() => book.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
  confidence: real('confidence').notNull(),
  state: text('state', { enum: ['proposed', 'confirmed', 'rejected'] }).notNull().default('proposed'),
  aiRunId: text('ai_run_id').references(() => aiRun.id),
  // Who decided (null: nobody yet, or the seed). Only a person moves a proposal to confirmed or rejected.
  reviewedBy: text('reviewed_by').references(() => person.id, { onDelete: 'set null' }),
  reviewedAt: text('reviewed_at'),
  // Written from this person's takeaways (philobiblos#3): only they see its reason and decide it. Kept when the run is purged.
  privateTo: text('private_to').references(() => person.id, { onDelete: 'cascade' }),
}, (t) => [
  primaryKey({ columns: [t.fromBook, t.toBook] }),
  check('book_link_state', sql`${t.state} IN ('proposed','confirmed','rejected')`),
]);

export const redundancy = sqliteTable('redundancy', {
  bookId: text('book_id').notNull().references(() => book.id),
  repeatsBook: text('repeats_book').notNull().references(() => book.id),
  reason: text('reason').notNull(),
  state: text('state').notNull().default('proposed'),
}, (t) => [primaryKey({ columns: [t.bookId, t.repeatsBook] })]);

// A person's picked or typed theme (ADR 0011, philobiblos#34 slice 5): private to its owner (a kid's: to the household's
// adults, who act for kids), never in the shared idea vocabulary, merged or renamed by anyone else. A starter theme is
// its key in locales/themes/ (named in the household's language at each read); a typed one keeps its name.
export const theme = sqliteTable('theme', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  // One of each a person: 's:<starter key>', or 't:' and the typed name case-folded.
  key: text('key').notNull(),
  starter: text('starter'),
  name: text('name'),
  pickedBy: text('picked_by').references(() => person.id, { onDelete: 'set null' }),
  pickedAt: text('picked_at').notNull(),
  // 1: a theme its person picked themselves, hidden while they are a kid (the household's adults act for kids and would
  // see it); shown again when they are an adult. Part of the key, so a kid's adults picking the same theme never meet it.
  hidden: integer('hidden').notNull().default(0),
}, (t) => [
  uniqueIndex('theme_person_key').on(t.personId, t.key, t.hidden),
  check('theme_starter_or_name', sql`(${t.starter} IS NULL) <> (${t.name} IS NULL)`),
  check('theme_hidden', sql`${t.hidden} IN (0, 1)`),
]);

// Imports (ADR 0011 "The first visit", philobiblos#34 slice 6): a Goodreads, StoryGraph or plain CSV, or pasted ISBNs and
// titles, of one person's books, made by them (or by an adult for a kid). Its importer's own: nobody else sees it, its
// unmatched rows or its proposals. Nothing of the file is kept but the rows that wait for a person (unmatched: their
// title, author, ISBN and status) and the books it named; the file's other columns are never read.
export const bookImport = sqliteTable('book_import', {
  id: text('id').primaryKey(),
  // Whose books (their readings, their library): the importer, or a kid an adult imported for.
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  importedBy: text('imported_by').notNull().references(() => person.id, { onDelete: 'cascade' }),
  format: text('format', { enum: ['goodreads', 'storygraph', 'generic', 'pasted'] }).notNull(),
  // 1: "I own these" was ticked (a row the file says is not owned stays unowned).
  owned: integer('owned').notNull().default(0),
  // resolving: Open Library is still asked about its rows or books (books/imports.ts ImportLookups); done: it is not.
  state: text('state', { enum: ['resolving', 'done'] }).notNull(),
  // Philobiblos's own words about it: how many rows, which were skipped and why (row numbers, never their text).
  summaryJson: text('summary_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
}, (t) => [
  check('book_import_format', sql`${t.format} IN ('goodreads','storygraph','generic','pasted')`),
  check('book_import_state', sql`${t.state} IN ('resolving','done')`),
  index('book_import_by').on(t.importedBy, t.createdAt),
]);

// The books an import named (matched, added, or found by Open Library), for its view and its "accept all".
export const importBook = sqliteTable('import_book', {
  importId: text('import_id').notNull().references(() => bookImport.id, { onDelete: 'cascade' }),
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  // 1: the import added the book to the household.
  added: integer('added').notNull().default(0),
  // 1: its book data was read for proposals (or there is none to read: a kid's import, Open Library off).
  proposed: integer('proposed').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.importId, t.bookId] })]);

// An import's row that names no book yet: waiting for Open Library (pending) or for its importer in the Inbox
// (unmatched; decided there, add or skip, like a mail's line). `idx` is its row in the file.
export const importRow = sqliteTable('import_row', {
  importId: text('import_id').notNull().references(() => bookImport.id, { onDelete: 'cascade' }),
  idx: integer('idx').notNull(),
  title: text('title'),
  author: text('author'),
  isbn13: text('isbn13'),
  status: text('status', { enum: ['to_read', 'reading', 'read', 'abandoned'] }).notNull(),
  finishedAt: text('finished_at'),
  // 1: owned once added (the import's "I own these", and the file did not say otherwise).
  owned: integer('owned').notNull().default(0),
  state: text('state', { enum: ['pending', 'unmatched'] }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.importId, t.idx] }),
  check('import_row_status', sql`${t.status} IN ('to_read','reading','read','abandoned')`),
  check('import_row_state', sql`${t.state} IN ('pending','unmatched')`),
]);

export const bookTheme = sqliteTable('book_theme', {
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  theme: text('theme').notNull(),
}, (t) => [primaryKey({ columns: [t.bookId, t.theme] })]);

// Backlog ----------------------------------------------------------------
export const candidate = sqliteTable('candidate', {
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  bookId: text('book_id').notNull().references(() => book.id, { onDelete: 'cascade' }),
  origin: text('origin', { enum: ['wishlist', 'to_buy', 'share', 'ai', 'manual', 'seed'] }).notNull(),
  shareId: text('share_id').references(() => share.id),
  state: text('state', { enum: ['active', 'not_for_me', 'snoozed', 'picked', 'owned'] }).notNull().default('active'),
  addedAt: text('added_at').notNull(),
  touchedAt: text('touched_at').notNull(),
  score: real('score'),
  scorePartsJson: text('score_parts_json'),
  move: text('move'),
  snoozedUntil: text('snoozed_until'),
}, (t) => [
  primaryKey({ columns: [t.personId, t.bookId] }),
  check('candidate_origin', sql`${t.origin} IN ('wishlist','to_buy','share','ai','manual','seed')`),
  check('candidate_state', sql`${t.state} IN ('active','not_for_me','snoozed','picked','owned')`),
]);

export const savedFilter = sqliteTable('saved_filter', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  q: text('q').notNull(),
  createdAt: text('created_at').notNull(),
});

// Orders -----------------------------------------------------------------
export const order = sqliteTable('order', {
  id: text('id').primaryKey(),
  month: text('month').notNull(),
  status: text('status', { enum: ['picked', 'drafted', 'quoted', 'invoiced', 'closed'] }).notNull(),
  mailThreadRef: text('mail_thread_ref'),
  estimateC: integer('estimate_c'),
  quotedC: integer('quoted_c'),
  invoicedC: integer('invoiced_c'),
  createdAt: text('created_at').notNull(),
}, (t) => [check('order_status', sql`${t.status} IN ('picked','drafted','quoted','invoiced','closed')`)]);

export const orderLine = sqliteTable('order_line', {
  orderId: text('order_id').notNull().references(() => order.id, { onDelete: 'cascade' }),
  bookId: text('book_id').notNull().references(() => book.id),
  forPerson: text('for_person').notNull().references(() => person.id),
  move: text('move'),
  why: text('why'),
  estimateC: integer('estimate_c'),
  quotedC: integer('quoted_c'),
  delivery: text('delivery'),
  state: text('state', { enum: ['planned', 'quoted', 'unavailable', 'delivered', 'rolled_over'] }).notNull().default('planned'),
  // Who may read the AI's why (null: everyone who sees the plan): its pick's person when it was built on something
  // private to them (a link or a book idea from their takeaways), so only they see it.
  whyAudience: text('why_audience'),
  // The copy a tap made when the book was bought with no invoice to record (no-shop mode, philobiblos#27 slice 5): while
  // it is set, the tap can be undone. An invoice's or the Inbox's copies never set it, and an invoice of the book that
  // comes later takes this copy and clears it (mail/effects.ts deliver; philobiblos#47).
  copyId: text('copy_id').references((): AnySQLiteColumn => copy.id, { onDelete: 'set null' }),
  // The line's state when it was tapped (planned or quoted): what the undo puts back.
  tappedFrom: text('tapped_from'),
}, (t) => [
  primaryKey({ columns: [t.orderId, t.bookId] }),
  check('order_line_state', sql`${t.state} IN ('planned','quoted','unavailable','delivered','rolled_over')`),
]);

// An order's quote or an invoice a person typed in or imported (philobiblos#27 slice 4; orders/entries.ts): structured
// fields only (book ids, quantities, amounts), never the text typed. An invoice's number counts once per shop.
export const orderEntry = sqliteTable('order_entry', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['quote', 'invoice'] }).notNull(),
  source: text('source', { enum: ['typed', 'csv'] }).notNull(),
  number: text('number'),
  // An invoice's shop: an enabled connector's id, or the household's own label for a shop without one; '' for none.
  shop: text('shop').notNull().default(''),
  orderId: text('order_id').references(() => order.id),
  personId: text('person_id').references(() => person.id, { onDelete: 'set null' }),
  totalC: integer('total_c').notNull(),
  linesJson: text('lines_json').notNull(),
  createdAt: text('created_at').notNull(),
  // What an invoice did, to undo it (philobiblos#45; orders/entries.ts undoEntry): the copies it made and the rows it
  // changed, as ids and the values it found and left. Null: a quote, or an invoice recorded before undo existed.
  undoJson: text('undo_json'),
  // An invoice a person answered is the same as a bookshop's mail counted already (philobiblos#58): that mail's
  // mail_seen.message_id. It counted nothing: the mail did.
  duplicateOf: text('duplicate_of'),
}, (t) => [
  check('order_entry_kind', sql`${t.kind} IN ('quote','invoice')`),
  check('order_entry_source', sql`${t.source} IN ('typed','csv')`),
  check('order_entry_number_invoice', sql`${t.kind} = 'invoice' OR ${t.number} IS NULL`),
  check('order_entry_shop_invoice', sql`${t.kind} = 'invoice' OR ${t.shop} = ''`),
  // An invoice number counts once per shop, whatever its case (a shop's and no shop's are apart).
  uniqueIndex('order_entry_number').on(sql`upper(${t.shop})`, sql`upper(${t.number})`),
  // Whether a mail is taken already (mail/effects.ts maybeMailed): looked up for each mail that may fit.
  index('order_entry_duplicate_of').on(t.duplicateOf),
]);

// Sources ----------------------------------------------------------------
export const share = sqliteTable('share', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id),
  url: text('url'),
  note: text('note'),
  mediaJson: text('media_json').notNull().default('[]'),
  status: text('status', { enum: ['received', 'reading', 'done', 'failed'] }).notNull(),
  foundJson: text('found_json'),
  createdAt: text('created_at').notNull(),
  title: text('title'),
  caption: text('caption'),
  mediaTotal: integer('media_total').notNull().default(0),
  mediaRefused: integer('media_refused').notNull().default(0),
  error: text('error'),
  // The share token it came with (null: the PWA, a session), and when the AI read it: the daily AI reads are counted
  // per person and per token (ai/jobs.ts SHARE_AI).
  tokenId: text('token_id').references(() => shareToken.id, { onDelete: 'set null' }),
  aiReadAt: text('ai_read_at'),
}, (t) => [check('share_status', sql`${t.status} IN ('received','reading','done','failed')`)]);

// What a person decided in the Inbox (M3 e): one row per book of an item, idx -1 for the whole item dismissed.
export const inboxDecision = sqliteTable('inbox_decision', {
  item: text('item').notNull(),
  idx: integer('idx').notNull(),
  decision: text('decision', { enum: ['added', 'skipped', 'dismissed'] }).notNull(),
  personId: text('person_id').references(() => person.id, { onDelete: 'set null' }),
  bookId: text('book_id').references(() => book.id, { onDelete: 'set null' }),
  decidedAt: text('decided_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.item, t.idx] }),
  check('inbox_decision_decision', sql`${t.decision} IN ('added','skipped','dismissed')`),
]);

export const mailSeen = sqliteTable('mail_seen', {
  messageId: text('message_id').primaryKey(),
  kind: text('kind').notNull(),
  parsedJson: text('parsed_json'),
  parserVersion: text('parser_version').notNull(),
  seenAt: text('seen_at').notNull(),
  authJson: text('auth_json'),
  accepted: integer('accepted').notNull().default(0),
});

// Where the mail reader stopped, per folder (ADR 0007): new messages are those after last_uid while uid_validity holds.
export const mailCursor = sqliteTable('mail_cursor', {
  folder: text('folder').primaryKey(),
  uidValidity: integer('uid_validity').notNull(),
  lastUid: integer('last_uid').notNull(),
  configKey: text('config_key').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const shareToken = sqliteTable('share_token', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
  revokedAt: text('revoked_at'),
});

export const sealedSecret = sqliteTable('sealed_secret', {
  key: text('key').primaryKey(),
  ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
  keyId: text('key_id').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const aiRun = sqliteTable('ai_run', {
  id: text('id').primaryKey(),
  job: text('job').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  promptVersion: text('prompt_version').notNull(),
  inputHash: text('input_hash').notNull(),
  outputJson: text('output_json'),
  costC: integer('cost_c'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  error: text('error'),
  // Whose takeaways were in the input (null: nobody's). Turning takeawaysToAi off deletes these runs and what they
  // proposed (src/library/ai-context.ts).
  takeawaysOf: text('takeaways_of').references(() => person.id, { onDelete: 'cascade' }),
  // Whose request it served (a share's sharer, the person a suggestion is for); null for the household's (a book's tags).
  personId: text('person_id').references(() => person.id, { onDelete: 'cascade' }),
  // Tokens the provider counted (input and output, every attempt): the household's daily allowance sums them.
  tokens: integer('tokens').notNull().default(0),
  // A share's run: the share token the share came with (its part of the allowance is counted by it).
  shareTokenId: text('share_token_id').references(() => shareToken.id, { onDelete: 'set null' }),
}, (t) => [index('ai_run_cache').on(t.job, t.promptVersion, t.inputHash), index('ai_run_spend').on(t.provider, t.startedAt)]);

// A person's free sentences (philobiblos#34 slice 7, ADR 0011): what they feel and want to read about, in their own
// words, private to them (a kid's under 13, written by the household's adults, to those adults: knowledge/sentences.ts).
// Who sees one follows from `written_by`: an adult's own are the ones they wrote; a kid's are the ones adults wrote, so
// a person's own words are never shown to anyone while they are a kid, and back when they are an adult again.
export const sentence = sqliteTable('sentence', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  writtenBy: text('written_by').references(() => person.id, { onDelete: 'set null' }),
  text: text('text').notNull(),
  createdAt: text('created_at').notNull(),
  // When its proposals were made (null: the AI is still to read it), and by what: the AI, or plain matching.
  proposedAt: text('proposed_at'),
  proposedBy: text('proposed_by', { enum: ['ai', 'match'] }),
  // The AI run that read it: its stored answer is forgotten with the sentence.
  runId: text('run_id').references(() => aiRun.id, { onDelete: 'set null' }),
}, (t) => [
  index('sentence_person').on(t.personId, t.createdAt),
  check('sentence_proposed_by', sql`${t.proposedBy} IS NULL OR ${t.proposedBy} IN ('ai','match')`),
]);

// What a sentence's reading proposed: a theme by name or a book by title. It counts nowhere (no theme, no backlog row)
// until its person taps it (`taken`); then it is an ordinary theme or backlog candidate.
export const sentenceProposal = sqliteTable('sentence_proposal', {
  id: text('id').primaryKey(),
  sentenceId: text('sentence_id').notNull().references(() => sentence.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['theme', 'title'] }).notNull(),
  // A theme's name, or a book's title.
  name: text('name').notNull(),
  author: text('author'),
  why: text('why'),
  state: text('state', { enum: ['proposed', 'taken', 'dismissed'] }).notNull().default('proposed'),
  decidedAt: text('decided_at'),
}, (t) => [
  index('sentence_proposal_sentence').on(t.sentenceId),
  check('sentence_proposal_kind', sql`${t.kind} IN ('theme','title')`),
  check('sentence_proposal_state', sql`${t.state} IN ('proposed','taken','dismissed')`),
]);

export const jobRun = sqliteTable('job_run', {
  id: text('id').primaryKey(),
  job: text('job').notNull(),
  status: text('status').notNull(),
  detail: text('detail'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  // A scheduled run's period ('YYYY-MM'); null when an admin ran it by hand.
  period: text('period'),
});

// Web Push (push/push.ts): an adult's browsers, at known push services; the application server key is sealed.
export const pushSubscription = sqliteTable('push_subscription', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull().references(() => person.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull(),
  lastSentAt: text('last_sent_at'),
}, (t) => [index('push_subscription_person').on(t.personId)]);

// The scheduler's claim on a period (jobs/schedule.ts): a period runs once, whatever restarts, overlaps or clocks do.
export const jobPeriod = sqliteTable('job_period', {
  job: text('job').notNull(),
  period: text('period').notNull(),
  status: text('status', { enum: ['running', 'retry', 'done', 'gave_up', 'void'] }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  stepsJson: text('steps_json').notNull().default('[]'),
  leaseUntil: text('lease_until'),
  nextTryAt: text('next_try_at'),
  runId: text('run_id').references(() => jobRun.id, { onDelete: 'set null' }),
  updatedAt: text('updated_at').notNull(),
}, (t) => [primaryKey({ columns: [t.job, t.period] }), check('job_period_status', sql`${t.status} IN ('running','retry','done','gave_up','void')`)]);

// The bookshop connectors an admin enabled, each for the version of its file they read (connectors/enabled.ts).
export const connectorEnabled = sqliteTable('connector_enabled', {
  id: text('id').primaryKey(),
  version: text('version').notNull(),
  enabledBy: text('enabled_by').references(() => person.id, { onDelete: 'set null' }),
  enabledAt: text('enabled_at').notNull(),
});
