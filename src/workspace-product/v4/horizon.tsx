import { useId } from 'react';

/** Decorative landscape. All layers use the active palette, including light themes. */
export function Horizon({ night = false }: { readonly night?: boolean }) {
  const id = useId();
  return (
    <svg viewBox="0 0 480 128" className="view-horizon" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={id + 'sky'}>
          <stop stopColor="currentColor" stopOpacity=".24" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + 'water'} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".24" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <ellipse cx="260" cy="66" rx="198" ry="65" fill={`url(#${id}sky)`} />
      <g fill="currentColor">
        {night ? <>
          <path d="M284 17a19 19 0 1 0 20 27 20 20 0 0 1-20-27Z" />
          <path d="M187 27l1.4 5.6L194 34l-5.6 1.4L187 41l-1.4-5.6L180 34l5.6-1.4ZM352 36l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z" />
          {[[131,47],[216,19],[246,38],[319,54],[326,18],[384,47],[171,55],[111,62],[235,49],[301,26],[365,22]].map(([x,y]) =>
            <circle key={x} cx={x} cy={y} r="1.1" opacity=".76" />)}
        </> : <circle cx="240" cy="59" r="28" opacity=".68" />}
      </g>
      <g stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" fill="currentColor">
        <path opacity=".28" d="M38 89l76-16 16 2 65-25 38 14 11-4 55 17 24-8 32 5 85 15" />
        <path fill="var(--t-canvas)" stroke="none" d="M0 92l74-10 74-24 40 21 33 0 39 10 46-16 30-15 22 6 23-9 59 22 40 6v10Z" />
        <path fillOpacity=".13" strokeOpacity=".65" d="M0 92l74-10 74-24 40 21 33 0 39 10 46-16 30-15 22 6 23-9 59 22 40 6v10Z" />
        <path fill="var(--t-canvas)" strokeOpacity=".8" d="M0 89l70-16 26 6 31-2 61 13 23 3h62l66-14 33 1 37-10 71 17v10H0Z" />
      </g>
      <path fill={`url(#${id}water)`} d="M0 98h480v29H0z" />
      <path stroke="currentColor" strokeLinecap="round" opacity=".55" d="M144 102h35m27 2h60m-44 5h62m-52 6h17m-12 6h10m31-19h40m-132 8h19m105 1h17" />
    </svg>
  );
}
