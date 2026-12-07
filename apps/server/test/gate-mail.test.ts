// The first security gate's hostile-mail findings (~/.cache/gate-hostile's PoCs as regression tests): ARC vouches only
// for what the shop itself signed, DNS asks only about the signers that could vouch, a connector's mail domain is never a
// public provider's, and a connector that names its senders takes orders and invoices only from them.
import { sealMessage } from 'mailauth';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import { describe, expect, it } from 'vitest';
import { readConnector } from '../src/connectors/load';
import { shippedPublicMailDomainsFile } from '../src/config';
import { classify, mailRules } from '../src/mail/parse';
import { verifyBookshopMail } from '../src/mail/verify';
import { HOUSEHOLD, QUILLMERE, SEALERS, SHOPS, evil, forwarder, message, resolver, sealed, signed } from './mailkit';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const verify = (raw: Buffer, r = resolver) => verifyBookshopMail(raw, { shops: SHOPS, arcSealers: SEALERS, recipients: HOUSEHOLD, resolver: r });
const toSomeoneElse = (body?: string) => Buffer.from(message({ body, subject: 'Re: Book order, December 2026' }).toString().replace('To: shelf.household@example.org', 'To: someone@elsewhere.example'));
const VOUCH = 'forwarder.example; dkim=pass header.d=quillmere.example header.i=@quillmere.example';

describe('gate (hostile M1): over ARC, the shop\'s own signature must cover what Philobiblos reads', () => {
  it('a genuine shop mail to someone else, a Cc to the household added, forwarded by a trusted sealer: refused', async () => {
    const orig = await signed(toSomeoneElse(), 'quillmere.example', undefined, { headerList: 'from:to:subject:date:message-id:mime-version:content-type' });
    const tampered = Buffer.from(orig.toString().replace('\r\nSubject: Re:', '\r\nCc: shelf.household@example.org\r\nSubject: Re:'));
    expect(await verify(tampered)).toMatchObject({ accepted: false });
    const r = await verify(await sealed(tampered, 'forwarder.example', VOUCH));
    expect(r).toMatchObject({ accepted: false, reason: expect.stringMatching(/does not cover cc/) });
  });
  it('a shop signature over part of the body (l=), text appended, forwarded by a trusted sealer: refused', async () => {
    const orig = await signed(message({ body: 'Dear customer,\r\nThanks' }), 'quillmere.example', undefined, { maxBodyLength: 10 });
    const tampered = Buffer.from(orig.toString().replace('Thanks', 'Thanks\r\nAuthor: X / Title: Injected / ISBN: 9780000000002 / Price: CHF 1.00'));
    const r = await verify(await sealed(tampered, 'forwarder.example', VOUCH));
    expect(r).toMatchObject({ accepted: false, reason: expect.stringMatching(/part of the body/) });
  });
  it('a lying seal below an honest trusted one vouches for nothing', async () => {
    const raw = message();
    const s1 = await sealMessage(raw, { signingDomain: 'evil.example', selector: 'arc', privateKey: evil.privateKey, authResults: 'evil.example; dkim=pass header.d=quillmere.example header.i=@quillmere.example', cv: 'none' });
    const m1 = Buffer.concat([s1, raw]);
    const s2 = await sealMessage(m1, { signingDomain: 'forwarder.example', selector: 'arc', privateKey: forwarder.privateKey, authResults: 'forwarder.example; dkim=none; arc=pass', cv: 'pass' });
    expect(await verify(Buffer.concat([s2, m1]))).toMatchObject({ accepted: false });
  });
  it('a genuine forward of the shop\'s fully signed mail still counts', async () => {
    expect(await verify(await sealed(await signed(message()), 'forwarder.example', VOUCH))).toMatchObject({ accepted: true });
  });
});

describe('gate (hostile L1, L4): DNS asks only about signers that could vouch; the Inbox reason names no sealer', () => {
  it('a forged shop mail signed for ten domains its sender picked makes no lookup of them', async () => {
    const raw = message();
    const r0 = await dkimSign(raw, { signatureData: Array.from({ length: 10 }, (_, i) => ({ signingDomain: `t${i}.evil.example`, selector: `read-at-${i}`, privateKey: evil.privateKey })) });
    const asked: string[] = [];
    const r = await verify(Buffer.concat([Buffer.from(r0.signatures), raw]), async (n) => { asked.push(n); throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); });
    expect(r.accepted).toBe(false);
    expect(asked.filter((n) => n.includes('evil.example'))).toEqual([]);
  });
  it('a seal by an untrusted provider is refused in fixed words', async () => {
    const r = await verify(await sealed(message(), 'evil.example', 'evil.example; dkim=pass header.d=quillmere.example'));
    expect(r.accepted).toBe(false);
    expect(r.reason).not.toContain('evil');
  });
});

const EXAMPLE = readFileSync(fileURLToPath(new URL('../../../connectors/quillmere/connector.yaml', import.meta.url)), 'utf8');

describe('gate (hostile M2): a connector\'s mail domain is never a public provider\'s; named senders are the only ones', () => {
  it('a household connector on gmail.com (or signed by it) is refused at load', () => {
    const gmail = EXAMPLE.replaceAll('quillmere.example', 'gmail.com');
    expect(readConnector(Buffer.from(gmail), 'quillmere')).toMatchObject({ problem: expect.stringMatching(/public mail provider/) });
  });
  it('the shipped list is found where it ships (also from the bundled dist/, which is one folder shallower than src/connectors/)', () => {
    // The first version resolved it from src/connectors/; bundled, that pointed outside the repository and every
    // connector with mail became unusable (caught by the end-to-end run).
    expect(shippedPublicMailDomainsFile()).toBe(fileURLToPath(new URL('../../../mail-providers/public-domains.txt', import.meta.url)));
    expect(readFileSync(shippedPublicMailDomainsFile(), 'utf8')).toMatch(/^gmail\.com$/m);
  });
  it('with invoice and order senders named, the same subject from another address of the shop is no invoice or order', () => {
    const c = { ...QUILLMERE, mail: { ...QUILLMERE.mail!, invoice: { ...QUILLMERE.mail!.invoice!, senders: ['invoices@quillmere.example'] }, shop: { ...QUILLMERE.mail!.shop!, senders: ['shop@quillmere.example'] } } };
    const r = mailRules(c);
    const subject = 'Ihre Quillmere-Rechnung Nr. 4242424';
    expect(classify(r, 'invoices@quillmere.example', subject)).toEqual({ kind: 'invoice', number: '4242424' });
    expect(classify(r, 'someone@quillmere.example', subject)).toEqual({ kind: 'other' });
    expect(classify(mailRules(QUILLMERE), 'someone@quillmere.example', subject)).toEqual({ kind: 'invoice', number: '4242424' });
  });
  it('a named sender must be at one of its mail domains', () => {
    const text = EXAMPLE.replace(/(\n {2}invoice:\n)/, '$1    senders: [billing@elsewhere.example]\n');
    expect(text).toContain('billing@elsewhere.example');
    expect(readConnector(Buffer.from(text), 'quillmere')).toMatchObject({ problem: expect.stringMatching(/sender billing@elsewhere\.example/) });
  });
});
