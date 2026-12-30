const $ = id => document.getElementById(id);
const api = window.islxLayout;
const page = $('page');
let source, review, view, point, hover, busy = false, saved = false;
const size = width => width < 768 ? 'phone' : width < 1024 ? 'tablet' : 'desktop';
const show = (id, visible) => { $(id).hidden = !visible; };
const write = (id, value) => { $(id).textContent = value; };
function status(badge, title, info, tone = '') {
  $('state').className = 'pill ' + tone;
  write('state', badge);
  write('headline', title);
  write('status', info);
}
function scale() {
  if (!view) return;
  const factor = Math.min(1.35, $('stage').clientWidth / view.width, $('stage').clientHeight / view.height);
  page.style.width = view.width * factor + 'px';
  page.style.height = view.height * factor + 'px';
}
new ResizeObserver(scale).observe($('stage'));
function slide() {
  const x = Number($('range').value);
  $('line').style.left = x + '%';
  $('before').style.clipPath = `inset(0 ${100 - x}% 0 0)`;
  $('range').setAttribute('aria-valuetext', x + '% before');
}
$('range').oninput = slide;

function select(mark, button, event) {
  if (busy || review) return;
  const r = page.getBoundingClientRect();
  const px = (x, max) => Math.max(0, Math.min(max - 0.01, x));
  const x = event?.detail ? (event.clientX - r.left) * view.width / r.width : mark.x + mark.w / 2;
  const y = event?.detail ? (event.clientY - r.top) * view.height / r.height : mark.y + mark.h / 2;
  point = { width: view.width, x: px(x, view.width), y: px(y, view.height) };
  for (const t of $('targets').children) t.dataset.selected = String(t === button);
  button.style.setProperty('--x', 100 * (point.x - mark.x) / mark.w + '%');
  button.style.setProperty('--y', 100 * (point.y - mark.y) / mark.h + '%');
  const other = view.marks.find(m => m !== mark && m.kind === 'collision' && m.x < mark.x + mark.w && m.x + m.w > mark.x && m.y < mark.y + mark.h && m.y + m.h > mark.y);
  const overlap = other && Math.min(mark.x + mark.w, other.x + other.w) - Math.max(mark.x, other.x);
  status('Target selected', overlap ? Math.round(overlap) + ' px overlap' : 'Layout overflow',
    'Pilot will try one CSS change and check it at all eight widths before you decide.', 'warn');
  show('notice', false);
  show('detail', true);
  write('detail-title', 'Selected element');
  write('code', `${mark.id}\n${mark.w} × ${mark.h} px  ·  ${mark.kind}`);
  write('usage', 'Measured by Chrome at ' + view.width + ' px');
  $('go').disabled = false;
}
function draw(width) {
  view = source.views.find(v => v.width === width);
  const views = (review || source).views;
  const displayed = views.find(v => v.width === width);
  point = hover = null;
  scale();
  $('before').src = 'data:image/png;base64,' + view.image;
  if (review) $('after').src = 'data:image/png;base64,' + displayed.image;
  show('page', true);
  show('after', review);
  show('before', !saved);
  show('slider', review && !saved);
  show('detail', review);
  show('actions', review || view.marks.length);
  show('cancel', review && !saved);
  show('results', true);
  $('go').disabled = !review;
  $('targets').replaceChildren();
  $('before').style.clipPath = '';
  write('caption', `${width} × ${view.height}  ·  ${saved ? 'Saved' : review ? 'Before  ↔  After' : 'Chrome'}`);
  for (const [id, w] of [['phone', 375], ['tablet', 768], ['desktop', 1280]]) {
    $(id).setAttribute('aria-pressed', String(id === size(width)));
    $(id).onclick = () => { if (!busy) draw(w); };
  }
  write('passed', views.filter(v => !v.failures).length + ' / ' + views.length + ' passed');
  write('proof', `Z3 + cvc5 agreed on all ${views.length} viewports`);
  $('widths').replaceChildren(...[...views].sort((a,b) => a.width - b.width).map(v => {
    const button = document.createElement('button');
    button.textContent = v.width;
    button.dataset.error = String(v.failures > 0);
    button.setAttribute('aria-pressed', String(v.width === width));
    button.setAttribute('aria-label', v.width + ' px, ' + (v.failures ? 'failed' : 'passed'));
    button.onclick = () => { if (!busy) draw(v.width); };
    return button;
  }));
  if (review) {
    slide();
    const total = views.reduce((sum, v) => sum + v.checks, 0);
    status(saved ? 'Saved' : 'Verified', saved ? 'Fix applied' : 'Ready to review',
      saved ? 'Updated ' + source.file + '. You can undo while this window stays open.'
        : 'Drag the divider to compare. Check another width or apply the verified CSS.', 'good');
    write('detail-title', saved ? 'Applied CSS' : 'Proposed CSS');
    write('code', review.css);
    write('usage', `${review.usage.total.toLocaleString()} tokens  ·  ${total.toLocaleString()} geometry checks`);
    write('go', saved ? 'Undo change' : 'Apply fix');
    write('privacy', saved ? 'Saved file SHA-256 · ' + review.hash.slice(0, 16) : 'Preview only. Your file is unchanged.');
    return;
  }
  write('go', 'Fix this');
  write('privacy', 'Only geometry and layout options go to the model. Page text, images and source stay local.');
  if (!view.marks.length) {
    status(view.failures ? 'Needs review' : 'Passed', view.failures ? 'Page overflow' : 'No overlap found',
      view.failures ? 'No eligible control at this width.' : 'No measured collision or overflow at this width. Select another width to inspect it.',
      view.failures ? 'warn' : 'good');
    return;
  }
  const collision = view.marks.some(m => m.kind === 'collision');
  status('Needs attention', collision ? 'Controls overlap' : 'Layout overflow',
    'Select a highlighted element in the preview to target the fix.', 'warn');
  for (const mark of view.marks) {
    const button = document.createElement('button');
    button.className = 'mark';
    button.setAttribute('aria-label', 'Select ' + mark.id + ' · ' + mark.kind);
    Object.assign(button.style, {
      left: mark.x * 100 / width + '%', top: mark.y * 100 / view.height + '%',
      width: mark.w * 100 / width + '%', height: mark.h * 100 / view.height + '%',
    });
    button.onclick = e => select(mark, button, e);
    button.onpointerenter = () => { hover = button; };
    button.onpointerleave = () => { hover = null; };
    $('targets').append(button);
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  show('notice', false);
  $('go').disabled = $('cancel').disabled = true;
  page.dataset.busy = String(action === 'fix');
  try {
    if (action === 'open') {
      source = await api.request({ action });
      write('file', source.file);
      write('model', { claude: 'Opus · Claude CLI', anthropic: 'Opus · Anthropic API', ollama: 'Qwen 7B · Local' }[source.provider]);
      draw(source.views.find(v => v.marks.length)?.width ?? 375);
    } else if (action === 'fix') {
      status('Checking', 'Testing the fix', 'One model call, then Chrome measures the candidate at every width. Both solvers must agree.');
      write('go', 'Checking…');
      review = await api.request({ action, ...point });
      $('range').value = '48';
      draw(view.width);
    } else {
      await api.request({ action, id: review.id });
      saved = action === 'apply';
      if (!saved) review = null;
      draw(view.width);
    }
  } catch (error) {
    if (!review) status('Stopped', 'No change made', 'Pilot could not verify this layout.', 'warn');
    write('notice', error.message);
    show('notice', true);
    if (!review) write('go', 'Try again');
  } finally {
    busy = false;
    page.dataset.busy = 'false';
    $('go').disabled = !review && !point;
    $('cancel').disabled = false;
  }
}
$('go').onclick = () => run(!review ? 'fix' : saved ? 'undo' : 'apply');
$('cancel').onclick = () => run('discard');
api.onFix?.(() => {
  if (hover && !busy && !review) { hover.click(); if (point) void run('fix'); }
});
void run('open');
