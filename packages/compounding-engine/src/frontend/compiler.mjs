// A small semantic page language. Only the compiler emits HTML, attributes and CSS.
// Grouping and section order belong to the caller's program, never to a brand.
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const color = (s) => {
  if (!/^#[a-f0-9]{6}$/i.test(s)) throw Error('Invalid color');
  return s;
};
const fonts = { sans: '"Helvetica Neue",Arial,sans-serif', serif: 'Georgia,serif', mono: 'Menlo,monospace' };
const variants = {
  nav: ['mast', 'rail'],
  hero: ['spread', 'folio', 'poster'],
  collection: ['grid', 'index', 'sheets'],
  help: ['notes', 'sidebar'],
  announcement: ['bar'],
  filter: ['tabs'],
};
export function operators(brief) {
  return Object.keys(variants).filter((k) => !['announcement', 'filter'].includes(k) || brief.landmarks[k]);
}
const enumOf = (values) => ({ type: 'string', enum: values });
export function programSchema(brief) {
  const parts = operators(brief);
  const props = {
    order: {
      type: 'array',
      items: enumOf(parts),
      minItems: parts.length,
      maxItems: parts.length,
      uniqueItems: true,
    },
    ...Object.fromEntries(parts.map((p) => [p, enumOf(variants[p])])),
    title: enumOf(Object.keys(fonts)),
    action: enumOf(['square', 'pill', 'outlined']),
    media: enumOf(['diptych', 'stack', 'frame']),
    columns: enumOf(['two', 'three']),
  };
  return { type: 'object', properties: props, required: Object.keys(props), additionalProperties: false };
}
export function validate(brief, tree) {
  const { properties, required } = programSchema(brief);
  if (!tree || Object.keys(tree).length !== required.length || !required.every((k) => Object.hasOwn(tree, k)))
    throw Error('Invalid program shape');
  for (const [k, s] of Object.entries(properties))
    if (s.enum && !s.enum.includes(tree[k])) throw Error('Invalid ' + k);
  const parts = operators(brief);
  if (
    !Array.isArray(tree.order) ||
    tree.order.length !== parts.length ||
    !parts.every((k) => tree.order.includes(k))
  )
    throw Error('Each section required exactly once');
}
const rules = {
  'hero.stack-tablet': '@media(max-width:1023px){.hero{grid-template-columns:minmax(0,1fr)}}',
  'hero.stack-medium': '@media(max-width:800px){.hero{grid-template-columns:minmax(0,1fr)}}',
  'hero.center': '@media(max-width:1023px){.copy{text-align:center}.copy p{margin-inline:auto}}',
  'headline.wrap': 'h1{overflow-wrap:anywhere;hyphens:auto;min-width:0}',
  'headline.compact': 'h1{font-size:clamp(34px,4.1vw,62px);line-height:1.16}',
  'nav.wrap': 'nav,nav div{flex-wrap:wrap;row-gap:12px}',
  'action.ink': '.cta{background:var(--ink);color:var(--paper);border-color:var(--ink)}',
  'action.space': '.cta{min-width:44px;min-height:44px;margin-top:18px}',
  'collection.stack': '@media(max-width:600px){.collection{grid-template-columns:minmax(0,1fr)}}',
  'media.shrink': '.art{min-width:0}.art img{width:100%;height:auto;max-width:100%}',
  'hero.balance': '.hero{align-items:start}.copy{padding-block:12px}',
};
export const operations = Object.freeze([...Object.keys(rules), 'layout.order']);
export function applyAtomic(brief, program, op) {
  if (!operations.includes(op) || program.edits.includes(op)) throw Error('Unknown or duplicate operation');
  const next = structuredClone(program);
  if (op === 'layout.order')
    next.tree.order = ['announcement', 'nav', 'hero', 'filter', 'collection', 'help'].filter((k) =>
      operators(brief).includes(k),
    );
  next.edits.push(op);
  validate(brief, next.tree);
  return next;
}
export function compile(brief, { tree: t, edits = [] }) {
  validate(brief, t);
  if (
    !Array.isArray(edits) ||
    edits.some((k) => !operations.includes(k)) ||
    new Set(edits).size !== edits.length
  )
    throw Error('Invalid edits');
  const L = brief.landmarks,
    catalog = !!L.filter,
    id = catalog ? 'prints' : 'plans';
  const palette = brief.palette;
  const img = ([src], alt) => {
    if (!/^[\w-]+\.svg$/.test(src)) throw Error('Invalid asset name');
    return '<img src="' + src + '" alt="' + esc(alt) + '">';
  };
  const link = (href, label) => '<a href="#' + href + '">' + esc(label) + '</a>';
  const navLinks = link(id, brief.section) + link('faq', brief.help);
  const title = '<b class="brand"><i aria-hidden="true"></i>' + esc(brief.brand) + '</b>';
  const wordmark =
    t.nav === 'rail'
      ? '<div class="identity">' + title + '<small>' + esc(brief.edition) + '</small></div>'
      : title;
  const label = '<small class="eyebrow">' + esc(brief.kicker) + '</small>';
  const headline = '<h1 data-landmark="headline">' + esc(L.headline) + '</h1>';
  const text =
    (L.description ? '<p data-landmark="description">' + esc(L.description) + '</p>' : '') +
    '<a class="cta ' +
    t.action +
    '" data-landmark="primary-cta" href="#' +
    id +
    '">' +
    esc(L['primary-cta'].split(' (')[0]) +
    '<span aria-hidden="true">↗</span></a>';
  const copy =
    t.hero === 'folio'
      ? '<header>' + label + headline + '</header><div>' + text + '</div>'
      : label + headline + text;
  const pictures = brief.assets
    .filter(([file]) => L.visual.includes(file))
    .map((a, n) => img(a, brief.alt[n]))
    .join('');
  const visual = '<figure class="art ' + t.media + '" data-landmark="visual">' + pictures + '</figure>';
  const cards = brief.cards
    .map((c, j) => {
      const image = catalog ? img(brief.assets[j + 1], c.split(' · ')[0]) : '';
      const badge =
        '<small>' +
        String(j + 1).padStart(2, '0') +
        ' / ' +
        String(brief.cards.length).padStart(2, '0') +
        '</small>';
      const anchor =
        catalog && (j === 0 || j === Math.ceil(brief.cards.length / 2))
          ? ' id="' + (j ? 'cool' : 'warm') + '"'
          : '';
      const content = '<strong>' + esc(c) + '</strong>';
      return (
        '<article' +
        anchor +
        '>' +
        (t.collection === 'index' ? badge + content + image : image + badge + content) +
        '</article>'
      );
    })
    .join('');
  const disclosures = Object.keys(L)
    .filter((k) => k.startsWith('disclosure-'))
    .map(
      (k) =>
        '<details data-landmark="' +
        k +
        '"><summary>' +
        esc(L[k][0]) +
        '</summary><p>' +
        esc(L[k][1]) +
        '</p></details>',
    )
    .join('');
  const blocks = {
    announcement:
      '<aside class="pin" data-landmark="announcement">' + esc(L.announcement?.split(': ')[1]) + '</aside>',
    nav:
      '<nav class="wrap ' + t.nav + '" data-landmark="nav">' + wordmark + '<div>' + navLinks + '</div></nav>',
    hero:
      '<section class="wrap hero ' +
      t.hero +
      '" data-landmark="hero"><div class="copy">' +
      copy +
      '</div>' +
      visual +
      '</section>',
    filter:
      '<aside class="pin" data-landmark="filter">' +
      link('warm', brief.groups?.[0]) +
      link('cool', brief.groups?.[1]) +
      '</aside>',
    collection:
      '<section class="wrap band" id="' +
      id +
      '"><h2>' +
      esc(brief.section) +
      '</h2><div data-landmark="product-grid" class="collection ' +
      t.collection +
      '">' +
      cards +
      '</div></section>',
    help:
      '<section id="faq" class="wrap band ' +
      t.help +
      '"><h2>' +
      esc(brief.help) +
      '</h2><div>' +
      disclosures +
      '</div></section>',
  };
  const style =
    ':root{--paper:' +
    color(palette.paper) +
    ';--ink:' +
    color(palette.ink) +
    ';--accent:' +
    color(palette.accent) +
    ';--face:' +
    fonts[t.title] +
    ';--cols:' +
    (t.columns === 'two' ? 2 : 3) +
    '}';
  return (
    '<!doctype html><html lang="' +
    esc(brief.language) +
    '"><head><title>' +
    esc(brief.brand) +
    '</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    style +
    base +
    edits
      .filter((k) => Object.hasOwn(rules, k))
      .map((k) => rules[k])
      .join('\n') +
    '</style></head><body>' +
    t.order.map((k) => blocks[k]).join('\n') +
    '</body></html>'
  );
}
const base = `
html{scroll-padding-top:84px}*{box-sizing:border-box}
body,h1,h2,p,figure{margin:0}
body{background:var(--paper);color:var(--ink);font:16px/1.45 "Helvetica Neue",Arial,sans-serif}
a{color:inherit;text-decoration-thickness:1px;text-underline-offset:5px}
a:focus-visible,summary:focus-visible{outline:3px solid currentColor;outline-offset:3px}
.wrap{width:min(89%,1340px);margin-inline:auto}
nav,nav div,.brand{display:flex;align-items:center;gap:clamp(12px,2vw,32px)}
nav{justify-content:space-between;min-height:86px;border-bottom:1px solid;padding-block:16px;flex-wrap:wrap;font-size:14px}
nav a{text-decoration:none;font-weight:500;padding-block:10px}nav a:hover{text-decoration:underline}
.brand{gap:10px;font-size:26px;font-weight:650;letter-spacing:-.055em;line-height:1.2}
.brand i{width:23px;height:23px;background:var(--accent);border-radius:50% 0 50% 50%;}
small{font:12px/1.5 Menlo,monospace;text-transform:uppercase;letter-spacing:.07em;display:block}
.pin{position:sticky;top:0;z-index:3;background:var(--ink);color:var(--paper);padding:13px 16px;text-align:center;font-size:15px}
.pin a{margin-inline:14px;display:inline-block}
.hero{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr));gap:clamp(28px,4.6vw,76px);align-items:center;padding-block:56px}
.hero>*{min-width:0}
.copy{padding-block:8px}
.eyebrow{margin-bottom:32px}
h1,h2{padding-bottom:8px;font-family:var(--face);font-weight:500;letter-spacing:-.055em;line-height:1.16;text-wrap:balance}
h1{font-size:clamp(44px,5.65vw,88px)}
h2{font-size:clamp(32px,3.3vw,54px);margin-bottom:32px}
.copy p{font-size:clamp(17px,1.42vw,21px);max-width:40ch;line-height:1.5;margin-top:26px}
.cta{display:inline-flex;gap:24px;justify-content:center;align-items:center;margin-top:32px;min-height:50px;padding:12px 22px;background:var(--accent);color:white;font-weight:600;text-decoration:none;border:1px solid var(--accent)}
.cta:hover{box-shadow:0 4px 0 var(--ink)}
.pill{border-radius:80px}.outlined{color:var(--ink);background:var(--paper);border-color:currentColor}
img{width:100%;height:auto;display:block;min-width:0}
.art{display:grid;gap:14px;align-items:center}
.diptych:has(img+img){grid-template-columns:minmax(0,2fr) minmax(0,1fr)}
.frame{padding:12px;border:1px solid}.frame:has(img+img){grid-template-columns:2fr 1fr}
.poster figure img{border-radius:48% 48% 0 0}
.folio .eyebrow{border-top:4px solid var(--accent);padding-top:16px}
.band{padding-block:48px;border-top:1px solid}
.collection{display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));gap:clamp(18px,2vw,28px)}
article{display:flex;flex-direction:column;gap:14px;scroll-margin-top:70px;overflow-wrap:anywhere}
article strong{font-size:clamp(18px,1.65vw,26px);font-weight:500;letter-spacing:-.025em}
.grid article,.index article{padding-top:18px;border-top:1px solid}
.sheets article{border:1px solid;padding:18px}
.sidebar{display:grid;grid-template-columns:1fr 2fr;gap:20px}
details{border-bottom:1px solid;padding-block:12px}
summary{font-size:18px;cursor:pointer;padding-block:10px}
details p{padding-block:12px;max-width:65ch}
@media(max-width:820px){.sidebar{display:block}.collection{grid-template-columns:repeat(2,minmax(0,1fr))}.identity small{display:none}}
@media(max-width:600px){.collection{grid-template-columns:1fr}nav{row-gap:8px}.eyebrow{margin-bottom:18px}.hero{padding-block:32px}.cta{margin-top:24px}.art{gap:8px}}
`;
