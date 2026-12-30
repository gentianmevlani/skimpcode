import { expect, it } from 'vitest';
import { toastMs } from '../src/workspace-product/v4/toast';

it('a short message goes quickly, a long one stays long enough to read, an error longer still', () => {
  const long = 'A message with quite a few more words than that, which takes someone a good while longer to read to the end.';
  expect(toastMs('Saved.', 'ok')).toBe(3600);
  expect(toastMs(long, 'ok')).toBeGreaterThan(6000);
  expect(toastMs('Could not save.', 'error')).toBe(8000);
  expect(toastMs(long, 'error')).toBeGreaterThan(toastMs(long, 'ok'));
  expect(toastMs('x'.repeat(5000), 'error')).toBeLessThanOrEqual(20_000);
});
