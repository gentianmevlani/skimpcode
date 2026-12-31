# Third-Party Dependencies & External Toolchain Notice

## Bundled Dependencies

SkimpCode is an Electron desktop app. Its npm dependencies are listed in `package.json` and `pnpm-lock.yaml` and keep their own licenses. The sections below cover source copied into this repository and external tools it can call.

## Vendored Source

- **`@isl-lang/parser` 1.0.0** (`packages/core/vendor/isl-parser/`, the ISL domain parser): MIT License — Copyright (c) ISL Team. A built copy is checked in rather than installed from npm, so the packages still declare no npm runtime dependencies. Provenance and checksum: [`packages/core/vendor/isl-parser/SOURCE.md`](packages/core/vendor/isl-parser/SOURCE.md).
- **tasteskill v2** (`electron/site-taste/`, the art-direction library and browser inspector the desktop app's Create websites are built and checked with): MIT License — Copyright (c) 2026 Leonxlnx. Copied from WholeStack's `packages/claude-plugin/skills/design-taste-frontend`; licence in [`electron/site-taste/LICENSE`](electron/site-taste/LICENSE).
- **sleepytoken 1.1.0** (<https://github.com/erkamyaman/sleepytoken>, the overnight loop behind Night Shift): MIT License, Copyright (c) 2026 Erkam Yaman. No code is bundled. `electron/night-shift.ts`, `electron/night-shift-ideas.ts` and `electron/night-shift-prompts.ts` are written for SkimpCode, following its design and adapting its prompts.

  > MIT License
  >
  > Copyright (c) 2026 Erkam Yaman (erkamyaman)
  >
  > Permission is hereby granted, free of charge, to any person obtaining a copy
  > of this software and associated documentation files (the "Software"), to deal
  > in the Software without restriction, including without limitation the rights
  > to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  > copies of the Software, and to permit persons to whom the Software is
  > furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in all
  > copies or substantial portions of the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  > IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  > FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  > AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  > LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  > OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  > SOFTWARE.

- **Horizon** (<https://github.com/Thysrael/Horizon>, the method, scoring rubric and source list behind Home's daily briefing): MIT License, Copyright (c) 2026 Thysrael. Rewritten in TypeScript in `shared/feeds/briefing.ts`; its Python program is not bundled.

  > MIT License
  >
  > Copyright (c) 2026 Thysrael
  >
  > Permission is hereby granted, free of charge, to any person obtaining a copy
  > of this software and associated documentation files (the "Software"), to deal
  > in the Software without restriction, including without limitation the rights
  > to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  > copies of the Software, and to permit persons to whom the Software is
  > furnished to do so, subject to the following conditions:
  >
  > The above copyright notice and this permission notice shall be included in all
  > copies or substantial portions of the Software.
  >
  > THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  > IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  > FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  > AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  > LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  > OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  > SOFTWARE.

- **EOMD** (`electron/eomd/`, the picture engine behind Canvas motion): MIT License, by Bryan Patrick Murphy. What was copied, and from where: [`electron/eomd/README.md`](electron/eomd/README.md).
- **Fonts**, under the SIL Open Font License 1.1: Geist, Geist Mono, Google Sans Code and Google Sans Flex ([`src/styles/fonts/OFL.txt`](src/styles/fonts/OFL.txt)), Barlow Semi Condensed ([`src/styles/fonts/BARLOW-SEMI-CONDENSED-OFL.txt`](src/styles/fonts/BARLOW-SEMI-CONDENSED-OFL.txt)), Montserrat and Fraunces (`electron/eomd/OFL-*.txt`).

## Programs Included in the Mac App

The Mac app has two solvers in `Contents/Resources/app/electron/native/solvers`, as their makers released them, apart from the code signature. SkimpCode runs them as separate programs and links neither. Their full licenses are in `licenses/` next to them.

- **Z3 4.16.0** (`z3`): MIT License, Copyright (c) Microsoft Corporation. Source: <https://github.com/Z3Prover/z3/tree/z3-4.16.0>.
- **cvc5 1.3.4** (`cvc5`): modified BSD License, Copyright (c) 2009-2026 by the authors of cvc5 and their institutional affiliations. Source: <https://github.com/cvc5/cvc5/tree/cvc5-1.3.4>. It is the release without GPL parts. Statically linked in it are **GMP** (<https://gmplib.org>) and **LibPoly** (<https://github.com/SRI-CSL/libpoly>), both under the LGPL version 3. To use other versions of those two, build cvc5 from its source as its `INSTALL.md` describes, and set `CVC5_PATH` to the result: SkimpCode then runs that one. You may modify them for your own use, and reverse engineer this program to debug such changes.

## External Host CLI Interfaces (Separate Processes Only)

When optionally invoked on a host machine for unbounded formal proof checking or native target compilation, SkimpCode communicates with external binaries strictly via separate operating-system child processes (`node:child_process`) over standard pipes or temporary source files. No external solver or compiler library is linked into SkimpCode. Z3 and cvc5 come with the Mac app (see above) and are used from the host elsewhere:

- **Z3 Theorem Prover** (`z3`, invoked via `-smt2 -in`): MIT License — Copyright (c) Microsoft Corporation.
- **cvc5 SMT Solver** (`cvc5`, invoked via `--lang smt2 --produce-models -`): BSD-3-Clause License — Copyright (c) Stanford University, University of Iowa, and contributors.
- **Solidity Compiler** (`solc`, optional bytecode verification): GPL-3.0-or-later License — Copyright (c) Ethereum contributors.
- **Rust Compiler** (`rustc`, optional native ARM64/x86_64 target compilation): Dual-licensed under MIT and Apache-2.0 — Copyright (c) The Rust Project Developers.
- **Node.js Runtime** (`node >=20.20.2`): MIT License — Copyright (c) OpenJS Foundation and Node.js contributors.
