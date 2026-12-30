/** Records a motion graphics recipe (shared/motion.ts) as a clip, with EOMD's engine in a hidden window. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { motionSeconds, toCart, type MotionRecipe } from '../shared/motion';
import { clipSize, motionMimeCandidates, recordHidden } from './creative-subscription';

/** Beside main.mjs in the app: build-desktop.mjs copies it there. */
const ENGINE = fileURLToPath(new URL('./eomd', import.meta.url));

export function renderMotionGraphic(recipe: MotionRecipe, cancel: AbortSignal): Promise<Buffer> {
  const [w, h] = clipSize(recipe.aspect);
  const read = (file: string) => readFileSync(join(ENGINE, file), 'utf8');
  const font = (file: string) => `data:font/woff2;base64,${readFileSync(join(ENGINE, file)).toString('base64')}`;
  return recordHidden(SCRIPT, {
    w, h, seconds: motionSeconds(recipe), speed: recipe.speed, cart: toCart(recipe), mimeCandidates: motionMimeCandidates(false),
    fonts: { GenDisplay: font('Montserrat-Bold.woff2'), GenArmy: font('Fraunces-SoftBlack.woff2') },
  }, cancel, [...read('index.js').matchAll(/^import '\.\/(.+)';$/gm)].map(([, file]) => read(file!)));
}

/** Runs inside the hidden window. The picture follows the clock, so a slow frame is skipped and the clip keeps its length. */
const SCRIPT = `async function (a) {
  for (const name in a.fonts) document.fonts.add(await new FontFace(name, 'url(' + a.fonts[name] + ')', { weight: '100 900' }).load());
  const c = document.querySelector('canvas'); c.width = a.w; c.height = a.h;
  const stage = GEN.stage(c, a.cart);
  stage.renderAt(0);
  const stream = c.captureStream(30);
  try {
    const mime = a.mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 12e6 });
    const chunks = []; rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((ok, no) => { rec.onstop = ok; rec.onerror = (e) => no(e.error || new Error('MediaRecorder failed.')); });
    rec.start(250);
    const t0 = performance.now();
    await Promise.race([stopped, new Promise((done, fail) => {
      const timer = setInterval(() => {
        const t = (performance.now() - t0) / 1000;
        // The last moment is held just short of the end: at the end itself the piece starts over.
        try { stage.advanceTo(Math.min(t, a.seconds - 0.001) * a.speed); } catch (e) { clearInterval(timer); fail(e); return; }
        if (t >= a.seconds) { clearInterval(timer); done(); }
      }, 1000 / 30);
    })]);
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  } finally {
    for (const t of stream.getTracks()) t.stop();
  }
}`;
