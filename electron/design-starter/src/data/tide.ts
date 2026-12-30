/** One sample day at the yard, 24 March 2026: high and low water, in metres above the sill at the dock mouth. */
export const TURNS = [
  { name: 'High', minute: -348, height: 2.6 },
  { name: 'Low', minute: 22, height: -0.6 },
  { name: 'High', minute: 394, height: 2.7 },
  { name: 'Low', minute: 764, height: -0.4 },
  { name: 'High', minute: 1138, height: 2.9 },
  { name: 'Low', minute: 1512, height: -0.7 },
] as const;

export const DAY = 24 * 60;
/** Water to keep under the keel while crossing. */
export const MARGIN = 0.3;

/** Water over the sill at a minute of the day: a cosine between one turn and the next. */
export function waterAt(minute: number): number {
  const next = TURNS.findIndex((turn) => turn.minute > minute);
  const [from, to] = [TURNS[next - 1]!, TURNS[next]!];
  const part = (minute - from.minute) / (to.minute - from.minute);
  return from.height + ((to.height - from.height) * (1 - Math.cos(Math.PI * part))) / 2;
}

/** The times of day with at least `needed` metres over the sill. */
export function crossings(needed: number): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  for (let minute = 0; minute <= DAY; minute++) {
    if (waterAt(minute) < needed) continue;
    const last = found.at(-1);
    if (last?.to === minute - 1) last.to = minute;
    else found.push({ from: minute, to: minute });
  }
  return found;
}

export const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export const metres = (value: number) => `${value.toFixed(1)} m`;
