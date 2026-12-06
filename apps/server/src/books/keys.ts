// How Philobiblos tells whether two titles, or two names, are the same (philobiblos#34 slice 6, review of #86): the
// letters and digits of every script, after NFKC and in lower case, with the Latin script's diacritics folded (Bücher,
// Bucher). Anything else (spaces, punctuation, a series in parentheses) is left out. The seed's `norm` keeps a-z and 0-9
// only, so a title in another script kept its digits alone ("三体 2" and "Тихий Дон 2" were both "2") or nothing
// ("Война и мир" and "Анна Каренина" were both ""); these keys never take two such titles for one. Pure.

/** A text's letters and digits, any script, NFKC and lower case; a Latin letter's marks folded away. */
export function textKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\p{M}]/gu, '');
}

/**
 * A title as matching compares it: "Surname, F: Title" read as its title, a parenthesis (a series: "(Coastlines, #2)")
 * left out, then textKey. A title that is all parenthesis keeps it.
 */
export function titleKey(title: string): string {
  const lower = title.normalize('NFKC').toLowerCase();
  const bare = lower.replace(/^[\p{L}-]+, \p{L}\.?: /u, '').replace(/\([^)]*\)/g, '');
  return textKey(bare) || textKey(lower);
}

/** A book's stored key (book.norm_key): its title's and its first author's. */
export const bookKey = (title: string, author: string | null | undefined): string => `${titleKey(title)}|${textKey(author ?? '')}`;

/**
 * Whether a stored author is the one given: the same name, "Paulsen, Lena" for "Lena Paulsen", or a surname alone. In
 * any script (a name in Cyrillic or Han matches itself; it never matches nobody).
 */
export function sameAuthor(stored: string, given: string): boolean {
  const g = textKey(given), s = textKey(stored);
  if (!g) return false;
  if (s === g) return true;
  const c = given.split(',');
  if (c.length === 2 && textKey(`${c[1]} ${c[0]}`) === s) return true;
  const words = stored.trim().split(/\s+/);
  return words.length > 1 && textKey(words[words.length - 1]!) === g;
}
