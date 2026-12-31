/** The models a Vercel Token Pass covers (https://vercel.com/docs/ai-gateway/token-pass), the one that gets the most use out of the allowance first. */
export const TOKEN_PASS_MODELS = [
  ['zai/glm-5.3', 'GLM 5.3 · goes furthest'],
  ['zai/glm-5.4', 'GLM 5.4'],
  ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['moonshotai/kimi-k3', 'Kimi K3'],
  ['moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['amazon/ergo-1.0', 'Amazon Ergo 1.0'],
  ['zai/glm-5.3-flash', 'GLM 5.3 Flash'],
] as const;

export const isTokenPassModel = (id: unknown): id is string => TOKEN_PASS_MODELS.some(([model]) => model === id);
