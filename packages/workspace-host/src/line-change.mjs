// Keep one contiguous edit against a full original. Preserving CR characters
// and trailing empty lines lets callers reconstruct the exact bytes.
export function lineChange(before, after) {
  const a = before.split('\n'),
    b = after.split('\n');
  let start = 0,
    tail = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (tail < Math.min(a.length, b.length) - start && a[a.length - tail - 1] === b[b.length - tail - 1])
    tail++;
  return {
    firstLine: start + 1,
    deleteLines: a.length - start - tail,
    insertLines: b.slice(start, b.length - tail),
  };
}
