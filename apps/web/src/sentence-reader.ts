// What reads a free sentence, as the Sentences card says it (philobiblos#34 slice 7, #90): the household's own AI
// (Ollama), plain matching, or Claude, only for an adult's own once they turned on "Sentences to Claude" (a kid's never).
// Claude is named as the reader only while it is called at all (ai/model.ts modelFor, ai/spend.ts): a key, an admin's
// acceptance of what leaves, outgoing requests on, and the day's allowance left. Otherwise it is paused, and the card
// says plainly that Philobiblos matches the sentence here and nothing leaves.
import type { Settings } from './api';

/** At most this many sentences a person in 24 hours go to the AI (SENTENCE_AI_DAY on the server). */
export const SENTENCE_AI_DAY = 20;

export type Reader = { toClaude: boolean; claude: boolean; line: string };

export function sentenceReader(settings: Settings | null, kid: boolean): Reader {
  const ai = settings?.ai;
  const aiOn = ai != null && ai.jobs?.suggest !== false;
  const claude = aiOn && ai.provider === 'claude';
  const toClaude = !kid && claude && settings?.person?.sentencesToClaude === true;
  const ownAi = aiOn && ai.provider === 'ollama' && ai.ollamaConfigured === true;
  const spent = typeof ai?.dailyLimit === 'number' && typeof ai.usedToday === 'number' && ai.usedToday >= ai.dailyLimit;
  const called = claude && ai.hasClaudeKey === true && ai.leavesAccepted === true && settings?.bookData?.egress !== false && !spent;
  const line = toClaude
    ? (called
      ? `Read by Claude, Anthropic’s service, which you turned on: it leaves this server, without your name (at most ${SENTENCE_AI_DAY} a day; past that, Philobiblos matches them here).`
      : 'You let Claude read it, but Claude is paused for now: Philobiblos matches it against themes here, on this server, and nothing leaves.')
    : claude ? (kid ? 'It never goes to Claude: Philobiblos matches it against themes here, on this server.' : 'Claude does not read it unless you turn that on below; Philobiblos matches it against themes here, on this server.')
      : ownAi ? 'Read by the household’s own AI; it does not leave your network.' : 'No AI reads it: Philobiblos matches it against themes, on this server.';
  return { toClaude, claude, line };
}
