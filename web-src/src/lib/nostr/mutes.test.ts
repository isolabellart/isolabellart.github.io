import { describe, expect, it } from 'vitest'
import { containsMutedWord, normalizeMutedWord } from './mutes'

describe('local muted word matching', () => {
  it('normalizes user phrases and rejects empty or oversized entries', () => {
    expect(normalizeMutedWord('  FREE   Crypto  ')).toBe('free crypto')
    expect(normalizeMutedWord('')).toBeNull()
    expect(normalizeMutedWord('x')).toBeNull()
    expect(normalizeMutedWord('a'.repeat(81))).toBeNull()
  })

  it('matches complete Unicode-aware words and phrases without matching substrings', () => {
    expect(containsMutedWord('A FREE crypto giveaway!', ['free crypto'])).toBe(true)
    expect(containsMutedWord('Freezing temperatures today', ['free'])).toBe(false)
    expect(containsMutedWord('The café is open', ['café'])).toBe(true)
    expect(containsMutedWord('Postilla art atelier', ['art'])).toBe(true)
    expect(containsMutedWord('partial artist', ['art'])).toBe(false)
  })

  it('treats mute entries as literal text, never executable regular expressions', () => {
    expect(containsMutedWord('Use a [test] tag', ['[test]'])).toBe(true)
    expect(containsMutedWord('Use a x-test-y tag', ['[test]'])).toBe(false)
  })
})