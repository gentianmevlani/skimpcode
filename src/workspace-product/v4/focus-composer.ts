/**
 * Puts the caret in the focused conversation's prompt box, once it is on screen. The box of the conversation before can still
 * be the one there, and takes the caret with it when it goes, so for a third of a second a lost caret is put back.
 */
export function focusComposer(): void {
  let placed = false;
  const look = (left: number) => void requestAnimationFrame(() => {
    const box = !placed || document.activeElement === document.body
      ? document.querySelector<HTMLElement>('.v4-work-host .chat-pane-slot:not([hidden]) .composer textarea') : null;
    if (box) { box.focus(); placed = true; }
    if (left) look(left - 1);
  });
  look(20);
}
