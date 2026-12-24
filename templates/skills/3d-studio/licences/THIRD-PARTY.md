# Third-party software in this skill

Our own code (everything outside `runtime/vendor/` and the icon shapes in `runtime/app/icons.js`) is under Kriya's licence.
The full licence texts are in this folder. `build.mjs` copies the folder into every design, next to the libraries.

| Files | Software | Version | Licence | Text |
|---|---|---|---|---|
| `vendor/occt.js`, `vendor/occt.wasm.br` | Open CASCADE Technology 8.0, compiled to WebAssembly as `replicad-opencascadejs` | 1.2.1 | LGPL-2.1-only | `replicad-opencascadejs.txt`, `opencascade-exception.txt` |
| inside `vendor/occt.js`, `vendor/occt.wasm.br` | Emscripten runtime, with the musl C library and LLVM libc++ | as built by replicad-opencascadejs | MIT or NCSA; MIT; Apache-2.0 with LLVM exception | `emscripten.txt`, `musl.txt`, `libcxx.txt` |
| `vendor/replicad.js` | replicad, with flatbush 4.10.0 and flatqueue (ISC), opentype.js 2.0.0 (MIT) | 1.2.2 | MIT | `replicad.txt`, `flatbush.txt`, `opentype.js.txt` |
| `vendor/three.js` | three.js | 0.188.0 | MIT | `three.txt` |
| `vendor/fflate.js` | fflate | 0.8.4 | MIT | `fflate.txt` |
| `vendor/brotli.js` | brotli.js, decoder only | 2.2.0 | MIT, decoder Apache-2.0 | `brotli.txt`, `Apache-2.0.txt` |
| `vendor/rapier.*` (Try it tab) | Rapier 3D | 0.21.0 | Apache-2.0 | `rapier3d.txt` |
| inside `vendor/rapier.wasm.br` | Rust crates parry3d 0.31.1 and nalgebra 0.35.0 (Apache-2.0); ena, glam, glamx, hashbrown, js-sys, once_cell, smallvec, web-time (MIT or Apache-2.0, used here under Apache-2.0) | | Apache-2.0 | `Apache-2.0.txt` |
| `app/icons.js` | Lucide icon shapes | 1.96.0 | ISC, some shapes MIT (Feather) | `lucide-static.txt` |

## What the LGPL asks of us for Open CASCADE

This is our reading, not legal advice.

- The library is unmodified and kept in its own two files, apart from our code. `occt.js` is the npm package's
  `replicad_single.js` renamed; `occt.wasm.br` is its `replicad_single.wasm`, compressed without loss.
- **Say it is there and include the licence.** This file and `replicad-opencascadejs.txt` do that. Keep them with every copy.
- **Let people swap the library.** Replace `occt.js` and `occt.wasm.br` with another build that has the same interface
  (`node -e "fs.writeFileSync('occt.wasm.br', zlib.brotliCompressSync(fs.readFileSync('my.wasm')))"`). Nothing checks a signature.
- **Make the library's source available** to whoever gets a copy: Open CASCADE at https://github.com/Open-Cascade-SAS/OCCT,
  the build recipe at https://github.com/sgenoud/replicad (packages/replicad-opencascadejs), built with opencascade.js.
- The Open CASCADE exception 1.0 lets programs that use its headers be shipped under their own terms, if the documentation says
  prominently that they use Open CASCADE Technology. `SKILL.md` and this file say so.
- Kriya's own terms must not forbid changing the library for one's own use, or reverse engineering to debug such changes.

The crate names were read out of the compiled file, so a crate that leaves no trace there would be missing. Their licences are
the ones stated on crates.io for those versions.
