/**
 * What a test or a development build may switch on from outside. The app people install ignores all of it: one line in a
 * terminal would otherwise open the paid parts, or send the app to a server that calls everyone paid.
 */
export function devSwitches(packaged: boolean, env: Readonly<Record<string, string | undefined>> = process.env) {
  return { cloudConfig: packaged ? undefined : env.SKIMPCODE_CLOUD_DESKTOP_CONFIG, skipSeat: !packaged && env.ISLX_BACKGROUND_TEST === '1' };
}
