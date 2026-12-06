// The first admin, the household, an invited adult, signing out and in, on one fresh Philobiblos. Names come from
// seed-sample/household.json (Alex, Sam, Kid 1), all invented.
import { expect, test, type Browser } from '@playwright/test';
import { PORT } from './env';
import { addAuthenticator, expectAccessible, noForeignRequests, setupLink } from './support';

const ORIGIN = `http://localhost:${PORT}`;
test.describe.configure({ mode: 'serial' });

let invite = '';

test('a new Philobiblos asks for its first admin', async ({ page }) => {
  const done = noForeignRequests(page, ORIGIN);
  await page.goto('/');
  await expect(page.getByText('Philobiblos needs its first admin.')).toBeVisible();
  // the button stays: an admin whose passkey a restore lost still gets in once the setup is done
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  await expectAccessible(page, 'sign-in, setup needed');
  done();
});

/** A Goodreads export: its own header, invented books (the review and notes are columns Philobiblos never reads). */
const GOODREADS = [
  'Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies',
  '1,"Harbour Lights of Quillmere","Ines Varga","Varga, Ines",,"=""""","=""""",4,3.9,Quillmere Press,Paperback,320,2019,2018,2025/03/14,2026/01/02,,,read,"A review",,"Notes",1,0',
  '2,"Winter Atlas","Lena Paulsen","Paulsen, Lena",,"=""""","=""""",0,4.1,Quillmere Press,Hardcover,280,2021,2021,,2026/01/02,to-read,to-read (#1),to-read,,,,0,0',
].join('\n');

test('the setup link makes Alex the admin with a passkey, then the household is set up', async ({ page, browser }) => {
  test.slow(); // a long walk: the setup, the first visit, the household, a kid's first visit, join links, two devices
  const done = noForeignRequests(page, ORIGIN);
  await addAuthenticator(page);
  await page.goto(setupLink());
  await expect(page).toHaveURL(`${ORIGIN}/setup`); // the token left the address bar
  await expect(page.getByRole('heading', { name: 'Set up Philobiblos' })).toBeFocused();
  await expectAccessible(page, 'setup');
  await page.getByLabel('Your name').fill('Alex');
  await page.getByRole('button', { name: 'Create a passkey' }).click();
  // The first visit (ADR 0011, philobiblos#34 slice 5): themes, then books read; done, it does not come back
  await expect(page.getByRole('heading', { name: 'Welcome, Alex' })).toBeFocused();
  await expect(page).toHaveURL(`${ORIGIN}/welcome`);
  await expectAccessible(page, 'first visit, themes');
  const history = page.getByRole('button', { name: 'History', exact: true });
  await history.click();
  await expect(history).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Theme', { exact: true }).fill('Lighthouses of Quillmere');
  await page.getByRole('button', { name: 'Add the theme' }).click();
  await expect(page.getByRole('button', { name: 'Remove Lighthouses of Quillmere' })).toBeVisible();
  // Free sentences (slice 7): without AI, plain matching proposes; nothing counts until tapped
  await expect(page.getByText(/No AI reads it: Philobiblos matches it against themes/)).toBeVisible();
  await page.getByLabel('Sentence', { exact: true }).fill('Something calm about history and the sea');
  await page.getByRole('button', { name: 'Propose themes and books' }).click();
  await page.getByRole('button', { name: 'Take the theme History' }).click();
  await expect(page.getByRole('list', { name: 'Proposals' })).toContainText('History · taken');
  await expectAccessible(page, 'first visit, a sentence');
  await page.getByRole('button', { name: 'Next: books you have read' }).click();
  // Imports (philobiblos#34 slice 6): a Goodreads export (its real header, invented rows), then pasted lines. This server
  // lets nothing leave (serve.mjs: PHILOBIBLOS_EGRESS=off), so matching is local and a title alone waits in the Inbox.
  const result = page.getByLabel('What the import did');
  await page.getByLabel('The export or CSV file').setInputFiles({ name: 'goodreads_library_export.csv', mimeType: 'text/csv', buffer: Buffer.from(GOODREADS) });
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(result).toContainText('Goodreads export: 2 books in your library');
  await expect(result).toContainText('Open Library is off on this server');
  await expect(result).toContainText(/Not read, and not kept: .*my review.*private notes/);
  await expectAccessible(page, 'first visit, an import');
  await page.getByRole('radio', { name: 'Paste' }).click();
  await page.getByLabel('ISBNs or titles, one a line').fill('Untold Shores');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(result).toContainText('1 row named no book Philobiblos could tell');
  await page.getByLabel('Title', { exact: true }).fill('A Lantern for the Harbour');
  await page.getByLabel('Author').fill('Ines Varga');
  await page.getByRole('button', { name: 'Mark it read' }).click();
  await expect(page.getByRole('list', { name: 'Marked read' })).toContainText('A Lantern for the Harbour · Ines Varga');
  await expectAccessible(page, 'first visit, books');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'Household' })).toBeVisible();
  await expect(page.getByText('Alex (you)')).toBeVisible();
  // The pasted title that named no book: in Alex's Inbox, added to the library as written
  await page.getByRole('link', { name: 'Inbox' }).click();
  await expect(page.getByRole('heading', { name: '1 book from your import not matched' })).toBeVisible();
  await expectAccessible(page, 'inbox, an import\'s row');
  await page.getByRole('button', { name: 'Add to the library: Untold Shores' }).click();
  await expect(page.getByRole('heading', { name: '1 book from your import not matched' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByText('Untold Shores', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Harbour Lights of Quillmere', { exact: true }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('Nothing leaves this server: its operator turned outgoing requests off')).toBeVisible();
  await page.goto('/household');
  // A household of one (ADR 0011): just you, no family parts, no one waiting
  await expect(page.getByRole('heading', { name: 'You', exact: true })).toBeVisible();
  await expect(page.getByText(/Just you for now/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Waiting to join' })).toHaveCount(0);
  await expectAccessible(page, 'household');

  await page.getByLabel('Name', { exact: true }).fill('Sam');
  await page.getByRole('button', { name: 'Add them' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Sam' })).toContainText('No passkey yet');
  // a second person: the family's parts show
  await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
  await expect(page.getByText(/Just you for now/)).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('Kid 1');
  await page.getByLabel('Role').selectOption('kid');
  await page.getByLabel('Birth year').fill('2021');
  await page.getByRole('button', { name: 'Add the kid' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Kid 1' })).toContainText('Kid · 3–5 years');
  await expect(page.getByRole('button', { name: 'Invite Kid 1 to make a passkey' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Invite Sam to make a passkey' }).click();
  const link = page.getByLabel(/Send it to Sam yourself/);
  await expect(link).toHaveValue(new RegExp(`^${ORIGIN}/enrol#`));
  invite = await link.inputValue();
  await expectAccessible(page, 'household with an invite');
  await expect(page.getByRole('heading', { name: 'Your passkeys' })).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'test-results/household.png', fullPage: true });

  // a phone: no sideways scrolling, still accessible
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/household-phone.png', fullPage: true });
  await expectAccessible(page, 'household on a phone');
  await page.setViewportSize({ width: 1280, height: 720 });

  // reduced transparency: the glass bar turns solid
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  expect(await page.locator('header.bar').evaluate((el) => getComputedStyle(el).backdropFilter)).toBe('none');
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });

  // A join link (ADR 0011). The e2e server sees every browser from loopback, as Philobiblos behind a proxy or Docker's
  // published port does: loopback is refused as a home network, the page says links wait for the trusted proxy
  // (slice 3), and a link made for another network does not open here, with nothing of the household shown.
  await page.getByRole('region', { name: 'A link for Sam' }).getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('Join links wait for the trusted proxy.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make a join link' })).toBeDisabled();
  await page.getByLabel('A range, such as 192.0.2.0/24').fill('127.0.0.0/8');
  await page.getByRole('button', { name: 'Add the range' }).click();
  await expect(page.getByRole('alert')).toContainText('127.0.0.0/8 is loopback');
  await page.getByLabel('A range, such as 192.0.2.0/24').fill('192.0.2.0/24');
  await page.getByRole('button', { name: 'Add the range' }).click();
  await expect(page.getByRole('button', { name: 'Remove 192.0.2.0/24' })).toBeVisible();
  await page.getByRole('button', { name: 'Make a join link' }).click();
  const joinField = page.getByLabel(/Send it yourself; it lets 5 people ask/);
  await expect(joinField).toHaveValue(new RegExp(`^${ORIGIN}/join#`));
  const joinUrl = await joinField.inputValue();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectAccessible(page, 'household with a join link');
  const joiner = await (await browser.newContext()).newPage();
  const joinDone = noForeignRequests(joiner, ORIGIN);
  await joiner.goto(joinUrl);
  await expect(joiner).toHaveURL(`${ORIGIN}/join`); // the token left the address bar
  await expect(joiner.getByRole('alert')).toContainText('This link does not open here.');
  await expect(joiner.getByRole('button', { name: 'Try again' })).toHaveCount(0); // final, not a hiccup
  await expect(joiner.locator('body')).not.toContainText(/Alex|Sam|Kid 1/);
  await expectAccessible(joiner, 'join, not here');
  joinDone();

  // An adult runs a kid's first visit from Settings: the kids' themes of their age band (Kid 1: 3–5 years)
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'For Kid 1' }).click();
  await expect(page.getByRole('heading', { name: 'Themes and books for Kid 1' })).toBeFocused();
  const friendship = page.getByRole('button', { name: 'Friendship', exact: true });
  await friendship.click();
  await expect(friendship).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Themes for Kid 1' }).getByRole('button')).toHaveCount(14);
  await expect(page.getByRole('heading', { name: 'In your words, for Kid 1' })).toBeVisible();
  await expectAccessible(page, 'first visit for a kid');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  await expectAccessible(page, 'sign-in');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByText('Alex (you)')).toBeVisible();

  // another device: Alex's own one-time link, then a passkey there
  await expect(page.getByRole('button', { name: 'Invite Sam to make a passkey' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a passkey on another device' }).click();
  const own = page.getByLabel(/Open it on the other device/);
  await expect(own).toHaveValue(new RegExp(`^${ORIGIN}/enrol#`));
  const ownLink = await own.inputValue();
  const other = await (await browser.newContext()).newPage();
  await addAuthenticator(other);
  await other.goto(ownLink);
  await expect(other.getByRole('heading', { name: 'Welcome, Alex' })).toBeVisible();
  await other.getByRole('button', { name: 'Create a passkey' }).click();
  await expect(other.getByText('Alex (you)')).toBeVisible();
  await expect(other.getByRole('button', { name: /Remove the passkey/ })).toHaveCount(2);
  await expectAccessible(other, 'household with two passkeys');

  // sign out everywhere: both browsers are signed out
  other.once('dialog', (d) => void d.accept());
  await other.getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(other.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  done();
});

test('Sam makes a passkey from the invite and sees the household, without the admin\'s controls', async ({ browser }) => {
  const page = await (await (browser as Browser).newContext()).newPage();
  await addAuthenticator(page);
  await page.goto(invite);
  await expect(page.getByRole('heading', { name: 'Welcome, Sam' })).toBeVisible();
  await expectAccessible(page, 'enrol');
  await page.getByRole('button', { name: 'Create a passkey' }).click();
  // Sam skips the first visit: an empty, working household
  await expect(page.getByRole('heading', { name: 'Welcome, Sam' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByText('Sam (you)')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Add someone' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  // the link worked once
  const again = await (await (browser as Browser).newContext()).newPage();
  await again.goto(invite);
  await expect(again.getByRole('alert')).toContainText('unknown, used or expired');
});

test('reduced motion is honoured; the phone layout is accessible', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  await page.screenshot({ path: 'test-results/sign-in-phone.png' });
  expect(await page.evaluate(() => window.HL.still())).toBe(true);
  const scroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(scroll).toBe(true);
  await expectAccessible(page, 'sign-in on a phone');
});
