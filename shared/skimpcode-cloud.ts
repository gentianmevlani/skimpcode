/** The open-source build has no SkimpCode account. These are the shapes the screens that ask about one still read. */
export const AGENT_NAME = 'Agent SKIM1.0';
/** What the OpenCode CLI serves. */
export const OPENCODE_MODELS = ['glm-5.3-flash', 'glm-5.3', 'minimax-m3.1-flash', 'kimi-k3.1-pro'] as const;

export interface CloudUsage {
  subscription: 'none' | 'active';
  byModel: Record<string, unknown>;
  account?: string;
}
export type CloudAction = { type: 'usage' | 'signIn' | 'verify' | 'signOut' };
export interface CloudAccountView {
  mode: 'preview' | 'live';
  signedIn?: boolean;
  canSignIn?: boolean;
  userCode?: string;
  usage?: CloudUsage;
  error?: string;
  notice?: string;
}
