// The second security gate's hostile-mail findings (~/.cache/gate2-hostile's PoCs as regression tests): over ARC,
// every DKIM-Signature of the shop's domain must cover what Philobiblos reads (a forged extra one with a full h= used
// to be enough), bound to the one the seal names (header.b); a connector's domain is never a public provider's or one
// of its subdomains.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sealMessage } from 'mailauth';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import { describe, expect, it } from 'vitest';
import { readConnector } from '../src/connectors/load';
import { verifyBookshopMail } from '../src/mail/verify';
import { HOUSEHOLD, SEALERS, SHOPS, evil, forwarder, message, resolver, sealed, signed } from './mailkit';

const verify = (raw: Buffer) => verifyBookshopMail(raw, { shops: SHOPS, arcSealers: SEALERS, recipients: HOUSEHOLD, resolver });
const toSomeoneElse = () => Buffer.from(message({ subject: 'Re: Book order, December 2026' }).toString().replace('To: shelf.household@example.org', 'To: someone@elsewhere.example'));
const FULL = 'from:to:cc:subject:date:message-id:mime-version:content-type';
const FORGED = (d = 'quillmere.example') => `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${d}; s=nope; h=${FULL}; bh=AAAA; b=AAAA\r\n`;
const VOUCH = 'forwarder.example; dkim=pass header.d=quillmere.example header.i=@quillmere.example';
/** The shop's genuine mail to someone else, its signature without Cc, a Cc to the household added after. */
async function ccAdded() {
  const orig = await signed(toSomeoneElse(), 'quillmere.example', undefined, { headerList: 'from:to:subject:date:message-id:mime-version:content-type' });
  return Buffer.from(orig.toString().replace('\r\nSubject: Re:', '\r\nCc: shelf.household@example.org\r\nSubject: Re:'));
}
/** The shop's mail as a forwarder changed it (a footer added): its DKIM no longer passes here, only the seal vouches. */
const footed = (raw: Buffer) => Buffer.concat([raw, Buffer.from('-- \r\nForwarded by your mail provider\r\n')]);
const bOf = (raw: Buffer) => /DKIM-Signature:[\s\S]*?\bb=([^;]+)/.exec(raw.toString())![1]!.replace(/\s+/g, '');

describe('gate round 2 (hostile 1): over ARC, every signature of the shop\'s domain must cover what is read', () => {
  for (const variant of ['evil-key', 'garbage-b', 'mixed-case-d'] as const) {
    it(`a second, forged DKIM-Signature of the shop with a full h= vouches for nothing (${variant})`, async () => {
      const tampered = await ccAdded();
      const forged = variant === 'evil-key'
        ? (await dkimSign(tampered, { signatureData: [{ signingDomain: 'quillmere.example', selector: 'mail', privateKey: evil.privateKey, headerList: FULL }] })).signatures
        : FORGED(variant === 'mixed-case-d' ? 'QuillMere.Example' : 'quillmere.example');
      const fwd = await sealed(Buffer.concat([Buffer.from(forged), tampered]), 'forwarder.example', `${VOUCH}; dkim=fail header.d=quillmere.example`);
      expect(await verify(fwd)).toMatchObject({ accepted: false, reason: expect.stringMatching(/does not cover cc/) });
    });
  }
  it('a genuine signature under l=, the body grown, and a forged full one: refused', async () => {
    const orig = await signed(message({ body: 'Dear customer,\r\nThanks' }), 'quillmere.example', undefined, { maxBodyLength: 10 });
    const tampered = Buffer.from(orig.toString().replace('Thanks', 'Thanks\r\nAuthor: X / Title: Injected / ISBN: 9780000000002 / Price: CHF 1.00'));
    const forged = FORGED().replace(FULL, `${FULL}:content-transfer-encoding`.replace(':cc', ''));
    const fwd = await sealed(Buffer.concat([Buffer.from(forged), tampered]), 'forwarder.example', VOUCH);
    expect(await verify(fwd)).toMatchObject({ accepted: false, reason: expect.stringMatching(/part of the body/) });
  });
  it('a forged signature added after the seal (outside its h=) refuses the mail too', async () => {
    const raw = await ccAdded();
    const seal = await sealMessage(raw, { signingDomain: 'forwarder.example', selector: 'arc', privateKey: forwarder.privateKey, authResults: VOUCH, cv: 'none', headerList: FULL } as never);
    expect(await verify(Buffer.concat([Buffer.from(FORGED()), seal, raw]))).toMatchObject({ accepted: false });
  });
  it('a DKIM-Signature that cannot be read refuses the mail (fail closed)', async () => {
    const good = footed(await signed(message()));
    const fwd = await sealed(Buffer.concat([Buffer.from('DKIM-Signature: d=quillmere.example; d=quillmere.example\r\n'), good]), 'forwarder.example', VOUCH);
    expect(await verify(fwd)).toMatchObject({ accepted: false, reason: expect.stringMatching(/cannot be read/) });
  });
  it('bound to the signature the seal names (header.b): the shop\'s own counts, another refuses', async () => {
    const good = footed(await signed(message()));
    const b = bOf(good).slice(0, 12);
    expect(await verify(await sealed(good, 'forwarder.example', `${VOUCH} header.b=${b}`))).toMatchObject({ accepted: true, via: 'arc' });
    expect(await verify(await sealed(good, 'forwarder.example', `${VOUCH} header.b=AAAAAAAAAAAA`))).toMatchObject({ accepted: false, reason: expect.stringMatching(/not in the mail/) });
  });
  it('two genuine signatures of the shop, both whole (a key rotation): still counts', async () => {
    const once = await signed(message());
    const twice = footed(await signed(once));
    expect(await verify(await sealed(twice, 'forwarder.example', VOUCH))).toMatchObject({ accepted: true, via: 'arc' });
  });
});

const EX = readFileSync(fileURLToPath(new URL('../../../connectors/quillmere/connector.yaml', import.meta.url)), 'utf8');
describe('gate round 2 (hostile 4): public providers, their regional names, relays, and their subdomains', () => {
  it('each is refused as a connector\'s mail domain', () => {
    for (const d of ['outlook.it', 'outlook.es', 'hotmail.ch', 'live.ch', 'yahoo.ca', 'gmx.fr', 'mozmail.com', 'passmail.net', 'simplelogin.com', 'privaterelay.appleid.com', 'someone.fastmail.com', 'mail.gmail.com']) {
      expect(readConnector(Buffer.from(EX.replaceAll('quillmere.example', d)), 'quillmere'), d).toMatchObject({ problem: expect.stringMatching(/public mail provider/) });
    }
  });
});
