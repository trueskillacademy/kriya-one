#!/usr/bin/env node
// npx -y https://kriya-ai.web.app/kriya-clicker.tgz …: Kriya Host in clicker-only mode (the same binary as
// kriya-host.tgz runs, from the Kriya portal). See docs/KRIYA-HOST-NPX.md in the Kriya repository.
import { clickerArgs, USAGE } from '../lib/args.js';
import { launch } from '../lib/platform.js';

const r = clickerArgs(process.argv.slice(2));
if (r.help) {
  process.stdout.write(USAGE);
  process.exitCode = 0;
} else if (r.error) {
  process.stderr.write(`kriya-clicker: ${r.error}\n\n${USAGE}`);
  process.exitCode = 2;
} else {
  process.exitCode = await launch(r.args, { from: import.meta.url, name: 'kriya-clicker' });
}
