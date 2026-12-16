#!/usr/bin/env node
// NAT-SHELL1 · the entry of `kriya-tool` and `kriya` (the shims beside it): node main.mjs <kriya-tool|kriya> [args…]
import { main } from './kriya-cli.mjs';

const [prog, ...argv] = process.argv.slice(2);
process.exitCode = await main(prog === 'kriya' ? 'kriya' : 'kriya-tool', argv);
