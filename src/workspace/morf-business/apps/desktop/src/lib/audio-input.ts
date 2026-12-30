import { AUDIO_INPUT_KEY, audioInputDevice } from '../../shared/audio-input';
import { settingsController } from '../settings/store';

/** Read the current choice at capture time; never silently substitute a different microphone. */
export function microphoneConstraints(base: MediaTrackConstraints = {}): MediaTrackConstraints {
  const deviceId = audioInputDevice(settingsController().getSnapshot().settings.extras[AUDIO_INPUT_KEY]);
  return { ...base, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) };
}
