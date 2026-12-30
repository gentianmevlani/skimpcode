import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import type { Lift } from '@/data/fixtures';
import { money } from '@/format';

const PER_METRE = 52;
const DEEPEST = 2.6;

interface BookLiftProps {
  trigger: ReactNode;
  onBook: (lift: Lift) => Promise<void>;
}

/** Books one lift and wash. What was typed stays when the request fails. */
export function BookLift({ trigger, onBook }: BookLiftProps) {
  const [open, setOpen] = useState(false);
  const [length, setLength] = useState('8.4');
  const [errors, setErrors] = useState<{ boat?: string; length?: string; draught?: string; form?: string }>({});
  const [saving, setSaving] = useState(false);
  const fee = Number(length) > 0 && Number(length) <= 14 ? Number(length) * PER_METRE : null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = new FormData(form);
    const boat = String(typed.get('boat')).trim();
    const draught = Number(typed.get('draught'));
    const wrong = {
      ...(!boat && { boat: 'Give the name on the hull.' }),
      ...(fee === null && { length: 'The hoist takes 1 to 14 m.' }),
      ...(!(draught > 0 && draught <= DEEPEST) && { draught: `The dock takes up to ${DEEPEST} m.` }),
    };
    setErrors(wrong);
    const [first] = Object.keys(wrong);
    if (first) return form.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();

    setSaving(true);
    try {
      await onBook({
        id: crypto.randomUUID(), boat, draughtM: draught, lengthM: Number(length), fee: fee!, status: 'to confirm',
        startsAt: `${String(typed.get('day'))}T08:00`, owner: String(typed.get('owner')).trim() || 'No owner given', model: 'Added just now', job: 'Lift, wash, relaunch',
      });
      setOpen(false);
    } catch {
      setErrors({ form: 'The yard did not answer, so nothing is booked yet. Your details are still here: send them again.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger} title="Book a lift" description="Lift, pressure wash and relaunch on one tide. We confirm by phone the day before.">
      <form noValidate onSubmit={submit} className="grid grid-cols-2 gap-x-4 gap-y-2">
        <Field label="Boat" name="boat" autoComplete="off" error={errors.boat} className="col-span-2" />
        <Field label="Owner" name="owner" autoComplete="name" className="col-span-2" />
        <Field label="Length, m" name="length" inputMode="decimal" value={length} onChange={(event) => setLength(event.target.value)} error={errors.length} />
        <Field label="Draught, m" name="draught" inputMode="decimal" defaultValue="1.4" error={errors.draught} />
        <Field label="Day" name="day" type="date" min="2026-03-24" max="2026-04-30" defaultValue="2026-03-30" className="col-span-2" />
        {errors.form && <p role="alert" className="col-span-2 pb-2 text-small text-danger">{errors.form}</p>}
        <div className="col-span-2 flex flex-wrap items-center justify-between gap-4">
          <p className="text-lead font-semibold">{fee === null ? 'No price yet' : money(fee)}</p>
          <Button type="submit" disabled={saving}>{saving ? 'Sending' : 'Book this lift'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
