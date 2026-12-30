import { realpathSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { Plugin } from 'vite';

/**
 * Writes data-source-loc="src/App.tsx:24:7" and data-owner="App" on every real element while you develop, so a
 * check that finds a fault on screen can name the line that made it. SKIMP_VERIFY=1 keeps the marks in a build.
 */
export function skimpSourceLocPlugin(): Plugin {
  let root = '';
  let enabled = false;
  return {
    name: 'skimp-source-loc',
    enforce: 'pre',
    configResolved(config) {
      root = realpathSync(config.root);
      enabled = config.command === 'serve' || process.env.SKIMP_VERIFY === '1';
    },
    transform(code, id) {
      const [file = '', query = ''] = id.split('?');
      if (!enabled || !/\.[jt]sx$/.test(file) || /\b(raw|url)\b/.test(query)) return null;
      const relative = path.relative(root, file).replaceAll('\\', '/');
      if (relative.startsWith('..') || relative.includes('node_modules/')) return null;
      return { code: stampSourceLoc(code, relative), map: null };
    },
  };
}

/** Adds the marks inside each tag, on the line it already is on, so no line number moves. */
export function stampSourceLoc(code: string, file: string): string {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
  const marks: { at: number; text: string }[] = [];

  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && isElement(node.tagName) && !isMarked(node)) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const owner = ownerOf(node);
      const loc = JSON.stringify(`${file}:${line + 1}:${character + 1}`);
      // First in the tag, so a {...spread} that carries its own mark still wins.
      marks.push({ at: (node.typeArguments ?? node.tagName).end, text: ` data-source-loc={${loc}}${owner ? ` data-owner="${owner}"` : ''}` });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return marks.reduceRight((text, mark) => text.slice(0, mark.at) + mark.text + text.slice(mark.at), code);
}

/** <div>, <my-tag> and <motion.div> end up in the page. <Card>, <Fragment> and <ctx.Provider> do not. */
function isElement(tag: ts.JsxTagNameExpression): boolean {
  if (ts.isIdentifier(tag)) return /^[a-z]/.test(tag.text);
  return ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.expression) && /^(motion|m)$/.test(tag.expression.text);
}

const isMarked = (node: ts.JsxOpeningLikeElement) =>
  node.attributes.properties.some((attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText() === 'data-source-loc');

/** The nearest function, class or variable with a component's name: a capital first letter. */
function ownerOf(node: ts.Node): string | undefined {
  for (let at = node.parent; at; at = at.parent) {
    if (!ts.isFunctionLike(at) && !ts.isClassLike(at) && !ts.isVariableDeclaration(at)) continue;
    if (at.name && ts.isIdentifier(at.name) && /^[A-Z][A-Za-z0-9$]*$/.test(at.name.text)) return at.name.text;
  }
  return undefined;
}
