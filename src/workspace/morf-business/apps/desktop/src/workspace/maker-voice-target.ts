import { createContext, useContext } from 'react';

export interface MakerVoiceTarget {
  readonly element: HTMLElement;
  readonly label: string;
  readonly value: string;
  readonly apply: (text: string) => boolean | void | Promise<boolean | void>;
}

export const MakerVoiceSelection = createContext<((target: MakerVoiceTarget) => void) | null>(null);

/** Use the owner's existing field setter, never a synthetic input event or an arbitrary selector. */
export function useMakerVoiceField(label: string, value: string, apply: MakerVoiceTarget['apply'], disabled = false) {
  const select = useContext(MakerVoiceSelection);
  const pick = (event: { currentTarget: HTMLElement }) => {
    if (!disabled) select?.({ element: event.currentTarget, label, value, apply });
  };
  return select && !disabled ? {
    'data-maker-voice-value': value,
    onFocus: pick,
    onClick: pick,
  } : {};
}

/** Allow direct dictation and the same value introduced as “change it to …”. */
export function spokenFieldValue(words: string, label?: string): string {
  const input = words.trim();
  const change = /^(?:please\s+)?(?:change|set|replace|make(?=\s+(?:it|this|that)\b))\s+(.+?)\s+(?:to|with)\s+(.+)$/is.exec(input);
  const target = change?.[1]?.toLowerCase().replace(/^the\s+/, '');
  if (target && label && !/^(?:it|this|that)(?: field| value)?$/.test(target) && target !== label.toLowerCase()) {
    throw new Error(`Select ${target} before changing it.`);
  }
  return (change?.[2] ?? input).trim().replace(/^[“"](.+)[”"]\.?$/, '$1');
}

export function spokenDecimal(text: string): string | null {
  const value = text.replace(/[.!?]$/, '').trim();
  const match = /^(?:\$\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?|\.\d{1,2})(?:\s*(?:dollars?|hours?|minutes?|percent))?(?:\s*(?:per |an? |\/)(?:hour|item|day))?$/i.exec(value);
  return match ? match[1]!.replace(/,/g, '') : null;
}
