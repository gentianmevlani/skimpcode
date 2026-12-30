import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';

import {
  applyGazeOffset,
  BLINK,
  eyePath,
  nextAccent,
  nextPose,
  nextTwitch,
  poseForAccent,
  poseForState,
  REST,
  type EyePose,
  type FacePose,
  type MorfAccent,
  type MorfState,
  type Twitch,
} from '../lib/morf-face';
import './morf-character.css';

const ART = './assets/morf/character';
/** Where each eye sits on the 1254-unit artwork. */
const LEFT_EYE = { x: 533.5, y: 608 };
const RIGHT_EYE = { x: 795, y: 648.5 };

const between = (low: number, high: number) => low + Math.random() * (high - low);
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function Eye({ at, pose }: { at: { x: number; y: number }; pose: EyePose }) {
  const place: CSSProperties = { transform: `translate(${at.x + pose.dx}px, ${at.y + pose.dy}px) rotate(${pose.rotate}deg)` };
  const path = eyePath(pose.shape);
  return (
    <g className="morf-char__eye" style={place}>
      <path d={path} style={{ d: `path('${path}')` } as CSSProperties} />
    </g>
  );
}

export interface MorfCharacterProps {
  readonly className?: string;
  /** Eney CharacterContent state ('idle' | 'thinking' | 'searching' | 'readingAloud' | 'voiceInput' | 'still'). */
  readonly state?: MorfState;
  /** Enables PointAnimator pointer push/tilt & eye gaze tracking when hovered. Defaults to true. */
  readonly interactive?: boolean;
}

/**
 * Morf as a living character with Eney-grade fluid motion:
 * - Continuous passive `breath` + `floating` hover with inverse ground shadow pulse (`ShadowRenderer`)
 * - Periodic Eney accents every 4–9s (`bounce`, `wave`, `jiggles`, `yawns`, `etude_balancing_eyes`, `happy_1`, `happy_2`, `curious`)
 * - Physics-based `PointAnimator` / `CharacterPushInteractor` pointer attraction, body tilt, and eye gaze tracking
 */
export function MorfCharacter({ className = '', state = 'idle', interactive = true }: MorfCharacterProps) {
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pressTimer.current), []);
  const [pose, setPose] = useState<FacePose>(() => poseForState(state) ?? REST);
  const [twitch, setTwitch] = useState<Twitch | null>(null);
  const [accent, setAccent] = useState<MorfAccent>('none');
  const [gaze, setGaze] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [push, setPush] = useState<{ readonly x: number; readonly y: number; readonly tilt: number }>({
    x: 0,
    y: 0,
    tilt: 0,
  });

  useEffect(() => {
    const statePose = poseForState(state);
    if (statePose) setPose(statePose);
  }, [state]);

  useEffect(() => {
    if (state === 'still') return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (run: () => void, ms: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms);
      timers.add(timer);
    };

    let current = poseForState(state) ?? REST;
    let currentAccent: MorfAccent = 'none';

    const look = () => {
      const stateOverride = poseForState(state);
      current = stateOverride ?? nextPose(current);
      setPose(current);
      later(look, between(1500, 3400));
    };

    const blink = () => {
      setPose(BLINK);
      later(() => setPose(current), 135);
      later(blink, between(2600, 6200));
    };

    const wiggle = () => {
      setTwitch(nextTwitch());
      later(() => setTwitch(null), 920);
      later(wiggle, between(2800, 7400));
    };

    // Eney CharacterContent idle.accents: trigger a fluid body + face accent every 4.2s–8.8s
    const playAccent = () => {
      if (state === 'idle') {
        const picked = nextAccent(currentAccent);
        currentAccent = picked;
        setAccent(picked);
        const accentPose = poseForAccent(picked);
        if (accentPose) {
          current = accentPose;
          setPose(accentPose);
        }
        if (picked === 'wave') setTwitch('right');
        else if (picked === 'bounce' || picked === 'happy_1') setTwitch('both');
        later(() => {
          setAccent('none');
          setTwitch(null);
          current = REST;
          setPose(REST);
        }, 1250);
      }
      later(playAccent, between(4200, 8800));
    };

    later(look, 1600);
    later(blink, 2400);
    later(wiggle, 1200);
    later(playAccent, 3800);
    return () => timers.forEach(clearTimeout);
  }, [state]);

  const onPointerMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!interactive || state === 'still') return;
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp(((e.clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
    const ny = clamp(((e.clientY - rect.top) / rect.height - 0.5) * 2, -1, 1);
    // PointAnimator / CharacterPushInteractor: subtle damped push away from pointer edge + magnetic gaze toward pointer
    setGaze({ x: nx, y: ny });
    setPush({
      x: Math.round(nx * 6.5 * 10) / 10,
      y: Math.round(ny * 5.0 * 10) / 10,
      tilt: Math.round(nx * 4.8 * 10) / 10,
    });
  };

  const onPointerLeave = () => {
    if (!interactive) return;
    setGaze({ x: 0, y: 0 });
    setPush({ x: 0, y: 0, tilt: 0 });
  };

  const onPointerDown = () => {
    if (!interactive || state === 'still') return;
    setAccent('bounce');
    setTwitch('both');
    const celebrate = poseForAccent('bounce');
    if (celebrate) setPose(celebrate);
    // The accent ends like an idle one, so the next press plays the bounce again.
    window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => {
      setAccent('none');
      setTwitch(null);
      setPose(poseForState(state) ?? REST);
    }, 1250);
  };

  const leftEye = applyGazeOffset(pose.left, gaze.x, gaze.y);
  const rightEye = applyGazeOffset(pose.right, gaze.x, gaze.y);

  const motionVars: CSSProperties | undefined =
    push.x !== 0 || push.y !== 0 || push.tilt !== 0
      ? ({
          '--morf-push-x': `${push.x}px`,
          '--morf-push-y': `${push.y}px`,
          '--morf-tilt': `${push.tilt}deg`,
        } as CSSProperties)
      : undefined;

  return (
    <span
      ref={rootRef}
      className={`morf-char ${className}`.trim()}
      data-state={state}
      data-accent={accent !== 'none' ? accent : undefined}
      data-twitch={twitch ?? undefined}
      style={motionVars}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onPointerDown={onPointerDown}
      aria-hidden="true"
    >
      <span className="morf-char__shadow" />
      <span className="morf-char__stage">
        <span className="morf-char__rig">
          <img className="morf-char__antenna morf-char__antenna--left" src={`${ART}/antenna-left.png`} alt="" draggable={false} />
          <img className="morf-char__antenna morf-char__antenna--right" src={`${ART}/antenna-right.png`} alt="" draggable={false} />
          <img className="morf-char__body" src={`${ART}/body.png`} alt="" draggable={false} />
          <svg className="morf-char__face" viewBox="0 0 1254 1254">
            <Eye at={LEFT_EYE} pose={leftEye} />
            <Eye at={RIGHT_EYE} pose={rightEye} />
          </svg>
        </span>
      </span>
    </span>
  );
}
