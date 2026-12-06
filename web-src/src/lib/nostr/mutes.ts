const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g

/** Normalize a user-provided muted word or phrase without interpreting it as regex. */
export function normalizeMutedWord(raw: string): string | null {
  const clean = raw.normalize('NFKC').replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (clean.length < 2 || clean.length > 80) return null
  return clean
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^$|(){}[\]\\]/g, '\\$&')
}

/** Match complete words/phrases only, with Unicode-aware boundaries and no HTML parsing. */
export function containsMutedWord(content: string, mutedWords: readonly string[]): boolean {
  if (!content || mutedWords.length === 0) return false
  const normalizedContent = content.normalize('NFKC').replace(CONTROL_CHARS, ' ').toLowerCase()
  return mutedWords.some((rawWord) => {
    const word = normalizeMutedWord(rawWord)
    if (!word) return false
    const source = escapeRegExp(word).replace(/\\ /g, '\\s+')
    const matcher = new RegExp('(^|[^\\p{L}\\p{N}_])' + source + '(?=$|[^\\p{L}\\p{N}_])', 'iu')
    return matcher.test(normalizedContent)
  })
}