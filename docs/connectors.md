# Bookshops and mail providers

Philobiblos works with any bookshop and any mail provider (philobiblos#27). A bookshop is a **connector**: a file of
data that says who the shop mails from, how its mails read and where its prices are. Nothing in Philobiblos's code
names a shop, a mail provider or a currency, nor holds the words a shop's mail is written in (its reply markers, its
totals, its month names): those are the connector's, and the currency is the household's (an architecture test,
`apps/server/test/architecture.test.ts`, keeps it so).

## Choosing a bookshop

Settings → **Bookshops** lists the connectors: the ones that ship with Philobiblos (`connectors/` in this repository)
and the household's own (`PHILOBIBLOS_CONNECTORS_DIR`, a read-only folder). For each, Settings shows what it allows:

- the mail domains whose mail counts, and the domains whose DKIM signature counts (exact names: a subdomain is
  another sender; a signing domain must share its organizational domain with one of the mail domains, so
  `mail.quillmere.example` may sign for `quillmere.example`, but a shared sending service's domain never can);
- the addresses its quotes and confirmations come from;
- the one host its price lookup asks, and what it sends there: a book's title and first author, or its ISBN alone;
- the address Compose writes to, unless *Where orders go* names another.

A connector counts for nothing until an **admin enables** it there, with a sign-in of the last few minutes. Only then
does its mail count, its price host join the egress allowlist, and Compose know its address. The enabling holds for
that version of the file (its SHA-256): when the file changes, the connector allows nothing until an admin enables it
again. Two enabled connectors never share a mail domain. Turning one off takes effect at once.

Under HomersLab, where Philobiblos has no sign-in of its own, enabling is refused until HomersLab tells Philobiblos that
the person signed in recently (ArjunRachithcf/homeward#253; ADR 0011): until then, connectors are enabled in standalone
mode only, and Settings says so next to the Enable button, which stays off.

A connector counts only in the **household's currency** (Settings → Currency): its amounts are read as the household's,
so one whose `locale.currency` is another cannot be enabled, and nothing is converted. Choose the currency first (or set
`PHILOBIBLOS_CURRENCY` before the first start); while a connector is enabled, the household's currency cannot change to
another, and a change turns every connector off (enable yours again, in the new currency). Here too Settings says why,
next to the Enable button.

The files are **read once, at start**. A file edited while Philobiblos runs shows as changed only after a restart, and
then counts for nothing until an admin enables it again; a new folder appears after a restart too.

**Egress under HomersLab.** A connector's price host is data, not part of Philobiblos's HomersLab manifest
(`contracts/homerslab-app.yaml`), so HomersLab cannot list it. Philobiblos's own egress allowlist holds it only while
the connector is enabled, checked at each request; HomersLab does not yet enforce egress per host for connector hosts
(ArjunRachithcf/homeward#255).

The example that ships, **Quillmere Books** (`connectors/quillmere/`), is invented: its domain is under `.example`, so
enabling it changes nothing real. It is the template for a real shop.

## Without a connector

A shop whose mail Philobiblos does not read (no connector, or no mail at all) still works: on **This month**, *Record a
quote or an invoice* takes what the shop answered for the month's order (prices, books it cannot deliver) once the order
was composed, or an invoice of what was bought, typed a book a row or imported as a CSV (any shop's export, or one you
write: a header row with `isbn`, `title`, `author`, `qty`, `price`, `available`, `for`; other columns are left out).
**Check** shows which book each row names and which are new before anything changes; **Record** has the effects the
shop's mail would have had: copies owned, the order's lines quoted or delivered. An invoice names its shop (an enabled
connector, or your own name for another shop), and its number counts once for that shop, whether typed, imported or
read from that connector's mail. Save a CSV as UTF-8 ("CSV UTF-8" in a spreadsheet): another encoding is refused. The rules are in `contracts/connectors.md` ("Typed in or imported").

No shop at all, or one with no e-mail address: **Make a plain list** instead of Compose. The list holds the books only
(title, authors, ISBN, the estimate), never the delivery address or anyone's name: **Open in your mail app** writes it to
no one (choose the shop there), **Print the list** prints it alone, and **Download the CSV** saves it with the columns an
invoice imports, so the same file with the prices paid filled in records what you bought. When you have bought a book
and there is no invoice to record, tap **Owned** under *Bought*: it goes to the library (a copy, the line delivered), and
**Undo** takes it back. If the shop's invoice comes later (read from its mail, typed in or imported, within 60 days), it takes the
tap's copy and its price paid, never a second copy; Undo is then gone, as for any invoice's copy. The rules are in
`contracts/connectors.md` ("No-shop mode").

## Upgrading from M3

Before M4, one bookshop was built into Philobiblos, with its mail domains, its price host and a default ARC sealer for
one mail provider. M4 removes all three, so after the upgrade the mail and price jobs say `blocked`, and a forwarded
mail whose DKIM signature broke shows as "not verified", until you:

1. **Put your shop's connector in `PHILOBIBLOS_CONNECTORS_DIR`**: a folder `<id>/connector.yaml` written like
   `connectors/quillmere/connector.yaml` (see *Adding a bookshop* below), mounted read-only. Restart Philobiblos.
2. **Enable it** in Settings → Bookshops, as an admin, with a fresh sign-in, after reading what it allows.
3. **Set `PHILOBIBLOS_MAIL_ARC_SEALERS`** to your forwarding provider's ARC sealing domain, if your mail is forwarded
   (see *Mail providers* below). There is no default any more: without it, only mail whose own DKIM signature survives
   the forward counts.

Mail already read stays as it was; the next mail run reads new mail with the connector's words.

The household's currency is the one its amounts were in before M4: the upgrade writes it into its settings, and
Settings → Currency shows it with the unknown price (25 of it, as before). Your connector's `locale.currency` must be
that one; if it is another, choose that currency in Settings first, then enable the connector (a currency change turns
every connector off, so one enabled in slice 1 of M4 is enabled again).

## Adding a bookshop

A new shop is a folder `connectors/<id>/` with:

- `connector.yaml`, following `contracts/connector.schema.json`;
- `fixtures/*.yaml`, **invented** mails and pages in the shop's layouts (never a real mail: names, titles, addresses and
  numbers are made up).

`apps/server/test/connector-fixtures.test.ts` runs every fixture through the same path a real mail takes: signed as
the shop with a test key, the strict header block, the sender and DKIM checks against that connector alone, the size
limits, then the parsers with the connector's words, and its words over hostile text to keep every match linear. For
each connector it also checks what no connector can loosen: each of its mails unsigned, with one byte changed, signed by
another domain, signed over part of its body (`l=`), with a line in its headers that is no header field, addressed to
someone else, or over the size limit is refused; its price host is never asked at a private address. A connector pull
request is data and fixtures only; it needs no code, and these tests run on it unchanged.

A connector pull request, step by step:

1. Copy `connectors/quillmere/` (a shop with its own mail layouts) or `connectors/larkspur/` (a shop read through its
   markup) to `connectors/<id>/`, and write its `connector.yaml` in the shop's words.
2. Write a fixture for each kind of mail and page it reads, **invented**: the shop's layout, made-up names, titles,
   addresses and numbers (never a real mail). Each fixture names the sender, the subject,
   the text (or HTML, or an invoice's rows) and what Philobiblos should read from it (`expect`).
3. Run `pnpm test:unit`. Besides the fixtures, `architecture.test.ts` checks that the shop's names and hosts appear
   nowhere in the core, and `connectors.test.ts` that the schema still refuses every key it does not name, at every
   depth: a pull request that needs a change outside `connectors/<id>/` is not a connector pull request.

For a shop only your household uses, put the folder in your own `PHILOBIBLOS_CONNECTORS_DIR` instead (in Docker: a
folder of its own, never the repository's `connectors/`, which a rebuild bakes into the image as connectors that ship;
mount it read-only, e.g. `./household-connectors:/connectors:ro,Z`, and set `PHILOBIBLOS_CONNECTORS_DIR=/connectors`).
Its id may not be one that ships. Its mail domains can never be a public mail provider's, or a subdomain of one
(`mail-providers/public-domains.txt`, regional names and relay services included: anyone has an address there), and it may name the only addresses its orders and invoices come from (`mail.shop.senders`,
`mail.invoice.senders`, each at one of its mail domains): then mail from the shop's other addresses is neither.

### What a connector holds

```yaml
schema: 1
id: quillmere                 # its folder's name
name: Quillmere Books
locale: { currency: CHF, language: de }     # ISO 4217: it counts only while this is the household's currency; the
                                            # order letter Compose writes to it is in its language (locales/), else
                                            # in the household's (PHILOBIBLOS_LOCALE), else English
money: { before: [CHF, Fr.], after: [CHF] }    # how amounts are written: "CHF 19.90", "19.90 CHF" (its currency's decimals, grouped or not)
#  decimal: '.'                                # optional (needed in a currency with three decimals): its decimal mark
#  groups: [',', "'"]                          # optional: its thousands groups; ' ' only if listed (else "12 500" is refused)
mail:
  domains: [quillmere.example]                 # From (and Sender) domains, exact
  dkim_domains: [quillmere.example]            # optional: the signing domains that count (default: domains)
  reply: { separators: [...], header_labels: [...], attribution_starts: [...], attribution_verbs: [...] }
  summary: [total, gesamt*, ...]               # lines whose amount is no book's; `*` = any word beginning so
  unavailable: [not in stock, ...]
  quote: { senders: [...], labels: { author: [...], title: [...], isbn: [...], price: [...], delivery: [...] },
           confirm_phrases: [...], order_number_labels: [...] }
  shop: { online_order_subjects: ['… ({number})'], click_collect_subjects: [...], book_kinds: [...], skip_kinds: [...],
          by: von, ean_label: EAN }        # optional senders: [...]: the only addresses its orders come from
  invoice: { subjects: ['… Nr. {number}'], unit: ST, total_words: [...], postage_words: [...] }   # optional senders: [...]
order: { to: orders@quillmere.example }
prices:
  kind: search_tiles
  url: https://www.quillmere.example/suche?sq={query}
  article: { path: /shop/home/artikeldetails/, id_prefix: A, id_digits: [6, 14] }
  print_formats: [...]
  want_languages: [...]
  other_languages: [...]
  availability: { phrases: [...], joiners: [...], units: [...] }
```

Every section but `schema`, `id`, `name`, `locale` and `money` is optional: a shop without a price lookup leaves out
`prices`, one whose mail Philobiblos does not read leaves out `mail`. In `mail`, only `domains` is needed; a connector
with `quote`, `shop` or `invoice` layouts also needs `reply`, `summary` and `unavailable` (so the household's quoted
request is never read).

### A shop read through its markup

Many shops put schema.org markup (JSON-LD) in their order and invoice mails and on their product pages. A connector
can say so, and then needs no words of its own. **Larkspur Books** (`connectors/larkspur/`, invented, in euros) is the
example:

```yaml
mail:
  domains: [larkspur.example]
  markup: true                 # its signed mail's schema.org Order and Invoice markup counts
prices:
  kind: jsonld                 # its search page's schema.org Product markup
  url: https://shop.larkspur.example/search?q={query}
```

With `markup: true`, a verified mail of that connector that none of its own layouts recognises (no subject template,
not from a quote sender) is read for one schema.org `Order` (its lines are kept, as a web order's; an order whose
`orderStatus` is not processing or payment due, such as a cancellation or a shipping update, is no new order) or one
`Invoice` (a copy per unit, owned, as a PDF invoice makes; the one Order it references, also by a local `@id`, is its own,
and an invoice for an order whose status is not processing, payment due, in transit, pickup available or delivered, as a string or an `@id`, makes no copies). Settings shows that it counts. Each book is an offer's product: its name,
first author, ISBN or GTIN-13, quantity and price. Philobiblos **fails closed**: an amount in another currency than
the connector's, or with none, a price that is not plain digits with a `.` for decimals, a book without a title or a
price, an ISBN that is neither 13 digits nor an ISBN-10 whose check digit holds (that one is read as its ISBN-13), a
quantity above 99, an amount above 10,000,000,000 or a fraction of a unit in a currency without decimals, more than one order in a mail, more markup than Philobiblos reads (a ninth
block, a block over 256 K characters, an unclosed one, one that is not JSON, more than 500 nodes in all, an HTML part
cut short): none of it is read rather than a part, or an invoice without a number Philobiblos can
keep (each shop's invoice number counts once), or whose stated total is not the sum of its lines, makes the mail an unknown layout that changes
nothing. A product that is no book (no ISBN, not a `Book`) is a line that is no book. Only blocks under the schema.org
context count; nothing in them is followed, run or stored.

`prices.kind: jsonld` asks the search URL as `search_tiles` does and reads only its Product markup: the Book or
Product whose name is the title and whose author holds the first author's surname, never an e-book or an audiobook,
its offers in the connector's currency, the cheapest; a page with more markup than is read gives no price. Its availability is one of schema.org's values, shown in a few fixed words.

**By ISBN.** A jsonld URL may hold `{isbn}` instead of `{query}`, for an ISBN metadata source with prices or a shop that
looks books up by ISBN: `url: https://isbn.lookup.example/book?isbn={isbn}`. It is then asked with a book's ISBN-13 and
nothing else (a book without an ISBN is not asked), and the product read is the one that carries that ISBN (its GTIN-13
or ISBN; an ISBN-10 counts as its ISBN-13), whatever its name: another edition's ISBN, or none, is never the book. Such a
connector may have no `mail` and no `order` at all: it is a price source and nothing else, enabled like any connector,
and Settings says that it sends the ISBN. **Marginalia Index** (`connectors/marginalia/`, invented, in euros) is the
example: a connector of `schema`, `id`, `name`, `locale`, `money` and `prices` alone.

### What a connector cannot do

A connector is **data only**, and it cannot loosen a rule of the core:

- **No code and no regular expressions.** Every word is a literal; the patterns are fixed shapes in
  `apps/server/src/connectors/text.ts`, each word escaped into them, so matching stays linear whatever the words are.
  A `*` is allowed only at the end of a summary or invoice word, and `{number}`, `{query}` and `{isbn}` only where the
  schema puts them.
- **Exact hosts.** Domains and hosts are lowercase names with at least two labels, never an address, a wildcard, a
  port or credentials. The price URL is https on the default port, and the search words (or the ISBN) fill only its
  query string. Its host is asked only at public addresses, every address it resolves to checked, even when it is the
  name of the household's own Ollama.
- **No new settings.** Every object of the schema refuses keys it does not name: a connector cannot allow unsigned
  mail, a private address, a redirect to another host or another mail size.
- **Plain YAML.** No aliases, anchors, tags, merge keys or duplicate keys; at most 64 KB; a plain file in a plain
  folder (a symbolic link is refused); UTF-8. No control, format or other invisible characters in its words (`\p{Cf}` and
  `\p{Default_Ignorable_Code_Point}`: a right-to-left override would show a name reversed in Settings; a zero-width
  space, a combining grapheme joiner, a Hangul filler or a variation selector would make a phrase that never matches).
- **A known currency.** `locale.currency` is an ISO 4217 code the server knows, and the connector counts only while it is
  the household's currency.
- **Markup only as data.** `markup` and `kind: jsonld` read schema.org JSON-LD blocks (at most 8, 256 K characters
  each, 500 nodes in all; beyond a limit, none of it counts); only real `<script>` tags outside HTML comments; a block
  under another vocabulary is no markup, and no link in one is followed.
- **Aligned signers.** A signing domain in `dkim_domains` shares its organizational domain with one of `domains`: the
  registrable name by the Public Suffix List, its private part too (two names under `github.io` or `co.uk` are two
  organizations). The list is the one in the `tldts` package, pinned exactly and updated by a reviewed pull request; a
  U-label and its A-label are one name, nothing else IDNA would map is.
- **Bounded.** At most 32 words in a list, 60 characters a word, 8 domains, 16 subjects.

A file that breaks any of these is listed in Settings with its reason and can never be enabled. Every mail still goes
through every check of `contracts/connectors.md`: DKIM (or a trusted forwarder's ARC seal), the strict header block,
the household as recipient, the size limits, no stored text, links never followed.

## Mail providers

Philobiblos reads one mailbox used for nothing else, over IMAP with TLS from the first byte, with an app password
(`PHILOBIBLOS_IMAP_HOST`, `PHILOBIBLOS_IMAP_USER`, `PHILOBIBLOS_IMAP_PASSWORD`) or, for a provider that refuses passwords
over IMAP, with XOAUTH2 and an OAuth client of your own (`PHILOBIBLOS_IMAP_AUTH=xoauth2`). Any provider that offers IMAP
works, self-hosted included. Your own mail account forwards only the bookshop's mail there with a filter. Which way to
sign in for Gmail, Microsoft, Fastmail, mailbox.org, a server of your own or Proton Mail through Bridge, and how to
register the OAuth client: `docs/mail-providers.md`.

A forward sometimes breaks the shop's DKIM signature. Philobiblos then accepts the mail only if your forwarding
provider sealed it with ARC and you named that provider's sealing domain in `PHILOBIBLOS_MAIL_ARC_SEALERS`
(comma-separated). No provider is assumed: by default the list is empty, and only mail whose own DKIM signature
survives counts. The sealing domain is the `d=` of the newest `ARC-Seal` header in a forwarded mail; look it up in one
before you set it.
