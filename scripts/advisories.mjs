// Known security advisories in what Kriya One ships that have no fixed version yet (scripts/release-notes.mjs puts
// them in the release notes: CHANGELOG.md, docs/WHATS-NEW.md). Each entry: { pkg, major, copies, open }: the package,
// where its copies are, and what is still open. Remove an entry when the fix ships.
//
// Kriya One is native-only (Workstream 4): there is no image any more, so the image's npm copies (and their tar 7
// advisories) went with it. Native installs use the user's own Node.js and npm.
export const OPEN_ADVISORIES = [];
