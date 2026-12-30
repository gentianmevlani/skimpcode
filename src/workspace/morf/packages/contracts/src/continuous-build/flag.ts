// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Continuous Build feature flag. Default off: with it off, the existing Build
 * flow (unified-desktop W2/W6) runs unchanged. Every lane gates new behaviour
 * on `isContinuousBuildEnabled`; CB-06 owns the desktop setting UI.
 */
export const CONTINUOUS_BUILD_FLAG = {
  /** Desktop settings key (apps/desktop/shared/settings.ts, added by CB-06). */
  setting: 'continuousBuild',
  /** Development override; '1' enables, anything else defers to the setting. */
  env: 'WHOLESTACK_CONTINUOUS_BUILD',
} as const;

export function isContinuousBuildEnabled(input: {
  setting?: boolean | null;
  env?: Readonly<Record<string, string | undefined>>;
}): boolean {
  if (input.env?.[CONTINUOUS_BUILD_FLAG.env] === '1') return true;
  return input.setting === true;
}
