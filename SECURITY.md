# U2 Security Architecture

## Encryption Model

U2 uses device-bound AES-GCM encryption for stored API keys.

- Keys are encrypted with a Key Encryption Key (KEK) derived via
  PBKDF2-SHA256 (600,000 iterations)
- The KEK is derived from `chrome.runtime.id` + a device-specific
  random salt (`u2_device_salt`), generated once on install
- Encrypted keys are stored in `chrome.storage.local` as ciphertext only
- Plaintext key strings exist only within single function call scope
  during API calls — never stored in memory beyond that

## What This Protects Against

- XSS attacks on YouTube page context
- Other browser extensions reading key material
- localStorage-based key theft
- Casual filesystem access to Chrome profile

## What This Does Not Protect Against

- Full OS compromise (attacker with filesystem + memory access)
- Browser-level compromise

## Reporting a Vulnerability

Please email sudshekharapps@gmail.com rather than opening a public issue.
We aim to respond within 48 hours.
