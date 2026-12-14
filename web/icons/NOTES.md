# Engine Logos — Provenance, Licence & Trademark Notes

All vendor engine marks stored in this folder are served locally under `/ui/icons/` (zero CDN requests at runtime, satisfying Kriya One's strict CSP `img-src 'self'`) and rendered via CSS `mask-image` so single-colour marks adapt cleanly to light and dark themes. The local-model microchip remains an inline stroke SVG (`web/icons.js` `engine-local`).

| Engine | Local File | Source Package | Version | Licence |
| --- | --- | --- | --- | --- |
| Claude / Anthropic | `claude.svg` (plus `anthropic.svg`) | `simple-icons` (npm) | `16.41.0` | CC0-1.0 (Simple Icons SVG files) |
| Codex / OpenAI | `openai.svg` | `simple-icons` (npm) | `16.41.0` | CC0-1.0 (Simple Icons SVG files) |
| Gemini / Antigravity | `googlegemini.svg` | `simple-icons` (npm) | `16.41.0` | CC0-1.0 (Simple Icons SVG files) |

## Trademark Notice

The Simple Icons project releases its SVG paths under CC0-1.0, **but the underlying brand marks remain the trademarks of their respective owners**:

- **Claude** and **Anthropic** marks are trademarks of Anthropic, PBC.
- **OpenAI** mark is a trademark of OpenAI, Inc.
- **Google Gemini** mark is a trademark of Google LLC.

These marks are used in Kriya One's worker strip solely as nominative identifiers showing which AI engine is running each user-configured worker. This does not imply any affiliation, partnership, or endorsement by Anthropic, OpenAI, or Google. Review each vendor's current brand and trademark guidelines before redistributing modified builds.
