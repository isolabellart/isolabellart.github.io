import { describe, expect, it } from 'vitest'
import { POSTILLA_LANGUAGES } from './store/useSettingsStore'
import { t, type TranslationKey } from './i18n'

const relayPreferenceKeys = [
  'serviceListsTitle',
  'serviceListsDescription',
  'serviceDmInboxRelays',
  'serviceSearchRelays',
  'removeDmInboxRelay',
  'removeSearchServiceRelay',
  'dmInboxRelayPlaceholder',
  'searchServiceRelayPlaceholder',
  'signInToPublishServiceLists',
  'addRelayBeforeBroadcast',
  'serviceListsBroadcastIncomplete',
  'serviceListsBroadcastConfirmed',
  'broadcastServiceLists',
  'broadcastingServiceLists',
] as const satisfies readonly TranslationKey[]

describe('Nostr service preference localization', () => {
  it('provides every service-list translation in all eleven supported languages', () => {
    expect(POSTILLA_LANGUAGES).toHaveLength(11)
    for (const language of POSTILLA_LANGUAGES) {
      for (const key of relayPreferenceKeys) {
        expect(t(language, key), `${language}:${key}`).not.toBe(key)
      }
    }
  })
})
