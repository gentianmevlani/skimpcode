import { describe, expect, it } from 'vitest';
import { usageLimit } from '../shared/agent-fallback';

describe('usage limit detection', () => {
  it('recognizes each provider\'s usage-limit message', () => {
    for (const text of [
      "You've hit your usage limit. Upgrade to Pro or try again at 8:37 AM.",
      'Claude AI usage limit reached|1764730800',
      '5-hour limit reached ∙ resets 3pm',
      "You've hit your 5-hour limit · resets 5:10pm (America/Denver) · out of usage credits",
      'Error: 429 RESOURCE_EXHAUSTED: Quota exceeded for quota metric',
      'Rate limit reached for requests. Please retry later.',
      'You exceeded your current quota, please check your plan and billing details.',
    ]) expect(usageLimit(text).limited, text).toBe(true);
  });

  it('ignores ordinary failures', () => {
    for (const text of [
      'The coding agent did not finish: tests failed. Nothing was applied to your code.',
      'The change needs review. Rate-limit middleware added. See its receipt in Tasks.',
      'Stopped. Nothing was applied to your code.',
      '',
    ]) expect(usageLimit(text).limited, text).toBe(false);
  });

  it('reads when the limit resets', () => {
    expect(usageLimit("You've hit your usage limit. Try again at 8:37 AM.").resetsAt).toBe('8:37 AM');
    expect(usageLimit('5-hour limit reached ∙ resets 3pm').resetsAt).toBe('3pm');
    expect(usageLimit('Rate limit reached for requests.').resetsAt).toBeNull();
  });
});
