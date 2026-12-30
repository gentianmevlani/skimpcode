import { BookLift } from '@/components/BookLift';
import { LiftTable } from '@/components/LiftTable';
import { Disclosure } from '@/components/motion/Disclosure';
import { GlassHeader } from '@/components/motion/GlassHeader';
import { MagneticButton } from '@/components/motion/MagneticButton';
import { Reveal } from '@/components/motion/Reveal';
import { Button } from '@/components/ui/Button';
import { LIFTS, useFixtures } from '@/data/fixtures';
import { ReferenceHero } from '@/reference/ReferenceHero';

export function App() {
  const { status, rows, retry, save } = useFixtures(LIFTS);

  return (
    <>
      <GlassHeader>
        <a href="#main" className="mr-auto inline-flex min-h-touch items-center text-lead font-semibold">Skerry Yard</a>
        <nav aria-label="Main" className="flex gap-6 text-small *:inline-flex *:min-h-touch *:min-w-touch *:items-center *:underline-offset-4 *:hover:underline">
          <a href="#lifts">Lifts</a>
          <a href="#arrive">Coming in</a>
        </nav>
      </GlassHeader>

      <main id="main" tabIndex={-1} className="focus:outline-none">
        <ReferenceHero action={<BookLift onBook={save} trigger={<MagneticButton>Book a lift</MagneticButton>} />} />

        <section id="lifts" aria-labelledby="lifts-title" className="mx-auto max-w-page px-gutter pt-section">
          <h2 id="lifts-title" className="text-title">On the hoist this week</h2>
          <p className="mt-3 mb-8 max-w-prose text-2">Sample data: these boats, owners and prices are made up.</p>
          <LiftTable status={status} rows={rows} onRetry={retry} action={<BookLift onBook={save} trigger={<Button>Book a lift</Button>} />} />
        </section>

        <section id="arrive" aria-labelledby="arrive-title" className="mx-auto grid max-w-page gap-x-6 gap-y-8 px-gutter py-section lg:grid-cols-12">
          <div className="picture aspect-4/3 rounded-card lg:col-span-7 lg:aspect-auto">
            <img src="/media/morning-hills.webp" width={1200} height={750} loading="lazy" alt="Hills one behind the other in morning fog, darkest at the front" />
          </div>
          <Reveal className="lg:col-span-5 lg:pl-10">
            <h2 id="arrive-title" className="mb-6 text-title">Coming in from the sound</h2>
            <Disclosure group="arrive" title="Finding the channel" open>
              Keep the white beacon in line with the slip. The bank to the north dries, and it moves a little every winter.
            </Disclosure>
            <Disclosure group="arrive" title="If you miss the tide">
              Pick up the yellow mooring off the point. It is free for one night, holds 12 tonnes and has 3 m at low water.
            </Disclosure>
            <Disclosure group="arrive" title="Getting ready for the hoist">
              Take the log out, tie the backstay off and mark where the slings go. Have two lines and four fenders on each side.
            </Disclosure>
            <Disclosure group="arrive" title="What a lift costs">
              $52.00 a metre for lift, wash and relaunch. After the first night ashore, standing is $11.50 a day.
            </Disclosure>
          </Reveal>
        </section>
      </main>

      <footer className="border-t border-subtle">
        <p className="mx-auto max-w-page px-gutter py-8 text-small text-2">Skerry Yard is an invented place. Tide times are for the page, not for navigation.</p>
      </footer>
    </>
  );
}
