import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexModels, parseAgyModels } from '../electron/agent-accounts';

describe('live model lists', () => {
  it('folds agy effort variants into one row per model', () => {
    const out = 'Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-low\tGemini Neon (Low)\ngemini-helium-xhigh\tGemini Helium (XHigh)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n';
    expect(parseAgyModels(out)).toEqual([
      { id: 'gemini-4-neon', label: 'Gemini Neon' },
      { id: 'gemini-helium', label: 'Gemini Helium' },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    ]);
  });
  it('keeps only listed Codex models', () => {
    const p = join(mkdtempSync(join(tmpdir(), 'cx-')), 'models_cache.json');
    writeFileSync(p, JSON.stringify({ models: [
      { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list' },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
    ] }));
    expect(codexModels(p)).toEqual([{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' }]);
    expect(codexModels(join(tmpdir(), 'missing-models.json'))).toEqual([]);
  });
});
