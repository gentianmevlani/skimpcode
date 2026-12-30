/**
 * What an agent drafted for the business (a newsletter, a sign, a campaign's posts), each one JSON file in the data
 * folder. A draft is one page of HTML; it is only ever shown or printed with scripts off.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CanvasArtifact } from './apps/desktop/shared/hub-api';

export type MadeDocument = CanvasArtifact & { readonly html: string };
const ID = /^[a-f0-9-]{36}$/;
const RULES = 'Answer with one complete HTML page and nothing else: no comments before or after it and no code fence. Put every style in one <style> tag. No scripts, no forms, no images, no web fonts and nothing loaded from the web. Use no tools. Give it a short <title>.';

/** The page in an agent's answer, or null when there is none. */
export function pageIn(answer: string): string | null {
  const from = answer.search(/<!doctype html|<html[\s>]/i);
  const to = answer.toLowerCase().lastIndexOf('</html>');
  return from >= 0 && to > from ? answer.slice(from, to + 7) : null;
}

const titleIn = (html: string): string => (/<title[^>]*>([^<]{1,200})/i.exec(html)?.[1] ?? '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export class MadeDocuments {
  private readonly open = new Map<string, MadeDocument>();
  constructor(private readonly deps: { readonly dir: string; ask(prompt: string): Promise<string>; changed(): void; now?(): Date }) {
    let names: string[] = [];
    try { names = readdirSync(deps.dir); } catch { /* Nothing drafted yet. */ }
    for (const name of names) {
      try {
        const doc = JSON.parse(readFileSync(join(deps.dir, name), 'utf8')) as MadeDocument;
        if (ID.test(doc.id) && typeof doc.html === 'string') this.open.set(doc.id, doc);
      } catch { /* One unreadable draft never hides the others. */ }
    }
  }

  list(): CanvasArtifact[] { return [...this.open.values()].map(({ html: _html, ...doc }) => doc); }

  read(id: string): MadeDocument | null { const doc = this.open.get(id); return doc?.status === 'ready' ? doc : null; }

  /** Starts a draft (or a change to one) and answers with its id at once; `changed` fires when it is written. */
  draft(request: string, revise?: string): string {
    const before = revise ? this.read(revise) : null;
    const now = () => (this.deps.now?.() ?? new Date()).toISOString();
    const started: MadeDocument = before
      ? { ...before, lastRequest: request, status: 'writing', error: null }
      : { id: randomUUID(), kind: 'document', title: 'Draft', prompt: request, lastRequest: request, status: 'writing', error: null, createdAt: now(), updatedAt: now(), revisions: 0, width: 816, height: 1056, html: '' };
    this.open.set(started.id, started);
    this.deps.changed();
    const prompt = before ? `Change this page as asked, and keep everything else as it is.\nThe change: ${request}\n\n${RULES}\n\nThe page:\n${before.html}` : `${request}\n\n${RULES}`;
    void this.deps.ask(prompt).then((answer) => {
      const html = pageIn(answer);
      if (!html) throw new Error('Your agent did not answer with a page. Try again.');
      const doc: MadeDocument = { ...started, html, title: titleIn(html) || started.title, status: 'ready', updatedAt: now(), revisions: before ? before.revisions + 1 : 0 };
      mkdirSync(this.deps.dir, { recursive: true });
      writeFileSync(join(this.deps.dir, `${doc.id}.json`), JSON.stringify(doc));
      this.open.set(doc.id, doc);
    }).catch((e: unknown) => {
      const error = (e instanceof Error && e.message) || 'Your agent could not write it just now.';
      // A change that failed leaves the page as it was.
      this.open.set(started.id, before ? { ...before, error } : { ...started, status: 'error', error });
    }).finally(() => this.deps.changed());
    return started.id;
  }
}
