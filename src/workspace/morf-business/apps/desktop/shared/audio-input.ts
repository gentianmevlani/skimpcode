/** Non-secret, device-local preference. Device IDs are opaque browser identifiers. */
export const AUDIO_INPUT_KEY = 'audio-input';
export function audioInputDevice(raw: unknown): string {
  const id = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).deviceId : undefined;
  return typeof id === 'string' && id.length <= 512 && !/[\u0000-\u001f\u007f]/.test(id) && id !== 'default' ? id : '';
}
