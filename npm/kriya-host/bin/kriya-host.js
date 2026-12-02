#!/usr/bin/env node
// npx -y https://kriya-ai.web.app/kriya-host.tgz …: runs the prebuilt kriya-host binary of this platform (downloaded
// from the Kriya portal, checked against its SHA256SUMS, cached) with these arguments; `update` moves to the portal's
// latest version. See docs/KRIYA-HOST-NPX.md in the Kriya repository.
import { launch } from '../lib/platform.js';

process.exitCode = await launch(process.argv.slice(2), { from: import.meta.url });
