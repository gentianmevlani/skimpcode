/** Settings and the desktop runner must agree, including isolated provider fixtures. */
export function liveExecutionEnabled(): boolean {
  const override = process.env.ISLX_ENABLE_LIVE_PROVIDER_EXEC;
  if (override === '1' || override === '0') return override === '1';
  return process.env.ISLX_BACKGROUND_TEST !== '1' && process.env.ISLX_ZERO_LIVE_SPEND !== '1';
}
