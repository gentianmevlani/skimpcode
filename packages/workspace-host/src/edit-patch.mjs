const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/;
const moveTo = '*** Move to: ';
const endOfFile = '*** End of File';

function invalid(message, code = 'INVALID_PATCH') {
  throw Object.assign(new Error(message), { code });
}

function update(path, before, body, defaultEol) {
  const bom = before.startsWith('\uFEFF') ? '\uFEFF' : '';
  const parts = before.slice(bom.length).split(/(\r?\n)/);
  const lines = [];
  const endings = [];
  const offsets = [0];
  for (let i = 0; i < parts.length; i += 2) {
    if (i === parts.length - 1 && !parts[i]) break;
    lines.push(parts[i]);
    endings.push(parts[i + 1] || '');
    offsets.push(offsets.at(-1) + parts[i].length + 1);
  }
  const eol = endings[0] || defaultEol;
  // Search complete line sequences in the original buffer. The cursor prevents
  // one hunk from matching a replacement just inserted by a previous hunk.
  const source = '\n' + lines.join('\n') + '\n';
  function locate(old, from, eof) {
    if (old.length > lines.length - from) invalid(`Unmatched context in ${path}.`);
    const needle = '\n' + old.join('\n') + '\n';
    const start = eof ? lines.length - old.length : from;
    const found = source.indexOf(needle, offsets[start]);
    if (found < 0) invalid(`Unmatched context in ${path}.`);
    if (source.indexOf(needle, found + 1) >= 0) invalid(`Ambiguous context in ${path}. Include more lines.`);
    return offsets.indexOf(found, start);
  }

  const output = [];
  let cursor = 0;
  const copyUntil = (end) => {
    while (cursor < end) {
      output.push({ text: lines[cursor], ending: endings[cursor] });
      cursor++;
    }
  };
  let i = 0;
  while (i < body.length) {
    let from = cursor;
    if (body[i] === '@@') i++;
    else
      while (body[i]?.startsWith('@@ ')) {
        const anchor = body[i++].slice(3);
        if (!anchor.trim()) invalid('Missing section anchor.');
        from = locate([anchor], from, false) + 1;
      }
    const begin = i;
    while (i < body.length && /^[ +\-]/.test(body[i])) i++;
    const hunk = body.slice(begin, i);
    const eof = body[i] === endOfFile;
    if (eof && ++i !== body.length) invalid(`Unexpected lines after end of file in ${path}.`);
    const old = hunk.filter((line) => line[0] !== '+').map((line) => line.slice(1));
    const next = hunk.filter((line) => line[0] !== '-').map((line) => line.slice(1));
    if (old.length === next.length && old.every((v, n) => v === next[n])) invalid(`Empty hunk in ${path}.`);
    if (!old.length && !eof && from !== lines.length && from === cursor) {
      invalid(`Ambiguous insertion in ${path}. Include context lines.`);
    }
    const start = old.length ? locate(old, from, eof) : eof ? lines.length : from;
    copyUntil(start);
    for (const line of hunk) {
      if (line[0] === ' ') copyUntil(cursor + 1);
      if (line[0] === '-') cursor++;
      if (line[0] === '+') output.push({ text: line.slice(1), ending: eol });
    }
  }
  copyUntil(lines.length);
  const finalEol = endings.at(-1) ?? eol;
  return (
    bom +
    output.map(({ text, ending }, index) => text + (index === output.length - 1 ? finalEol : ending || eol)).join('')
  );
}

/**
 * Parse the agent's patch without touching disk. The caller supplies a synchronous
 * reader that checks authority and returns the exact text, or null for absence.
 */
export function parseWorkspacePatch(patch, read) {
  if (typeof patch !== 'string' || patch.includes('\0') || /\r(?!\n)/.test(patch) || !patch.isWellFormed()) {
    invalid('Expected a UTF-8 text patch.');
  }
  const eol = patch.includes('\r\n') ? '\r\n' : '\n';
  const lines = patch.replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.shift() !== '*** Begin Patch' || lines.pop() !== '*** End Patch' || !lines.length) {
    invalid('Expected a nonempty patch between *** Begin Patch and *** End Patch.');
  }
  const seen = new Set();
  const get = (path, existing) => {
    if (!path.trim() || /[\\:\x00-\x1f]/.test(path) || path.split('/').some((p) => !p || /[. ]$/.test(p)))
      invalid('Expected a workspace-relative file path.');
    if (seen.has(path)) invalid(`Duplicate target ${path}. Combine changes into a single file section.`);
    seen.add(path);
    const text = read(path);
    if (existing ? typeof text !== 'string' : text !== null) {
      invalid(`Expected ${path} to be ${existing ? 'present' : 'absent'}. Read the workspace again.`, 'STALE');
    }
    return text;
  };
  const edits = [];
  let i = 0;
  while (i < lines.length) {
    const match = header.exec(lines[i++]);
    if (!match) invalid('Expected an Add, Update or Delete File header.');
    const [, operation, path] = match;
    const before = get(path, operation !== 'Add');
    const move = operation === 'Update' && lines[i]?.startsWith(moveTo) ? lines[i++].slice(moveTo.length) : null;
    if (move !== null) get(move, false);
    const start = i;
    while (i < lines.length && !header.test(lines[i])) i++;
    const body = lines.slice(start, i);
    if (operation === 'Add') {
      if (!body.length || body.some((line) => line[0] !== '+')) invalid(`Expected + lines for ${path}.`);
      edits.push({ path, before, after: body.map((line) => line.slice(1)).join(eol) + eol });
    } else if (operation === 'Delete') {
      if (body.length) invalid(`Unexpected lines in deletion of ${path}.`);
      edits.push({ path, before, after: null });
    } else {
      if (!body.length && !move) invalid(`Missing update hunk for ${path}.`);
      const after = update(path, before, body, eol);
      if (move) {
        edits.push({ path: move, before: null, after }, { path, before, after: null });
      } else {
        edits.push({ path, before, after });
      }
    }
  }
  return edits;
}
