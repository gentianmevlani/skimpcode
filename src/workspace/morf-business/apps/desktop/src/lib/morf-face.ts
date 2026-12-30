/** Morf's expressions. Each eye is one curve, so any shape can blend into any other. */
export const SHAPES = {
  happy: { halfWidth: 60, ends: 36, control: -108 },
  wide: { halfWidth: 52, ends: 34, control: -136 },
  squint: { halfWidth: 64, ends: 16, control: -44 },
  closed: { halfWidth: 58, ends: 8, control: 2 },
  sparkle: { halfWidth: 64, ends: 42, control: -154 },
  curious: { halfWidth: 54, ends: 28, control: -124 },
  sleepy: { halfWidth: 60, ends: 12, control: -16 },
  balance: { halfWidth: 48, ends: 38, control: -142 },
} as const;

export type EyeShape = keyof typeof SHAPES;

export interface EyePose {
  readonly shape: EyeShape;
  readonly dx: number;
  readonly dy: number;
  readonly rotate: number;
}

export interface FacePose {
  readonly left: EyePose;
  readonly right: EyePose;
}

/** Eney CharacterContent states (modeled on CharacterContent/configuration.json). */
export type MorfState = 'idle' | 'thinking' | 'searching' | 'readingAloud' | 'voiceInput' | 'still';

/** Eney CharacterContent idle accents (triggered every 4–9s in idle state). */
export type MorfAccent =
  | 'none'
  | 'bounce'
  | 'wave'
  | 'jiggles'
  | 'yawns'
  | 'etude_balancing_eyes'
  | 'happy_1'
  | 'happy_2'
  | 'curious';

export const ENEY_IDLE_ACCENTS: readonly Exclude<MorfAccent, 'none'>[] = [
  'bounce',
  'wave',
  'jiggles',
  'yawns',
  'etude_balancing_eyes',
  'happy_1',
  'happy_2',
  'curious',
] as const;

export function eyePath(shape: EyeShape): string {
  const { halfWidth, ends, control } = SHAPES[shape];
  return `M ${-halfWidth} ${ends} Q 0 ${control} ${halfWidth} ${ends}`;
}

const eye = (shape: EyeShape, dx = 0, dy = 0, rotate = 0): EyePose => ({ shape, dx, dy, rotate });
const both = (pose: EyePose): FacePose => ({ left: pose, right: pose });

export const REST: FacePose = both(eye('happy'));
export const BLINK: FacePose = both(eye('closed'));

export const POSES: readonly FacePose[] = [
  REST,
  both(eye('happy', -34, 2)), // look left
  both(eye('happy', 34, 2)), // look right
  both(eye('wide', 0, -22)), // look up
  both(eye('squint', 0, 20)), // look down
  { left: eye('happy', -10, 0, -14), right: eye('happy', -10, 0, -14) }, // head tilt left
  { left: eye('happy', 10, 0, 14), right: eye('happy', 10, 0, 14) }, // head tilt right
  { left: eye('wide', 0, -14), right: eye('squint', 0, 6) }, // curious
  { left: eye('squint', 0, 6), right: eye('wide', 0, -14) }, // curious, other side
  both(eye('squint')), // thinking
  both(eye('wide')), // bright
  both(eye('sparkle', 0, -10)), // Eney happy_1 / celebrate
  { left: eye('balance', -12, -16, -10), right: eye('balance', 12, 12, 10) }, // Eney etude_balancing_eyes
  { left: eye('happy'), right: eye('closed') }, // wink
];

/** A different pose from the current one. */
export function nextPose(current: FacePose, random: () => number = Math.random): FacePose {
  const others = POSES.filter((pose) => pose !== current);
  return others[Math.min(others.length - 1, Math.floor(random() * others.length))]!;
}

/** Pick the next Eney idle accent without repeating the same accent twice in a row. */
export function nextAccent(current: MorfAccent, random: () => number = Math.random): Exclude<MorfAccent, 'none'> {
  const pool = ENEY_IDLE_ACCENTS.filter((accent) => accent !== current);
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] ?? 'bounce';
}

/** Expressive eye pose paired with each Eney accent. */
export function poseForAccent(accent: MorfAccent): FacePose | null {
  switch (accent) {
    case 'bounce':
    case 'happy_1':
      return both(eye('sparkle', 0, -14));
    case 'happy_2':
      return both(eye('wide', 0, -10));
    case 'wave':
      return { left: eye('sparkle', 8, -8, 6), right: eye('closed', 8, 4, -4) };
    case 'jiggles':
      return { left: eye('wide', -12, -8, -8), right: eye('sparkle', 12, -6, 8) };
    case 'yawns':
      return both(eye('sleepy', 0, 14));
    case 'etude_balancing_eyes':
      return { left: eye('balance', -14, -18, -12), right: eye('balance', 14, 14, 12) };
    case 'curious':
      return { left: eye('curious', 14, -14, 8), right: eye('squint', 10, 4, 4) };
    case 'none':
      return null;
  }
}

/** Expressive eye pose paired with each Eney state. */
export function poseForState(state: MorfState): FacePose | null {
  switch (state) {
    case 'thinking':
      return both(eye('squint', -16, -16, -6));
    case 'searching':
      return { left: eye('curious', 22, -12, 6), right: eye('wide', 22, -14, 6) };
    case 'readingAloud':
      return both(eye('sparkle', 0, -6));
    case 'voiceInput':
      return both(eye('wide', 0, -10));
    case 'still':
      return REST;
    case 'idle':
      return null;
  }
}

/** Blend pointer gaze offset into an EyePose (PointAnimator / CharacterPushInteractor gaze tracking). */
export function applyGazeOffset(pose: EyePose, gazeX: number, gazeY: number): EyePose {
  if (gazeX === 0 && gazeY === 0) return pose;
  return {
    ...pose,
    dx: Math.round((pose.dx + gazeX * 26) * 10) / 10,
    dy: Math.round((pose.dy + gazeY * 18) * 10) / 10,
    rotate: Math.round((pose.rotate + gazeX * 5) * 10) / 10,
  };
}

export type Twitch = 'left' | 'right' | 'both';

export function nextTwitch(random: () => number = Math.random): Twitch {
  const roll = random();
  if (roll < 0.4) return 'left';
  if (roll < 0.8) return 'right';
  return 'both';
}
