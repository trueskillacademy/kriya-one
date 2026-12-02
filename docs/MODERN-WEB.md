# Modern Web Guidance

The web UI (`web/`, plain JS and CSS, no build step) is checked against Chrome's
[Modern Web Guidance](https://developer.chrome.com/docs/modern-web-guidance) (`modern-web-guidance` on npm, pinned to
1.0.2 in CI). The project's Baseline target is **Baseline Widely available** (`.mwgrc`): a feature newer than that
keeps its fallback behind `CSS.supports` / `@supports` / a property check.

```
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@1.0.2 legacy-scan web/     # the scan (telemetry is on by default: turn it off)
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@1.0.2 search "light dismiss dialog"
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@1.0.2 retrieve dialog
```

CI runs the scan in the `modern-web` job (`.github/workflows/ci.yml`, by hand; `npm run ci:local` runs it too) as **warnings**: one annotation per finding and
a table in the run's summary; it never fails the build. `web/vendor` and `web/pdfview` (third-party) are left out
there. The scan has no exclude flag and exits 0 with findings, and `--json` into a pipe is cut at 8 KB: write it to a
file.

## The scan, before and after 0.4.6

| | findings | own code |
|---|---:|---:|
| 0.4.5 (`870e303f`) | 13 in 6 guides | 12 |
| 0.4.6 | 1 | 0 |

The one left is pdf.js (`web/pdfview/…/pdf.min.mjs`, `js/text-decoder`): third-party, not ours to change.

| rule | where it was | what was done |
|---|---|---|
| `form-fields-automatically-fit-contents` (5) | the composer's `autosize()` | `field-sizing: content` in `style.css` where the browser has it; the script (`fitInput()` in `web/app/composer.js`) does nothing then and is the fallback elsewhere. The scan flags any call named `autosize`, guarded or not, hence the new name |
| `ime-safe-enter-submit` (3) | Enter handlers in the help search, review notes and the settings search | `if (e.isComposing \|\| e.keyCode === 229) return;` |
| `dark-mode-toggle` (2) | `login.html`, the Settings page | `<meta name="color-scheme">` follows the stored choice, set before first paint and on toggle |
| `dialog` (1) | the kit's dialog closing on a backdrop click | `closedby="any"` where supported, the click listener otherwise |
| `dynamic-sibling-animations` (1) | the thinking bars' `:nth-child` delays | `sibling-index()` under `@supports`, `--i` per child as the fallback |
| `js` (1, new code) | the kit gallery | `toReversed()` |

The scan has deterministic rules for about a fifth of the guides; the rest of the guidance (container queries,
`:has()`, nesting, `<dialog>` / popover, focus and ARIA patterns) was applied by hand in the 0.4.6 redesign of
Settings and the Workers view.

The image pre-install for the engines is prepared, not applied: [proposals/mwg-image-preinstall](proposals/mwg-image-preinstall/README.md).
