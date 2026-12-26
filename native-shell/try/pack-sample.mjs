#!/usr/bin/env node
// Puts the sample "Voice notes" into a compiled shell, exactly as Kriya does it, on the system this runs on.
//   node native-shell/try/pack-sample.mjs <compiled shell> [folder for the program; default: where Kriya puts them]
import fs from 'node:fs';
import path from 'node:path';
import { readPng } from '../../server/osnewappicon.ts';
import { readAppFile, readWebFiles } from '../../server/osnewapprules.ts';
import { packApp, placesFor } from '../../server/osshellpack.ts';

const [shell, to] = process.argv.slice(2);
if (!shell) throw new Error('which shell?');
const here = path.join(import.meta.dirname, '..');
const app = readAppFile(JSON.parse(fs.readFileSync(path.join(here, 'sample', 'native.json'), 'utf8')), { name: 'Voice notes', slug: 'voice-notes' });
const places = to ? placesFor(process.platform, path.resolve(to), {}) : undefined;
const made = await packApp({ system: process.platform, shell: path.resolve(shell), app, files: readWebFiles(path.join(here, 'sample', 'web')), icon: readPng(fs.readFileSync(path.join(here, 'icons', 'icon.png'))), places });
console.log(made.path);
