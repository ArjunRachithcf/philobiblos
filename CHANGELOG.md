# Changelog

Philobiblos follows [semantic versioning](https://semver.org/). Each release's image is published as
`ghcr.io/arjunrachithcf/philobiblos:<version>` and pinned by digest in `contracts/homerslab-app.yaml` and
`docker-compose.yml` ([docs/releasing.md](docs/releasing.md)).

## 0.1.0

The first release. Philobiblos (Greek: lover of books), *what to read next*: a self-hosted app that decides what each
person in a family reads next, so that their knowledge grows in breadth and depth, and turns that into a monthly book
order within a shared budget. It runs as a HomersLab app (Homeward signs people in) or standalone with
`docker compose up`. One image for both (ADR 0001), for linux/amd64 and linux/arm64. It was called Shelf until
2026-11-16; what the rename kept for one release is listed under "Deprecated" below. The product: [docs/spec.md](docs/spec.md);
the decisions: [docs/adr/](docs/adr/).

### Added

- **Library and Backlog**: per person, books with a status (to read, reading, read, abandoned) and a one-line takeaway;
  for kids an emotional map of 14 themes and their feedback. The Backlog is a GitHub-style list with a query bar
  (`is:open is:adult move:deepen price:<30 sort:score`), saved filters and bulk actions; every score opens into its parts.
- **Brain**: each adult's map of ideas, a book contributing to an idea at a layer (intro, core, deep, counterpoint),
  links between ideas, gaps, and proposals that people confirm. Scoring is pure and deterministic; the AI never sets a
  score.
- **This month**: the budget bar, a focus card, two picks per adult (Deepen + Connect by default, fewer when the unread
  pile is high), kids' picks filling the rest of the budget, and the order's progress. A monthly job refreshes on the
  1st and sends a Web Push when the plan is ready.
- **Ordering**: Compose opens the person's own mail app with the order filled in; or a plain list (mail text, printed,
  CSV) for any shop or none, each book marked owned by a tap. Bookshops are connector data an admin enables
  ([docs/connectors.md](docs/connectors.md)). The bookshop's replies are read from a Philobiblos-only mailbox over IMAP
  (app password or XOAUTH2 with the household's own OAuth client, [docs/mail-providers.md](docs/mail-providers.md)),
  signatures checked, quotes and invoices turned into prices and copies; quotes and invoices can also be typed in or
  imported as a CSV. Amounts in the household's own currency, never converted.
- **Inbox and phone share**: posts and screenshots shared from a phone (PWA share target, iOS Shortcut, share tokens
  with a QR code), read by the AI in a sandboxed media worker (images, PDFs, short videos), with the books found
  proposed for adding.
- **AI**: Ollama on the home network by default; Claude only after an admin's opt-in that shows what leaves.
  Versioned prompts and a run log.
- **People and joining** (ADR 0010, ADR 0011): passkey sign-in standalone, Homeward's sign-in under HomersLab; admins,
  adults and kids; invites and join links (expiry, use limit, revocable) whose rules (the household's networks, a
  verified mail domain with a 6-digit code over optional SMTP) only narrow; a waiting list an admin approves. A first
  visit to pick themes, import read books (Goodreads, StoryGraph, CSV, pasted) and write free sentences.
- `philobiblos recover <handle>` in the image, for an adult who lost every passkey.
- Standalone: `docker-compose.yml` (server and a network-less media worker from the same image); HomersLab:
  `contracts/homerslab-app.yaml` (identity contract `homerslab-v2`, `homerslab-v1` still accepted).

### Security

Security comes before polish and features (ADR 0009); the threat model, actor by actor, is
[docs/security.md](docs/security.md).

- **Red-team gate before release.** Six rounds against the merged code (a household insider, an outsider, hostile
  input: mail, shares, PDFs, videos, imports, connectors), each verified finding fixed with its proof of concept kept as
  a regression test (`apps/server/test/gate-*.test.ts` and the worker, media, push and auth suites); merged in
  philobiblos#94. Among the fixes: no admin takeover of another adult through a kid round trip; fresh sign-in for
  every change to people; duplicate `X-HomersLab-*` headers refused; a loopback or gateway address refused as the
  trusted proxy; `PHILOBIBLOS_EGRESS=off` also stops SMTP, IMAP and DKIM lookups; a bookshop's DKIM signature must
  cover the headers that matter on the ARC path too; public mail providers refused as connector domains; the data
  folder 0700 and the database 0600.
- **The media worker** (ADR 0009) runs in its own container without a network, as its own user, as PID 1, with every
  capability dropped. Its child runs under `nowrite`, a seccomp filter built from source in the image that refuses
  every way of changing a file, sockets other than `AF_UNIX`, the inspector's signal and the ways to leave something for
  the next child; ffmpeg is FFmpeg's release pinned by SHA-256 and built with only the demuxers and decoders a phone's
  video needs, reading one file descriptor and nothing else, under `prlimit`. Every Node process runs with
  `--disable-sigusr1`.
- **What stays accepted** is listed in [docs/security.md "Open points"](docs/security.md#open-points), among them: the
  worker's child shares the worker's user (no Landlock or second user without new capabilities), and a few bits (the
  PID counter, cgroup counters) pass from one child to the next; memory pressure could stall the worker (suspected, not
  ruled out); invoices are not bound to an order the household made; under HomersLab the proxy is trusted by its
  address alone until HomersLab's firewall and feedstock format say more, the mail-domain rule waits for Homeward to
  mark addresses verified, and non-ASCII names show as "Someone" until Homeward percent-encodes `X-HomersLab-Name`;
  join links do not open behind the shipped compose file's port until a reverse proxy is named in
  `PHILOBIBLOS_TRUSTED_PROXY` (fail closed); recovery after losing every passkey is the CLI's, never an admin's invite.
- **The image**: base images pinned by digest, built and smoke-tested on GitHub's runners by `release.yml` from `main`,
  published with an SBOM, BuildKit's provenance and a GitHub build-provenance attestation
  (`gh attestation verify oci://ghcr.io/arjunrachithcf/philobiblos@<digest> -R ArjunRachithcf/philobiblos`).

### Deprecated

- The names from Shelf work until 0.2.0, with a warning: `SHELF_*` environment variables (`PHILOBIBLOS_*` wins when both
  are set), the `shelf` command, and the old session cookies (read once and cleared). The database stays
  `data/shelf.sqlite`. See [docs/security.md "The rename from Shelf"](docs/security.md#the-rename-from-shelf).
