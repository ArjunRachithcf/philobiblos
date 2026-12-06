// The AI reads free sentences (philobiblos#34 slice 7, knowledge/sentences.ts): one sentence per request, for its person
// (ai_run.person_id), through runAi like every job. Turned on and off with Settings' `suggest` switch (ai/settings.ts
// JOBS_OF), so with Claude its "what leaves" holds the sentences line and an earlier acceptance without it no longer
// covers Claude (ai/model.ts). Claude reads only an adult's own sentences, and only once that adult turned on
// `sentencesToClaude` (like takeawaysToAi); a kid's never (the runner refuses both too). Reads one sentence at a time, in the background; a sentence nobody may see any more, or
// one removed meanwhile, takes nothing. When the AI is off, the model missing, the person's reads for the day used
// (SENTENCE_AI_DAY) or the run fails, plain matching proposes instead: never nothing, never more than a proposal.
import type { Model, ReadSentenceIn } from '@philobiblos/ai';
import type { Config } from '../config';
import type { Db } from '../db/open';
import type { Person } from '../household/people';
import { themeLanguage } from '../knowledge/themes';
import { SENTENCE_AI_DAY, aiReadsToday, landProposals, plainMatch, vocabularyFor, waitingSentences } from '../knowledge/sentences';
import { address, type AiJobOptions } from './jobs';
import { modelFor } from './model';
import { AiBudget, inputKey, runAi } from './run';
import { getAi } from './settings';
import { claudeMayReadSentences } from '../library/settings';

/** One sentence's request: that sentence, and that person's lists only (knowledge/sentences.ts vocabularyFor). */
export function sentenceInput(db: Db, p: Person, text: string, language: string, now = new Date()): ReadSentenceIn {
  const v = vocabularyFor(db, p, language, now);
  return { sentence: text, audience: v.audience, starters: v.starters, ownThemes: v.ownThemes, ideaVocabulary: v.ideaVocabulary };
}

export class SentenceAi {
  private reading: Promise<void> | null = null;
  private again = false;
  private readonly language: string;
  constructor(private readonly db: Db, private readonly cfg: Pick<Config, 'ollamaUrl' | 'egress' | 'sealingKey' | 'locale'>, private readonly o: AiJobOptions = {}) {
    this.language = themeLanguage(cfg.locale);
  }
  private now() { return (this.o.now ?? (() => new Date()))(); }

  /** The model that reads sentences now, or null (the AI off, the switch off, no model). */
  private model(): Model | null {
    const s = getAi(this.db);
    if (s.provider === 'none' || !s.jobs.suggest) return null;
    if (this.o.model) return this.o.model();
    return modelFor(this.db, this.cfg, this.o).model;
  }

  /** The model that may read this person's sentences: Claude only with their own opt-in, and never a kid's. */
  private modelFor(p: Person): Model | null {
    const m = this.model();
    return m && (m.provider !== 'claude' || claudeMayReadSentences(p)) ? m : null;
  }

  /** Whether a new sentence of this person waits for the AI (otherwise plain matching proposes at once). */
  reads(p: Person): boolean {
    return this.modelFor(p) !== null && aiReadsToday(this.db, p.id, this.now()) < SENTENCE_AI_DAY;
  }

  /** Reads the waiting sentences unless a pass is going (which then looks again). Resolves when none waits. */
  kick(): Promise<void> {
    if (this.reading) { this.again = true; return this.reading; }
    this.reading = (async () => {
      // Nothing here may reject: a pass that cannot finish (the database closed under it) leaves the rest waiting.
      try { do { this.again = false; await this.pass(); } while (this.again); } catch { /* the next kick reads them */ }
    })().finally(() => { this.reading = null; });
    return this.reading;
  }

  private async pass(): Promise<void> {
    for (const { row, person } of waitingSentences(this.db, this.now())) {
      const fallback = () => landProposals(this.db, row.id, { themes: plainMatch(this.db, person, row.text, this.language, this.now()).map((name) => ({ name })), titles: [] }, 'match', null, this.now());
      const model = this.modelFor(person);
      if (!model) { fallback(); continue; }
      try {
        // Whose request it serves: the sentence's person, so its stored answer is reused for nobody else.
        const { runId, output } = await runAi(this.db, model, 'readSentence', sentenceInput(this.db, person, row.text, this.language, this.now()), {
          budget: this.o.budget?.() ?? new AiBudget(2, 40_000), personId: person.id, address: address(this.db, this.cfg), inputKey: inputKey(this.cfg), now: this.o.now,
        });
        landProposals(this.db, row.id, output, 'ai', runId, this.now());
      } catch {
        // A failed run, a spent allowance, anything else: the sentence is matched plainly, never left waiting.
        fallback();
      }
    }
  }
}
