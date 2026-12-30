/** A film planned as still pictures: what the planner is asked, and what counts as an answer. */
export const CAMERA_MOVES = [
  { id: 'none', label: 'Camera', say: '' },
  { id: 'still', label: 'Still', say: 'locked off, no movement' },
  { id: 'push-in', label: 'Push in', say: 'slow push in' },
  { id: 'pull-back', label: 'Pull back', say: 'slow pull back' },
  { id: 'pan-left', label: 'Pan left', say: 'smooth pan to the left' },
  { id: 'pan-right', label: 'Pan right', say: 'smooth pan to the right' },
  { id: 'tilt-up', label: 'Tilt up', say: 'smooth tilt up' },
  { id: 'tilt-down', label: 'Tilt down', say: 'smooth tilt down' },
  { id: 'orbit', label: 'Orbit', say: 'slow orbit around the subject' },
  { id: 'handheld', label: 'Handheld', say: 'handheld, following the subject' },
] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number]['id'];

export const FILM_SECONDS = [15, 30, 60] as const;
interface FilmShot {
  /** The first moment, as a photograph. */
  readonly picture: string;
  /** What moves from there. */
  readonly action: string;
  readonly camera: CameraMove;
  readonly seconds: 5 | 10;
}
/** One shot of a film, kept with its picture and later its clip. */
export interface ShotPlan extends FilmShot {
  /** The board item the film was planned as. */
  readonly film: string;
  /** Light, colour and lens, the same for every shot. */
  readonly look: string;
  readonly aspect: string;
}
export interface FilmRequest { readonly idea: string; readonly seconds: number; readonly aspect?: string; /** What draws the pictures. */ readonly model?: string; readonly references?: readonly string[] }

export const filmPrompt = (idea: string, seconds: number) => `You are a film director planning a ${seconds} second film for this request: "${idea}".
Reply with only JSON: {"look": string, "shots": [{"picture": string, "action": string, "camera": string, "seconds": 5 or 10}]}
- 3 to 8 shots whose seconds add up to ${seconds}. Together they tell one story with a beginning and an end.
- "look": the light, colours, lens and mood of every shot, under 30 words.
- "picture": the first moment of the shot as a photograph: who or what is in it, where, and how it is framed, under 50 words. Someone or something that comes back is described in the same words each time.
- "action": what moves or changes in the shot, under 25 words. Leave the camera out of it.
- "camera": one of ${CAMERA_MOVES.map((m) => m.id).join(', ')}.
- No writing or logos in the pictures unless the request asks for them. No real, named people.`;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function readFilmShot(raw: unknown): FilmShot | null {
  const s = (raw ?? {}) as Record<string, unknown>;
  const picture = text(s.picture, 800);
  const action = text(s.action, 400);
  if (!picture || !action) return null;
  return { picture, action, camera: CAMERA_MOVES.find((m) => m.id === s.camera)?.id ?? 'none', seconds: Number(s.seconds) > 7 ? 10 : 5 };
}

/** The planner's answer, or null when it is not a film of about this length. */
export function readFilm(answer: string, seconds: number): { readonly look: string; readonly shots: readonly FilmShot[] } | null {
  let raw: { look?: unknown; shots?: unknown };
  try { raw = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as typeof raw; } catch { return null; }
  if (!Array.isArray(raw.shots) || raw.shots.length < 3 || raw.shots.length > 8) return null;
  const shots = raw.shots.map(readFilmShot).filter((s) => s !== null);
  if (shots.length !== raw.shots.length || Math.abs(shots.reduce((n, s) => n + s.seconds, 0) - seconds) > 5) return null;
  return { look: text(raw.look, 400), shots };
}

/** A shot's plan as the page sent it. */
export function readShot(raw: unknown): ShotPlan | undefined {
  const s = raw as Partial<ShotPlan> | undefined;
  const shot = readFilmShot(s);
  return shot && typeof s?.film === 'string' ? { ...shot, film: s.film.slice(0, 80), look: text(s.look, 400), aspect: text(s.aspect, 8) || '16:9' } : undefined;
}

export const shotPicture = (s: Pick<ShotPlan, 'picture' | 'look'>) => `Film still that fills the whole frame. ${s.picture} ${s.look}`.trim();
