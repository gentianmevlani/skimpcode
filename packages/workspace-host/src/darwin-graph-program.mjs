import ts from 'typescript';
import { posix } from 'node:path';
export const suffix = (p, request, files) => {
  if (!/^\.{1,2}\//.test(request)) return;
  const base = posix.join(posix.dirname(p), request);
  const matches = [
    ...new Set([
      base,
      base + '.ts',
      base + '.tsx',
      base + '.js',
      base + '/index.ts',
      base + '/index.tsx',
      base + '/index.js',
      base.replace(/\.js$/, '.ts'),
      base.replace(/\.js$/, '.tsx'),
    ]),
  ].filter(f => files.has(f));
  return matches.length === 1 ? matches[0] : undefined;
};
export const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
// No tsconfig, project plugins or guest filesystem resolution. Only signed
// sources and the compiler's own standard library participate in inference.
export function createGraphProgram(sources) {
  const units = new Map([...sources].map(([path, text]) => [path, parse(path, text)]));
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve,
    strict: true,
    allowJs: true,
    checkJs: true,
    types: [],
    noEmit: true,
    skipLibCheck: true,
    lib: ['lib.es5.d.ts', 'lib.es2015.promise.d.ts'],
  };
  const standard = ts.createCompilerHost(options);
  const lib = posix.dirname(ts.getDefaultLibFilePath(options));
  const builtin = p => posix.dirname(p) === lib && /^lib[.\w-]*\.d\.ts$/.test(posix.basename(p));
  const host = {
    ...standard,
    getCurrentDirectory: () => '',
    realpath: p => p,
    fileExists: p => units.has(p) || (builtin(p) && standard.fileExists(p)),
    readFile: p => units.get(p)?.text ?? (builtin(p) ? standard.readFile(p) : undefined),
    getSourceFile: (p, v) => units.get(p) ?? (builtin(p) ? standard.getSourceFile(p, v) : undefined),
    resolveModuleNames: (names, from) =>
      names.map(n => {
        const resolvedFileName = suffix(from, n, sources);
        return resolvedFileName
          ? { resolvedFileName, extension: posix.extname(resolvedFileName) }
          : undefined;
      }),
  };
  return ts.createProgram([...units.keys()], options, host);
}
