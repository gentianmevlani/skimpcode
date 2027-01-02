/* Colours for code in a reply. One pass, one pattern per family of languages; the theme decides the colours
 * (`.syn-*` in conversation.css). It never has to be right about everything, but it never loses a character. */

/** k keyword, s string, n number, c comment, f function, y type, '' plain. */
export type CodeKind = 'k' | 's' | 'n' | 'c' | 'f' | 'y' | '';
export interface CodeToken { readonly kind: CodeKind; readonly text: string }

const words = (list: string) => new Set(list.split(' '));
const C_WORDS = words('abstract as async await bool boolean break case catch chan class const continue debugger default defer delete do else enum export extends extern false final finally fn for from func function go if impl implements import in instanceof int interface is let loop map match mod mut namespace new nil null of override package private protected pub public range readonly return satisfies self static string struct super switch this throw trait true try type typeof undefined unsafe use val var void when where while yield');
const HASH_WORDS = words('and as assert async await begin break case class continue def del do done elif else elsif end ensure esac except export false False fi finally for from function global if import in is lambda local module nil None nonlocal not null or pass raise require rescue return self set source then true True try unless until while with yield');
const SQL_WORDS = words('add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then transaction union unique update values view when where with');

const QUOTED = /"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/;
const NEVER = /(?!)/;
const any = (...parts: readonly RegExp[]) => new RegExp(parts.map((p) => p.source).join('|'));
/** Groups: 1 comment, 2 string, 3 number, 4 word. Everything else stays plain. An open comment or template runs to the end. */
const pattern = (comment: RegExp, string: RegExp) =>
  new RegExp(`(${comment.source})|(${string.source})|(\\d\\w*(?:\\.\\d\\w*)?)|([\\p{L}_$][\\p{L}\\p{N}_$]*)`, 'gu');

interface Family { readonly re: RegExp; readonly words: ReadonlySet<string>; readonly anyCase?: boolean; readonly types?: boolean }
const BLOCK = /\/\*[\s\S]*?(?:\*\/|$)/;
const C: Family = { re: pattern(any(/\/\/[^\n]*/, BLOCK), any(QUOTED, /`(?:[^`\\]|\\[\s\S])*(?:`|$)/)), words: C_WORDS, types: true };
const HASH: Family = { re: pattern(/(?<![^\s;])#[^\n]*/, any(/"""[\s\S]*?(?:"""|$)/, /'''[\s\S]*?(?:'''|$)/, QUOTED)), words: HASH_WORDS, types: true };
const SQL: Family = { re: pattern(any(/--[^\n]*/, BLOCK), QUOTED), words: SQL_WORDS, anyCase: true };
/** No single quotes: in HTML they are mostly apostrophes. */
const MARKUP: Family = { re: pattern(/<!--[\s\S]*?(?:-->|$)/, /"[^"]*"/), words: new Set() };
const CSS: Family = { re: pattern(BLOCK, QUOTED), words: new Set() };
const JSON_FAMILY: Family = { re: pattern(NEVER, QUOTED), words: words('true false null') };

const LANGS: Readonly<Record<string, Family>> = Object.fromEntries(([
  [C, 'ts tsx js jsx mjs cjs mts cts typescript javascript go rust rs java kotlin kt swift c h cpp c++ cs csharp php dart scala isl prisma graphql'],
  [HASH, 'py python rb ruby sh bash zsh shell console yaml yml toml dockerfile makefile r'],
  [SQL, 'sql postgres postgresql mysql sqlite'],
  [MARKUP, 'html xml svg vue svelte'],
  [CSS, 'css scss less'],
  [JSON_FAMILY, 'json jsonc json5'],
] as const).flatMap(([family, names]) => names.split(' ').map((name) => [name, family])));

// ponytail: a whole block is read again for each streamed update; past this size it stays plain
const LIMIT = 40_000;

export function codeTokens(code: string, lang = ''): readonly CodeToken[] {
  const key = lang.toLowerCase();
  const family = Object.hasOwn(LANGS, key) ? LANGS[key] : undefined;
  if (!family || code.length > LIMIT) return [{ kind: '', text: code }];
  const out: { kind: CodeKind; text: string }[] = [];
  const push = (kind: CodeKind, text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else if (text) out.push({ kind, text });
  };
  let at = 0;
  for (const m of code.matchAll(family.re)) {
    push('', code.slice(at, m.index));
    at = m.index + m[0].length;
    const [text, comment, string, number, word] = m;
    push(comment ? 'c' : string ? 's' : number ? 'n' : wordKind(word!, family, code, at), text);
  }
  push('', code.slice(at));
  return out;
}

function wordKind(word: string, family: Family, code: string, end: number): CodeKind {
  if (family.words.has(family.anyCase ? word.toLowerCase() : word)) return 'k';
  if (code[end] === '(') return 'f';
  return family.types && /^\p{Lu}.*\p{Ll}/u.test(word) ? 'y' : '';
}
