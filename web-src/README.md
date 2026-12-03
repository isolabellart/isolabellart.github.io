# Postilla Web

Postilla Web is the browser client for Postilla, hosted as a static application on GitHub Pages.

## Development

- Source: `web-src/`
- Stack: React, TypeScript, Vite, Zustand and nostr-tools.
- Preview: `https://postilla.isolabellart.it.com/web-preview/`
- Planned public app: `https://postilla.isolabellart.it.com/app/`
- Hosting: GitHub Pages. No Postilla application server is required.

## Product boundaries

The browser client uses the user's Nostr identity and connects directly to the selected Nostr relays and Blossom servers.

- Authentication: NIP-07, NIP-46 and watch-only identities; local keys can be kept in the existing NIP-49 encrypted vault.
- Preferences and public cache: saved locally in the browser.
- Lightning: NWC (NIP-47) only. A remembered NWC URI is encrypted in IndexedDB with a non-extractable device-generated AES-GCM key and restored after a page refresh.
- Groups: NIP-29 only. NIP-29 support must be implemented and tested against the current Android behaviour; Concord is intentionally out of scope.
- Translation: no Postilla translation service. Users can use their browser's built-in page translation.
- Wallets: no Spark SDK, Breez wallet or wallet backup/synchronization.
- Privacy: no Tor implementation.

## Security notes

GitHub Pages serves static files and does not receive Nostr keys or NWC connection strings. Device-local encryption is a convenience and protection against casual storage inspection; it is not equivalent to Android Keystore and does not protect against malicious same-origin JavaScript or a compromised browser profile. Users should keep their device protected and revoke an NWC connection if the device is lost.

## Validation

A successful GitHub Actions run verifies TypeScript, automated tests and the static build. It does not replace manual testing with the user's real signer, relays, NWC wallet, Android account or mobile browser.

The public landing page and the `main` branch remain separate from this development branch until explicit acceptance.
