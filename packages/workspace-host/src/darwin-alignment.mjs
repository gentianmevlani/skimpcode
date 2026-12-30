// Bound memory for statement alignment. An unchanged statement is a fence
// only when both the structural digest and the printed syntax agree.
export function alignStatements(left, right, hash, equal) {
  const n = left.length,
    m = right.length;
  if ((n + 1) * (m + 1) > 65536) return null;
  const a = Array.from(left, hash),
    b = Array.from(right, hash);
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const gaps = [];
  let i = 0,
    j = 0,
    x = 0,
    y = 0;
  function flush() {
    if (i > x || j > y)
      gaps.push({ before: left.slice(x, i), after: right.slice(y, j), next: left[i], previous: left[x - 1] });
  }
  while (i < n && j < m) {
    if (a[i] === b[j] && equal(left[i], right[j])) {
      flush();
      x = ++i;
      y = ++j;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  i = n;
  j = m;
  flush();
  return gaps;
}
