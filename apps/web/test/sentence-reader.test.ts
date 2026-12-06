// What the Sentences card says reads a sentence (philobiblos#90): Claude only while it is called at all, plainly paused
// otherwise. Settings are invented.
import { describe, expect, it } from 'vitest';
import type { Settings } from '../src/api';
import { SENTENCE_AI_DAY, sentenceReader } from '../src/sentence-reader';
import { SENTENCE_AI_DAY as SERVER_DAY } from '../../server/src/knowledge/sentences';

type Ai = NonNullable<Settings['ai']>;
const live: Ai = { provider: 'claude', hasClaudeKey: true, leavesAccepted: true, dailyLimit: 200_000, usedToday: 1_000, jobs: { suggest: true } };
const settings = (ai: Partial<Ai> = {}, o: { optIn?: boolean; egress?: boolean } = {}) =>
  ({ ai: { ...live, ...ai }, person: { sentencesToClaude: o.optIn ?? true }, bookData: { openLibrary: true, egress: o.egress ?? true } }) as Settings;

describe('sentenceReader', () => {
  it('Claude is named only while it is called: a key, the list accepted, requests out, the allowance left', () => {
    expect(sentenceReader(settings(), false)).toMatchObject({ toClaude: true, claude: true, line: expect.stringMatching(/^Read by Claude.*leaves this server/) });
    expect(sentenceReader(settings(), false).line).toContain(`at most ${SENTENCE_AI_DAY} a day`);
    for (const [why, s] of [
      ['no key', settings({ hasClaudeKey: false })],
      ['the list not accepted again', settings({ leavesAccepted: false })],
      ['the allowance spent', settings({ usedToday: 200_000 })],
      ['outgoing requests off', settings({}, { egress: false })],
    ] as const) {
      const r = sentenceReader(s, false);
      expect(r.toClaude, why).toBe(true);
      expect(r.line, why).toMatch(/Claude is paused.*nothing leaves/);
      expect(r.line, why).not.toMatch(/^Read by Claude/);
    }
  });

  it('without the opt-in, for a kid, with Ollama or no AI: never Claude', () => {
    expect(sentenceReader(settings({}, { optIn: false }), false)).toMatchObject({ toClaude: false, line: expect.stringMatching(/unless you turn that on/) });
    expect(sentenceReader(settings(), true)).toMatchObject({ toClaude: false, line: expect.stringMatching(/never goes to Claude/) });
    expect(sentenceReader(settings({ provider: 'ollama', ollamaConfigured: true }), false).line).toMatch(/household’s own AI/);
    expect(sentenceReader(settings({ provider: 'none' }), false).line).toMatch(/^No AI reads it/);
    expect(sentenceReader(settings({ jobs: { suggest: false } }), false).line).toMatch(/^No AI reads it/);
    expect(sentenceReader(null, false).line).toMatch(/^No AI reads it/);
  });

  it('the daily number is the server\'s', () => {
    expect(SENTENCE_AI_DAY).toBe(SERVER_DAY);
  });
});
