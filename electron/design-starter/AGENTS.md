# How to work here

Vite, React 19, TypeScript, Tailwind v4, Radix, motion. The page is a sample: replace its subject, keep its standard.

- **Look.** `<html data-look="editorial | obsidian | hardware">` in `index.html`. Pick one and keep it. Build with token names and all three work.
- **Tokens.** Raw colours, sizes and curves live only in `src/styles/tokens.css`. Tailwind's own scales are off: `bg-blue-500`, `text-lg`, `p-7` and `shadow-md` make no CSS. Never write `p-[13px]`.
  - Colour: `bg-surface-0` to `-3`, `text-1` to `text-3`, `border-subtle`, `border-strong`, `accent`, `accent-text`, `danger`, `success`.
  - Type: `text-display`, `text-title`, `text-lead`, `text-body`, `text-small`; `font-normal`, `font-semibold`.
  - Space: 0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24 (4px each), `touch`, `gutter`, `section`. Widths: `max-w-page`, `max-w-lead`, `max-w-prose`.
  - `card` (padding, corner and edge of a group), `rounded-inner` inside it, `picture` around an `<img>`, `duration-fast | base | slow`, `ease-enter | exit | move`.
  - Need a new value? Add a token to every look and map it in `src/styles/app.css`.
- **Copy from** `src/reference/ReferenceHero.tsx`: its spacing, states and phone layout. Do not copy its subject.
- **Parts.** Read `src/components/motion/manifest.json` before writing any animation. Buttons, dialogs, fields and tabs are in `src/components/ui/`.
- **Icons** come from `@/icons`. **Pictures** come from `public/media/manifest.json`; copy the size and alt text. No invented addresses, no long inline SVG.
- **Data.** Load every list with `useFixtures(ROWS)` and show it in `StateView`: loading, empty, error with retry, filled, pending. It must hold up with no rows, 1,200 rows, a 70-letter word and a failed request.
- **Words.** Plain and specific to the product. Real-looking names and amounts, such as $14,820.40. Say when data is sample data.
- **Phones.** 44px targets (`min-h-touch`), no sideways scroll from 320px up, visible focus, Escape closes what opened.

Check before you finish: `npm run build` (design lint, types, bundle). To see a hard case, run
`window.__SKIMP_CHAOS_MODE__ = 'zero_items'` before the app loads; also `extreme_strings`, `high_cardinality`, `network_jitter_500`.
