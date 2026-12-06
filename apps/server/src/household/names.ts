// A name as a person types it (a joiner's own, a theme): one line that looks like what it is.

/**
 * 1 to `max` characters after NFC and trimming, with no control characters, line separators or default-ignorable ones
 * (bidi controls, zero-width, joiners, variation selectors, tags), so a name someone else reads shows what it is; null
 * otherwise.
 */
export function plainName(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  if (/[\p{Cc}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(v)) return null;
  const name = v.normalize('NFC').trim();
  return name.length >= 1 && name.length <= max ? name : null;
}
