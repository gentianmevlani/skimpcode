/**
 * Who answers a Right Option hold. HoldToTalk types dictated words into whatever box has focus; a surface
 * that runs its own dictation (the Morf capsule's mic) claims the hold while it is up, so one hold is only
 * ever heard by one chain. The last claim wins; releasing a stale claim does nothing.
 */
export type HoldOwner = (down: boolean) => void;

let owner: HoldOwner | null = null;

export function claimVoiceHold(next: HoldOwner): () => void {
  owner = next;
  return () => {
    if (owner === next) owner = null;
  };
}

export function voiceHoldOwner(): HoldOwner | null {
  return owner;
}
