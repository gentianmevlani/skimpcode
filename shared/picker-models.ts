export const pickerProviders = [
  { id: 'ollama', label: 'Ollama', billingMode: 'local-model' },
  { id: 'lmstudio', label: 'LM Studio', billingMode: 'local-model' },
  { id: 'llamacpp', label: 'llama.cpp', billingMode: 'local-model' },
  { id: 'mlx', label: 'MLX', billingMode: 'local-model' },
  { id: 'gpt4all', label: 'GPT4All', billingMode: 'local-model' },
  { id: 'cursor', label: 'Cursor Ask', billingMode: 'subscription-cli' },
  { id: 'opencode', label: 'OpenCode Go', billingMode: 'subscription-cli' },
  { id: 'skimpcode-cloud', label: 'SkimpCode Cloud', billingMode: 'cloud-seat' },
] as const;

export type PickerProvider = typeof pickerProviders[number]['id'];
export interface PickerModel {
  provider: PickerProvider;
  id: string;
  label: string;
}
export const pickerOptions = pickerProviders.map(p => ({
  ...p, providerId: p.id, modelId: 'unavailable', sessionLifecycle: 'stateless-context-managed' as const,
}));
