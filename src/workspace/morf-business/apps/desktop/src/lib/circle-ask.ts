/**
 * Circle-to-ask: hold Right Option, draw a loop around something in Morf, say what you want to know, let go.
 *
 * `circleRect` turns the drawn loop into the part of the window Morf is shown. `CircleWords` decides where the words said
 * during the hold go: HoldToTalk offers every dictated piece here first, and once the pen has gone down in this hold the
 * words are the circle's question instead of being typed into the focused box.
 */
export interface Point { readonly x: number; readonly y: number }
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Room left around the loop, so what was circled is seen with a little of what surrounds it. */
const PAD = 24;
/** A loop smaller than this either way is a click or a slip, not a circle. */
const MIN_SIDE = 16;

export function circleRect(points: readonly Point[], view: { readonly width: number; readonly height: number }): Rect | null {
  if (points.length < 2) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (maxX - minX < MIN_SIDE || maxY - minY < MIN_SIDE) return null;
  const x = Math.max(0, Math.floor(minX - PAD));
  const y = Math.max(0, Math.floor(minY - PAD));
  const right = Math.min(view.width, Math.ceil(maxX + PAD));
  const bottom = Math.min(view.height, Math.ceil(maxY + PAD));
  return { x, y, width: right - x, height: bottom - y };
}

const round = (n: number) => Math.round(n * 10) / 10;
export function strokePath(points: readonly Point[]): string {
  return points.map((p, i) => `${i ? 'L' : 'M'}${round(p.x)} ${round(p.y)}`).join('');
}

export class CircleWords {
  private collecting = false;
  private circled = false;
  private words = '';
  private done = false;
  private expecting = false;
  private wake: (() => void) | null = null;
  private generation = 0;

  get hasCircle(): boolean { return this.collecting && this.circled; }

  /** Right Option went down and dictation is starting: a fresh hold. */
  holdStarted(): void {
    this.generation += 1;
    this.wake?.();
    this.wake = null;
    this.collecting = true;
    this.circled = this.expecting;
    this.words = '';
    this.done = false;
  }

  /** A hand gesture circled first and the microphone opens after: the coming hold's words belong to that circle. */
  expectCircle(): void {
    this.expecting = true;
    this.holdStarted();
  }

  /** The pen went down: from now on this hold's words belong to the circle. */
  circleStarted(): void {
    if (!this.collecting) this.holdStarted();
    this.circled = true;
  }

  /** A dictated piece. True: the circle took it, do not type it. */
  take(delta: string): boolean {
    if (!this.collecting) return false;
    this.words += delta;
    return this.circled;
  }

  /** Dictation finished (or never ran): whatever was heard is all there is. */
  settled(): void {
    this.done = true;
    this.wake?.();
  }

  /** The question said during the hold, once dictation has finished or `waitMs` has passed. Ends the hold. */
  async question(waitMs: number): Promise<string> {
    const mine = this.generation;
    if (!this.done) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
      if (mine !== this.generation) return '';
      this.wake = null;
    }
    if (mine !== this.generation) return '';
    const q = this.words.replace(/\s+/g, ' ').trim();
    this.cancel();
    return q;
  }

  /** The circle was abandoned: later words go back to the focused box. */
  cancel(): void {
    this.generation += 1;
    this.wake?.();
    this.wake = null;
    this.expecting = false;
    this.collecting = false;
    this.circled = false;
    this.words = '';
  }
}

/** The one the app uses: HoldToTalk feeds it, CircleToAsk reads it. */
export const circleWords = new CircleWords();
