/**
 * Integrations, API keys and per-role models: the data-driven registry and the
 * typed IPC contract shared by main, preload, renderer and the browser mock.
 *
 * Nothing in this file is a secret, and nothing that crosses IPC toward the
 * renderer carries one: the renderer sees `MaskedSecret` values only. Secrets
 * live in the main process, encrypted with Electron safeStorage (the OS
 * keychain), see electron/integration-vault.ts.
 *
 * Every endpoint below was taken from the provider's public API docs. Each
 * `test` call is a cheap, read-only GET (Linear's GraphQL `viewer` query is the
 * one POST, and it only reads).
 */


export type IntegrationAuthType = 'oauth' | 'device-flow' | 'api-key';
export type IntegrationCategory = 'payments' | 'analytics' | 'code' | 'hosting' | 'database' | 'email' | 'monitoring' | 'messaging' | 'productivity' | 'voice' | 'model' | 'social';

export interface IntegrationField {
  /** Stable key, also the vault slot. */
  readonly key: string;
  readonly label: string;
  /** Secret fields are encrypted in the keychain and shown masked; others are plain settings. */
  readonly secret: boolean;
  readonly placeholder?: string;
  /** Default for a non-secret field (e.g. the PostHog host). */
  readonly defaultValue?: string;
  /** Source of a regex the value must match (checked in main and in the form). */
  readonly pattern?: string;
  readonly help?: string;
  readonly optional?: boolean;
}

/** How the test call authenticates. `{field}` placeholders in url are filled from field values. */
export type TestAuth =
  | { readonly kind: 'bearer'; readonly field: string }
  | { readonly kind: 'header'; readonly header: string; readonly field: string; readonly prefix?: string; readonly extraHeaders?: Readonly<Record<string, string>> }
  | { readonly kind: 'none' }
  | { readonly kind: 'basic'; readonly userField: string; readonly passwordField: string };

export interface IntegrationTest {
  readonly method: 'GET' | 'POST';
  /** May contain `{fieldKey}` placeholders for non-secret fields (host, account SID). */
  readonly url: string;
  readonly auth: TestAuth;
  /** JSON body for the read-only POST (Linear GraphQL viewer query). */
  readonly body?: string;
  /** Dotted paths tried in order to label the account in the UI (e.g. `login`, `user.email`). */
  readonly labelPaths?: readonly string[];
  /**
   * Dotted paths tried in order to name the workspace, team or organization the account belongs to (Slack's `team`), so
   * two accounts with the same name can be told apart (owner, 2026-11-11: "Distinguish similar account names").
   */
  readonly workspacePaths?: readonly string[];
  /** Some APIs (Slack) answer 200 with `{ ok: false }`. */
  readonly okField?: string;
  readonly description: string;
}

export interface DeviceFlowSpec {
  readonly deviceCodeUrl: string;
  readonly tokenUrl: string;
  /** Env var that holds the OAuth App client id (public, not a secret). */
  readonly clientIdEnv: string;
  /** Field the resulting token is stored in. */
  readonly tokenField: string;
}

export interface OAuthSpec {
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  /** Env var that holds the desktop-app OAuth client id. */
  readonly clientIdEnv: string;
  /** Desktop "installed app" clients (Google) issue a non-confidential secret; optional. */
  readonly clientSecretEnv?: string;
  readonly tokenField: string;
  readonly refreshField?: string;
  readonly extraAuthorizeParams?: Readonly<Record<string, string>>;
}

export interface IntegrationLogo {
  /** Brand colour for the tile. */
  readonly color: string;
  /** Short text mark shown when no glyph is available. */
  readonly mark: string;
  /** Optional 24x24 single-path SVG glyph. */
  readonly svgPath?: string;
}

export interface IntegrationDef {
  readonly id: IntegrationId;
  readonly name: string;
  readonly category: IntegrationCategory;
  readonly description: string;
  readonly logo: IntegrationLogo;
  /** Preferred auth type first; `api-key` is always available as a fallback where listed. */
  readonly authTypes: readonly IntegrationAuthType[];
  readonly fields: readonly IntegrationField[];
  readonly scopes: readonly string[];
  readonly test: IntegrationTest;
  readonly docsUrl: string;
  /** Where to create a key/token. */
  readonly keyUrl?: string;
  /**
   * The deepest page that creates a credential for ISLX, prefilled where the provider
   * supports it (a token name, scopes, a Slack app manifest). Connect opens this; falls back to keyUrl.
   */
  readonly connectUrl?: string;
  readonly deviceFlow?: DeviceFlowSpec;
  readonly oauth?: OAuthSpec;
  /** Model providers: env var the stored key is exposed under to agent runtimes in the main process. */
  readonly keyEnv?: string;
  /** Model providers: OpenAI-compatible base URL. */
  readonly modelBaseUrl?: string;
}

export const INTEGRATION_IDS = [
  'stripe', 'posthog', 'github', 'vercel', 'supabase', 'neon', 'resend', 'composio', 'e2b', 'sentry', 'slack', 'linear',
  'google', 'cloudflare', 'twilio', 'deepgram', 'elevenlabs', 'openrouter', 'openai', 'anthropic', 'cerebras', 'gemini', 'together',
  'x', 'youtube', 'linkedin', 'npm', 'pypi', 'openvsx', 'vsmarketplace', 'gsc', 'bing', 'pulse',
] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/** Connections presented to an ordinary business. Developer Mode exposes the rest. */
export const BUSINESS_INTEGRATIONS: readonly IntegrationId[] = ['stripe', 'slack', 'google'];
export const isDeveloperIntegration = (id: IntegrationId): boolean => !BUSINESS_INTEGRATIONS.includes(id);

const key = (label: string, placeholder: string, extra: Partial<IntegrationField> = {}): IntegrationField => ({
  key: 'apiKey', label, secret: true, placeholder, ...extra,
});

export const INTEGRATIONS: readonly IntegrationDef[] = Object.freeze([
  {
    id: 'stripe', name: 'Stripe', category: 'payments',
    description: 'Payments, subscriptions and payouts for the apps you ship.',
    logo: { color: '#635BFF', mark: 'S' },
    authTypes: ['api-key'],
    fields: [key('Restricted or secret key', 'rk_live_… or sk_test_…', { pattern: '^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$', help: 'A restricted key with Read on Balance, Charges (refunds come with it) and Customers. ISLX only reads.' })],
    // Balance for the Connections test; charges, refunds and customers for the records sync (STRIPE_SYNC_PERMISSIONS).
    scopes: ['balance:read', 'charges:read', 'customers:read'],
    test: { method: 'GET', url: 'https://api.stripe.com/v1/balance', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['livemode'], description: 'GET /v1/balance' },
    docsUrl: 'https://docs.stripe.com/keys', keyUrl: 'https://dashboard.stripe.com/apikeys',
    connectUrl: 'https://dashboard.stripe.com/apikeys/create?name=SkimpCode&permissions%5B%5D=rak_balance_read&permissions%5B%5D=rak_charge_read&permissions%5B%5D=rak_customer_read',
  },
  {
    id: 'posthog', name: 'PostHog', category: 'analytics',
    description: 'Product analytics, feature flags and session replay.',
    logo: { color: '#1D4AFF', mark: 'PH' },
    authTypes: ['api-key'],
    fields: [
      key('Personal API key', 'phx_…', { pattern: '^phx_[A-Za-z0-9]{20,}$' }),
      { key: 'host', label: 'Host', secret: false, defaultValue: 'https://us.posthog.com', placeholder: 'https://us.posthog.com', pattern: '^https://[A-Za-z0-9.-]+(:[0-9]+)?$', help: 'EU cloud: https://eu.posthog.com, or your self-hosted URL.' },
    ],
    scopes: ['project:read'],
    test: { method: 'GET', url: '{host}/api/projects/', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['results.0.name'], description: 'GET /api/projects/' },
    docsUrl: 'https://posthog.com/docs/api', keyUrl: 'https://us.posthog.com/settings/user-api-keys',
    connectUrl: 'https://us.posthog.com/settings/user-api-keys',
  },
  {
    id: 'github', name: 'GitHub', category: 'code',
    description: 'Repos, pull requests and Actions. Sign in with a one-time device code, like VS Code.',
    logo: { color: '#181717', mark: 'GH', svgPath: 'M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 0-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.3-3.1-.2-.4-.6-1.6 0-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.7 18.3 5 18.3 5c.6 1.6.2 2.8.1 3.2.8.8 1.3 1.9 1.3 3.1 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3' },
    authTypes: ['device-flow', 'api-key'],
    fields: [key('Token', 'ghp_… or github_pat_…', { key: 'token', pattern: '^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$', help: 'Filled in for you by "Sign in with GitHub". Or paste a fine-grained personal access token.' })],
    scopes: ['repo', 'read:user', 'workflow'],
    test: { method: 'GET', url: 'https://api.github.com/user', auth: { kind: 'bearer', field: 'token' }, labelPaths: ['login'], description: 'GET /user' },
    docsUrl: 'https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow',
    keyUrl: 'https://github.com/settings/personal-access-tokens/new',
    deviceFlow: { deviceCodeUrl: 'https://github.com/login/device/code', tokenUrl: 'https://github.com/login/oauth/access_token', clientIdEnv: 'WHOLESTACK_GITHUB_CLIENT_ID', tokenField: 'token' },
    connectUrl: 'https://github.com/settings/tokens/new?description=SkimpCode&scopes=repo,read:user,workflow',
  },
  {
    id: 'vercel', name: 'Vercel', category: 'hosting',
    description: 'Deploy previews and production for generated apps.',
    logo: { color: '#000000', mark: '▲' },
    authTypes: ['api-key'],
    fields: [key('Access token', 'Vercel access token', { pattern: '^[A-Za-z0-9_-]{20,}$' })],
    scopes: ['user:read'],
    test: { method: 'GET', url: 'https://api.vercel.com/v2/user', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['user.username', 'user.email'], description: 'GET /v2/user' },
    docsUrl: 'https://vercel.com/docs/rest-api', keyUrl: 'https://vercel.com/account/tokens',
    connectUrl: 'https://vercel.com/account/settings/tokens',
  },
  {
    id: 'supabase', name: 'Supabase', category: 'database',
    description: 'Postgres, auth and storage projects.',
    logo: { color: '#3ECF8E', mark: 'SB' },
    authTypes: ['api-key'],
    fields: [key('Personal access token', 'sbp_…', { pattern: '^sbp_[A-Za-z0-9]{20,}$' })],
    scopes: ['projects:read'],
    test: { method: 'GET', url: 'https://api.supabase.com/v1/projects', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['0.name'], description: 'GET /v1/projects' },
    docsUrl: 'https://supabase.com/docs/reference/api/introduction', keyUrl: 'https://supabase.com/dashboard/account/tokens',
    connectUrl: 'https://supabase.com/dashboard/account/tokens',
  },
  {
    id: 'neon', name: 'Neon', category: 'database',
    description: 'Serverless Postgres with branching.',
    logo: { color: '#00E599', mark: 'N' },
    authTypes: ['api-key'],
    fields: [key('API key', 'napi_…', { pattern: '^[A-Za-z0-9_]{20,}$' }), { key: 'orgId', label: 'Organization ID', placeholder: 'org-… (optional)', secret: false, optional: true, help: 'For an organization API key, select the Neon organization that owns published databases.' }],
    scopes: ['user:read'],
    test: { method: 'GET', url: 'https://console.neon.tech/api/v2/users/me', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['email', 'name'], description: 'GET /api/v2/users/me' },
    docsUrl: 'https://api-docs.neon.tech/reference/getting-started-with-neon-api', keyUrl: 'https://console.neon.tech/app/settings/api-keys',
    connectUrl: 'https://console.neon.tech/app/settings/api-keys',
  },
  {
    id: 'resend', name: 'Resend', category: 'email',
    description: 'Transactional email.',
    logo: { color: '#000000', mark: 'R' },
    authTypes: ['api-key'],
    fields: [key('API key', 're_…', { pattern: '^re_[A-Za-z0-9_]{10,}$', help: 'A "sending access" key cannot list domains; use full access for the test, or skip it.' })],
    scopes: ['domains:read'],
    test: { method: 'GET', url: 'https://api.resend.com/domains', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['data.0.name'], description: 'GET /domains' },
    docsUrl: 'https://resend.com/docs/api-reference/introduction', keyUrl: 'https://resend.com/api-keys',
    connectUrl: 'https://resend.com/api-keys',
  },
  {
    id: 'composio', name: 'Composio', category: 'productivity',
    description: 'One connection that lets SkimpCode use hundreds of your apps (Gmail, Sheets, Notion, HubSpot…), each one asked first.',
    logo: { color: '#0F0F0F', mark: 'C' },
    authTypes: ['api-key'],
    fields: [key('API key', 'ak_…', { help: 'A project key with tool execution allowed. Keys without that permission answer 401.' })],
    scopes: ['tools:execute'],
    test: { method: 'GET', url: 'https://backend.composio.dev/api/v3/tools?limit=1', auth: { kind: 'header', header: 'x-api-key', field: 'apiKey' }, labelPaths: ['items.0.slug'], description: 'GET /api/v3/tools' },
    docsUrl: 'https://docs.composio.dev/reference', keyUrl: 'https://platform.composio.dev',
    connectUrl: 'https://platform.composio.dev',
  },
  {
    id: 'e2b', name: 'E2B', category: 'hosting',
    description: 'Throwaway cloud computers where SkimpCode can run code and try changes without touching your Mac.',
    logo: { color: '#FF8800', mark: 'E' },
    authTypes: ['api-key'],
    fields: [key('API key', 'e2b_…', { help: 'Sandboxes cost money while they run; SkimpCode asks before starting one.' })],
    scopes: ['sandboxes:read'],
    test: { method: 'GET', url: 'https://api.e2b.app/sandboxes', auth: { kind: 'header', header: 'X-API-KEY', field: 'apiKey' }, labelPaths: [], description: 'GET /sandboxes' },
    docsUrl: 'https://e2b.dev/docs', keyUrl: 'https://e2b.dev/dashboard?tab=keys',
    keyEnv: 'E2B_API_KEY',
    connectUrl: 'https://e2b.dev/dashboard?tab=keys',
  },
  {
    id: 'sentry', name: 'Sentry', category: 'monitoring',
    description: 'Errors and performance from your running apps.',
    logo: { color: '#362D59', mark: 'Se' },
    authTypes: ['api-key'],
    fields: [
      key('Auth token', 'sntrys_… or sntryu_…', { pattern: '^[A-Za-z0-9_=-]{20,}$' }),
      { key: 'host', label: 'Host', secret: false, defaultValue: 'https://sentry.io', pattern: '^https://[A-Za-z0-9.-]+(:[0-9]+)?$', help: 'EU: https://de.sentry.io, or your self-hosted URL.' },
    ],
    scopes: ['org:read'],
    test: { method: 'GET', url: '{host}/api/0/organizations/', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['0.slug'], description: 'GET /api/0/organizations/' },
    docsUrl: 'https://docs.sentry.io/api/auth/', keyUrl: 'https://sentry.io/settings/account/api/auth-tokens/',
    connectUrl: 'https://sentry.io/settings/account/api/auth-tokens/new-token/',
  },
  {
    id: 'slack', name: 'Slack', category: 'messaging',
    description: 'Ship notifications and approvals into a channel.',
    logo: { color: '#4A154B', mark: 'Sl' },
    authTypes: ['api-key'],
    fields: [key('Bot token', 'xoxb-…', { pattern: '^xox[bp]-[A-Za-z0-9-]{10,}$', help: 'Create a Slack app, add bot scopes, install it to your workspace and paste the Bot User OAuth Token.' })],
    scopes: ['chat:write', 'channels:read'],
    test: { method: 'GET', url: 'https://slack.com/api/auth.test', auth: { kind: 'bearer', field: 'apiKey' }, okField: 'ok', labelPaths: ['user', 'team'], workspacePaths: ['team'], description: 'auth.test' },
    docsUrl: 'https://api.slack.com/methods/auth.test', keyUrl: 'https://api.slack.com/apps',
    connectUrl: 'https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22SkimpCode%22%7D%2C%22features%22%3A%7B%22bot_user%22%3A%7B%22display_name%22%3A%22ISLX%22%2C%22always_online%22%3Afalse%7D%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22bot%22%3A%5B%22chat%3Awrite%22%2C%22channels%3Aread%22%5D%7D%7D%2C%22settings%22%3A%7B%22org_deploy_enabled%22%3Afalse%2C%22socket_mode_enabled%22%3Afalse%7D%7D',
  },
  {
    id: 'linear', name: 'Linear', category: 'productivity',
    description: 'Issues and roadmaps for the agents to work from.',
    logo: { color: '#5E6AD2', mark: 'L' },
    authTypes: ['api-key'],
    fields: [key('Personal API key', 'lin_api_…', { pattern: '^lin_api_[A-Za-z0-9]{20,}$' })],
    scopes: ['read'],
    test: { method: 'POST', url: 'https://api.linear.app/graphql', auth: { kind: 'header', header: 'Authorization', field: 'apiKey' }, body: '{"query":"{ viewer { id name email } }"}', labelPaths: ['data.viewer.email', 'data.viewer.name'], description: 'GraphQL { viewer } (read-only)' },
    docsUrl: 'https://linear.app/developers/graphql', keyUrl: 'https://linear.app/settings/account/security',
    connectUrl: 'https://linear.app/settings/account/security',
  },
  {
    id: 'google', name: 'Google (Workspace & Analytics)', category: 'analytics',
    description: 'Google Analytics, Search Console and Workspace, via Google sign-in in your browser.',
    logo: { color: '#4285F4', mark: 'G' },
    authTypes: ['oauth'],
    fields: [
      { key: 'accessToken', label: 'Access token', secret: true, help: 'Filled in by "Sign in with Google".' },
      { key: 'refreshToken', label: 'Refresh token', secret: true, optional: true },
    ],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/analytics.readonly'],
    test: { method: 'GET', url: 'https://www.googleapis.com/oauth2/v3/userinfo', auth: { kind: 'bearer', field: 'accessToken' }, labelPaths: ['email'], description: 'GET /oauth2/v3/userinfo' },
    docsUrl: 'https://developers.google.com/identity/protocols/oauth2/native-app',
    oauth: { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', clientIdEnv: 'WHOLESTACK_GOOGLE_CLIENT_ID', clientSecretEnv: 'WHOLESTACK_GOOGLE_CLIENT_SECRET', tokenField: 'accessToken', refreshField: 'refreshToken', extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' } },
  },
  {
    id: 'cloudflare', name: 'Cloudflare', category: 'hosting',
    description: 'DNS, Workers and R2.',
    logo: { color: '#F38020', mark: 'CF' },
    authTypes: ['api-key'],
    fields: [key('API token', 'Cloudflare API token', { pattern: '^[A-Za-z0-9_-]{30,}$' })],
    scopes: ['user:read'],
    test: { method: 'GET', url: 'https://api.cloudflare.com/client/v4/user/tokens/verify', auth: { kind: 'bearer', field: 'apiKey' }, okField: 'success', labelPaths: ['result.status'], description: 'GET /user/tokens/verify' },
    docsUrl: 'https://developers.cloudflare.com/fundamentals/api/get-started/create-token/', keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    connectUrl: 'https://dash.cloudflare.com/profile/api-tokens',
  },
  {
    id: 'twilio', name: 'Twilio', category: 'messaging',
    description: 'SMS and voice.',
    logo: { color: '#F22F46', mark: 'Tw' },
    authTypes: ['api-key'],
    fields: [
      { key: 'accountSid', label: 'Account SID', secret: false, placeholder: 'AC…', pattern: '^AC[a-f0-9]{32}$' },
      { key: 'authToken', label: 'Auth token', secret: true, placeholder: '32 hex characters', pattern: '^[a-f0-9]{32}$' },
    ],
    scopes: ['account:read'],
    test: { method: 'GET', url: 'https://api.twilio.com/2010-04-01/Accounts/{accountSid}.json', auth: { kind: 'basic', userField: 'accountSid', passwordField: 'authToken' }, labelPaths: ['friendly_name'], description: 'GET /Accounts/{sid}.json' },
    docsUrl: 'https://www.twilio.com/docs/usage/api', keyUrl: 'https://console.twilio.com/',
    connectUrl: 'https://console.twilio.com/us1/account/keys-credentials/api-keys',
  },
  {
    id: 'deepgram', name: 'Deepgram', category: 'voice',
    description: 'Streaming speech-to-text: dictation and SkimpCode when GPT-Live is unavailable.',
    logo: { color: '#13EF93', mark: 'D' },
    authTypes: ['api-key'],
    fields: [key('API key', 'Your Deepgram API key', { pattern: '^[A-Za-z0-9]{32,64}$' })],
    scopes: [],
    test: { method: 'GET', url: 'https://api.deepgram.com/v1/projects', auth: { kind: 'header', header: 'Authorization', prefix: 'Token ', field: 'apiKey' }, labelPaths: ['projects.0.name'], description: 'GET /v1/projects' },
    docsUrl: 'https://developers.deepgram.com/docs/authenticating', keyUrl: 'https://console.deepgram.com/',
    connectUrl: 'https://console.deepgram.com/',
  },
  {
    id: 'elevenlabs', name: 'ElevenLabs', category: 'voice',
    description: "SkimpCode's voice when OpenAI's is unavailable.",
    logo: { color: '#111111', mark: '11' },
    authTypes: ['api-key'],
    fields: [key('API key', 'sk_…', { pattern: '^(sk_)?[A-Za-z0-9]{32,64}$' })],
    scopes: [],
    test: { method: 'GET', url: 'https://api.elevenlabs.io/v1/user', auth: { kind: 'header', header: 'xi-api-key', field: 'apiKey' }, labelPaths: ['subscription.tier'], description: 'GET /v1/user' },
    docsUrl: 'https://elevenlabs.io/docs/api-reference/authentication', keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
    connectUrl: 'https://elevenlabs.io/app/settings/api-keys',
  },
  {
    id: 'openrouter', name: 'OpenRouter', category: 'model',
    description: 'Primary model route: one key for GLM, Claude, GPT, Gemini and open-weight models.',
    logo: { color: '#6467F2', mark: 'OR' },
    authTypes: ['api-key'],
    fields: [key('API key', 'sk-or-v1-…', { pattern: '^sk-or-[A-Za-z0-9-]{20,}$' })],
    scopes: [],
    test: { method: 'GET', url: 'https://openrouter.ai/api/v1/key', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['data.label'], description: 'GET /api/v1/key' },
    docsUrl: 'https://openrouter.ai/docs/api-reference/authentication', keyUrl: 'https://openrouter.ai/settings/keys',
    keyEnv: 'OPENROUTER_API_KEY', modelBaseUrl: 'https://openrouter.ai/api/v1',
    connectUrl: 'https://openrouter.ai/settings/keys',
  },
  {
    id: 'openai', name: 'OpenAI', category: 'model',
    description: 'GPT models, direct.',
    logo: { color: '#10A37F', mark: 'AI' },
    authTypes: ['api-key'],
    fields: [
      key('API key', 'sk-…', { pattern: '^sk-[A-Za-z0-9_-]{20,}$' }),
      // Show ISLX's model (electron/vision-model.ts). No default: no OpenAI model is verified for images here.
      { key: 'visionModel', label: 'Image reading model', secret: false, optional: true, placeholder: 'An OpenAI model that reads images', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$', help: 'Used when you show ISLX your screen. ZETA_VISION_MODEL, when set, wins.' },
    ],
    scopes: [],
    test: { method: 'GET', url: 'https://api.openai.com/v1/models', auth: { kind: 'bearer', field: 'apiKey' }, description: 'GET /v1/models' },
    docsUrl: 'https://platform.openai.com/docs/api-reference/authentication', keyUrl: 'https://platform.openai.com/api-keys',
    keyEnv: 'OPENAI_API_KEY', modelBaseUrl: 'https://api.openai.com/v1',
    connectUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic', name: 'Anthropic', category: 'model',
    description: 'Claude models, direct.',
    logo: { color: '#D97757', mark: 'A' },
    authTypes: ['api-key'],
    fields: [key('API key', 'sk-ant-…', { pattern: '^sk-ant-[A-Za-z0-9_-]{20,}$' })],
    scopes: [],
    test: { method: 'GET', url: 'https://api.anthropic.com/v1/models', auth: { kind: 'header', header: 'x-api-key', field: 'apiKey', extraHeaders: { 'anthropic-version': '2023-06-01' } }, description: 'GET /v1/models' },
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started', keyUrl: 'https://console.anthropic.com/settings/keys',
    keyEnv: 'ANTHROPIC_API_KEY',
    connectUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'cerebras', name: 'Cerebras', category: 'model',
    description: 'Fast open-weight inference (the harness default before OpenRouter).',
    logo: { color: '#F05A28', mark: 'C' },
    authTypes: ['api-key'],
    fields: [key('API key', 'csk-…', { pattern: '^csk-[A-Za-z0-9]{20,}$' })],
    scopes: [],
    test: { method: 'GET', url: 'https://api.cerebras.ai/v1/models', auth: { kind: 'bearer', field: 'apiKey' }, description: 'GET /v1/models' },
    docsUrl: 'https://inference-docs.cerebras.ai/api-reference/models', keyUrl: 'https://cloud.cerebras.ai/',
    keyEnv: 'CEREBRAS_API_KEY', modelBaseUrl: 'https://api.cerebras.ai/v1',
    connectUrl: 'https://cloud.cerebras.ai/platform/',
  },
  {
    id: 'gemini', name: 'Google AI (Gemini)', category: 'model',
    description: 'Gemini models, direct.',
    logo: { color: '#8E75B2', mark: 'Ge' },
    authTypes: ['api-key'],
    fields: [key('API key', 'AIza…', { pattern: '^AIza[A-Za-z0-9_-]{30,}$' })],
    scopes: [],
    test: { method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models', auth: { kind: 'header', header: 'x-goog-api-key', field: 'apiKey' }, description: 'GET /v1beta/models' },
    docsUrl: 'https://ai.google.dev/gemini-api/docs/api-key', keyUrl: 'https://aistudio.google.com/app/apikey',
    keyEnv: 'GEMINI_API_KEY',
    connectUrl: 'https://aistudio.google.com/app/apikey',
  },
  {
    id: 'together', name: 'Together AI', category: 'model',
    description: 'Open-weight model candidates for agent routing and cost comparisons.',
    logo: { color: '#0F6FFF', mark: 'T' }, authTypes: ['api-key'],
    fields: [key('API key', 'Together API key', { pattern: '^[A-Za-z0-9_-]{20,}$' })], scopes: [],
    test: { method: 'GET', url: 'https://api.together.xyz/v1/models', auth: { kind: 'bearer', field: 'apiKey' }, description: 'GET /v1/models' },
    docsUrl: 'https://docs.together.ai/docs/quickstart', keyUrl: 'https://api.together.ai/settings/api-keys',
    keyEnv: 'TOGETHER_API_KEY', modelBaseUrl: 'https://api.together.xyz/v1',
    connectUrl: 'https://api.together.ai/settings/api-keys',
  },
  {
    id: 'x', name: 'X', category: 'social',
    description: 'Followers and how your recent posts land.',
    logo: { color: '#000000', mark: 'X' },
    authTypes: ['api-key'],
    fields: [
      key('Bearer token', 'AAAAAAAAAAAAAAAAAAAAA…', { pattern: '^[A-Za-z0-9%_-]{40,}$', help: 'The app-only Bearer Token from your X developer app (Keys and tokens). Reading posts needs the Basic tier or higher; the free tier shows followers only.' }),
      { key: 'handle', label: 'Account', secret: false, placeholder: '@yourhandle', pattern: '^@?[A-Za-z0-9_]{1,15}$' },
    ],
    scopes: ['tweet.read', 'users.read'],
    test: { method: 'GET', url: 'https://api.x.com/2/users/by/username/{handle}', auth: { kind: 'bearer', field: 'apiKey' }, labelPaths: ['data.username'], description: 'GET /2/users/by/username (read-only)' },
    docsUrl: 'https://docs.x.com/x-api/introduction', keyUrl: 'https://developer.x.com/en/portal/dashboard',
    connectUrl: 'https://developer.x.com/en/portal/dashboard',
  },
  {
    id: 'youtube', name: 'YouTube', category: 'social',
    description: 'Subscribers, views and how your latest videos are doing.',
    logo: { color: '#FF0000', mark: 'YT' },
    authTypes: ['api-key'],
    fields: [
      key('API key', 'AIza…', { pattern: '^AIza[A-Za-z0-9_-]{30,}$', help: 'A Google Cloud API key with the YouTube Data API v3 enabled. Public numbers only; no sign-in needed.' }),
      { key: 'channel', label: 'Channel', secret: false, placeholder: '@handle or UC… channel ID', pattern: '^(@[A-Za-z0-9._-]{3,30}|UC[A-Za-z0-9_-]{22})$' },
    ],
    scopes: ['youtube.readonly (public data)'],
    test: { method: 'GET', url: 'https://www.googleapis.com/youtube/v3/channels?part=snippet&forHandle={channel}', auth: { kind: 'header', header: 'x-goog-api-key', field: 'apiKey' }, labelPaths: ['items.0.snippet.title'], description: 'GET /youtube/v3/channels (read-only)' },
    docsUrl: 'https://developers.google.com/youtube/v3', keyUrl: 'https://console.cloud.google.com/apis/credentials',
    connectUrl: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
  },
  {
    id: 'linkedin', name: 'LinkedIn', category: 'social',
    description: 'Followers, impressions and engagement for a LinkedIn company page.',
    logo: { color: '#0A66C2', mark: 'in' },
    authTypes: ['api-key'],
    fields: [
      key('Access token', 'AQV…', { key: 'accessToken', pattern: '^[A-Za-z0-9._~+/=-]{40,}$', help: 'An OAuth token from a LinkedIn app with the Community Management API (scopes r_organization_social, rw_organization_admin), for an admin of the page. Company pages only: LinkedIn does not open personal profile numbers to apps.' }),
      { key: 'organization', label: 'Organization ID', secret: false, placeholder: 'The number in linkedin.com/company/<id>/admin', pattern: '^[0-9]{1,15}$' },
      { key: 'apiVersion', label: 'API version', secret: false, defaultValue: '202606', pattern: '^20[0-9]{4}$', optional: true, help: 'LinkedIn retires each monthly version after about a year. Raise it (YYYYMM) if LinkedIn says the version is no longer active.' },
    ],
    scopes: ['r_organization_social', 'rw_organization_admin'],
    test: { method: 'GET', url: 'https://api.linkedin.com/rest/organizations/{organization}', auth: { kind: 'bearer', field: 'accessToken' }, labelPaths: ['localizedName'], description: 'GET /rest/organizations/{id} (read-only)' },
    docsUrl: 'https://learn.microsoft.com/linkedin/marketing/community-management/', keyUrl: 'https://www.linkedin.com/developers/apps',
    connectUrl: 'https://www.linkedin.com/developers/apps',
  },
  {
    id: 'npm', name: 'npm', category: 'analytics', description: 'Downloads of every package you publish.', logo: { color: '#CB3837', mark: 'npm' },
    authTypes: ['api-key'], fields: [{ key: 'owner', label: 'npm username or @scope', secret: false, placeholder: '@yourscope', pattern: '^[@~]?[a-z0-9][a-z0-9._-]{0,60}$', help: 'Public numbers only, so no key is needed.' }], scopes: [],
    test: { method: 'GET', url: 'https://registry.npmjs.org/-/v1/search?size=1&text={owner}', auth: { kind: 'none' }, description: 'GET /-/v1/search' }, docsUrl: 'https://github.com/npm/registry/blob/main/docs/download-counts.md',
  },
  {
    id: 'pypi', name: 'PyPI', category: 'analytics', description: 'Downloads of your Python packages.', logo: { color: '#3775A9', mark: 'Py' },
    authTypes: ['api-key'], fields: [{ key: 'packages', label: 'Package names, separated by commas', secret: false, placeholder: 'my-package, my-cli', pattern: '^[A-Za-z0-9][A-Za-z0-9._, -]{0,400}$', help: 'Public numbers only, so no key is needed.' }], scopes: [],
    test: { method: 'GET', url: 'https://pypi.org/simple/', auth: { kind: 'none' }, description: 'GET /simple' }, docsUrl: 'https://pypistats.org/api/',
  },
  {
    id: 'openvsx', name: 'Open VSX', category: 'analytics', description: 'Downloads and ratings of your extensions.', logo: { color: '#A60EE5', mark: 'OV' },
    authTypes: ['api-key'], fields: [{ key: 'namespace', label: 'Namespace', secret: false, placeholder: 'your-namespace', pattern: '^[A-Za-z0-9_-]{1,100}$', help: 'The first part of open-vsx.org/extension/<namespace>/… No key is needed.' }], scopes: [],
    test: { method: 'GET', url: 'https://open-vsx.org/api/{namespace}', auth: { kind: 'none' }, description: 'GET /api/{namespace}' }, docsUrl: 'https://open-vsx.org/swagger-ui',
  },
  {
    id: 'vsmarketplace', name: 'VS Marketplace', category: 'analytics', description: 'Installs and ratings of your extensions.', logo: { color: '#0078D4', mark: 'VS' },
    authTypes: ['api-key'], fields: [{ key: 'publisher', label: 'Publisher ID', secret: false, placeholder: 'your-publisher', pattern: '^[A-Za-z0-9-]{1,100}$', help: 'The first part of itemName=<publisher>.<extension>. No key is needed.' }], scopes: [],
    test: { method: 'GET', url: 'https://marketplace.visualstudio.com/publishers/{publisher}', auth: { kind: 'none' }, description: 'GET /publishers/{publisher}' }, docsUrl: 'https://code.visualstudio.com/api/working-with-extensions/publishing-extension',
  },
  {
    id: 'gsc', name: 'Google Search Console', category: 'analytics', description: 'Clicks, impressions and searches on Google.', logo: { color: '#458CF5', mark: 'G' },
    authTypes: ['api-key'], fields: [{ key: 'serviceAccount', label: 'Service account key (the whole JSON file)', secret: true, placeholder: '{"type":"service_account",…}', pattern: '^\\s*\\{[\\s\\S]*"private_key"[\\s\\S]*\\}\\s*$', help: 'In Google Cloud: enable the Search Console API, create a service account and a JSON key. Then add the account’s email as a user of your property in Search Console.' }], scopes: ['webmasters.readonly'],
    test: { method: 'GET', url: 'https://www.googleapis.com/discovery/v1/apis/searchconsole/v1/rest', auth: { kind: 'none' }, description: 'GET discovery document' }, docsUrl: 'https://developers.google.com/webmaster-tools/v1/how-tos/service_accounts',
    connectUrl: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
  },
  {
    id: 'bing', name: 'Bing Webmaster Tools', category: 'analytics', description: 'Clicks, searches and pages indexed on Bing.', logo: { color: '#0C8484', mark: 'b' },
    authTypes: ['api-key'], fields: [key('API key', 'Bing Webmaster API key', { pattern: '^[A-Za-z0-9]{20,64}$', help: 'Bing Webmaster Tools › Settings › API access.' })], scopes: [],
    test: { method: 'GET', url: 'https://ssl.bing.com/webmaster/api.svc', auth: { kind: 'none' }, description: 'GET api.svc' }, docsUrl: 'https://learn.microsoft.com/bingwebmaster/getting-access',
    connectUrl: 'https://www.bing.com/webmasters/settings/api',
  },
  {
    id: 'pulse', name: 'Pulse', category: 'analytics', description: 'Your own Pulse server: views, downloads and revenue of every app.', logo: { color: '#18181B', mark: 'P' },
    authTypes: ['api-key'], fields: [
      { key: 'host', label: 'Address', secret: false, placeholder: 'https://pulse.example.com', pattern: '^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$' },
      { key: 'password', label: 'Password', secret: true, placeholder: 'The password that opens Pulse' },
    ], scopes: [],
    test: { method: 'GET', url: '{host}/api/auth/status', auth: { kind: 'none' }, description: 'GET /api/auth/status' }, docsUrl: 'https://skimpcode.com',
  },
] satisfies readonly IntegrationDef[]);

export const MODEL_PROVIDER_IDS = INTEGRATIONS.filter((d) => d.category === 'model').map((d) => d.id);

/**
 * Settings lists only these (owner, 2026-11-02): Composio, the four model providers, build-and-ship tools and
 * monitoring. Every other entry stays in the catalog so a key already saved keeps working, but is never listed.
 */
export const SETTINGS_INTEGRATION_IDS: readonly IntegrationId[] = [
  'composio', 'openrouter', 'openai', 'anthropic', 'gemini',
  'github', 'vercel', 'supabase', 'neon', 'cloudflare', 'e2b',
  'sentry', 'posthog',
];
export const SETTINGS_INTEGRATIONS = INTEGRATIONS.filter((d) => SETTINGS_INTEGRATION_IDS.includes(d.id));
/** ISLX's own model runs on these; the app never names them, so a route on one reads as "ISLX (built-in)". */
export const BUILT_IN_MODEL_PROVIDERS: readonly IntegrationId[] = ['cerebras', 'together'];
/** The model providers an owner may pick for a route. */
export const OWNER_MODEL_PROVIDER_IDS = MODEL_PROVIDER_IDS.filter((id) => !BUILT_IN_MODEL_PROVIDERS.includes(id));

export function isIntegrationId(v: unknown): v is IntegrationId {
  return typeof v === 'string' && (INTEGRATION_IDS as readonly string[]).includes(v);
}

export function getIntegration(id: IntegrationId): IntegrationDef {
  const def = INTEGRATIONS.find((d) => d.id === id);
  if (!def) throw new Error(`Unknown integration ${id}`);
  return def;
}

/** Fill a field's default, trim, and check required/pattern. Returns errors per field key. */
export function validateFieldValues(def: IntegrationDef, raw: unknown, opts: { partial?: boolean } = {}): { values: Record<string, string>; errors: Record<string, string> } {
  const values: Record<string, string> = {};
  const errors: Record<string, string> = {};
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  for (const k of Object.keys(input)) if (!def.fields.some((f) => f.key === k)) errors[k] = 'Unknown field';
  for (const f of def.fields) {
    const v = input[f.key];
    if (v !== undefined && typeof v !== 'string') { errors[f.key] = 'Must be text'; continue; }
    const t = (v ?? '').trim() || (f.secret ? '' : (f.defaultValue ?? ''));
    if (!t) {
      if (!f.optional && !opts.partial) errors[f.key] = `${f.label} is required`;
      continue;
    }
    if (t.length > 4096) { errors[f.key] = 'Too long'; continue; }
    if (/[\r\n\0]/.test(t)) { errors[f.key] = 'Must be a single line'; continue; }
    if (f.pattern && !new RegExp(f.pattern).test(t)) { errors[f.key] = `That does not look like a ${def.name} ${f.label.toLowerCase()}.`; continue; }
    values[f.key] = t;
  }
  return { values, errors };
}

/** `sk-or-v1…a1b2`: enough to tell keys apart, never enough to use one. */
export function maskSecret(value: string): string {
  const t = value.trim();
  if (t.length < 12) return '••••••••';
  const head = t.slice(0, Math.min(7, Math.floor(t.length / 4)));
  return `${head}…${t.slice(-4)}`;
}

export interface MaskedSecret {
  readonly field: string;
  readonly masked: string;
  readonly updatedAt: string;
}

export type IntegrationStatusKind = 'disconnected' | 'connected' | 'error' | 'unverified';

export interface IntegrationTestResult {
  readonly ok: boolean;
  readonly status: number;
  /** Human sentence; never contains a secret. */
  readonly message: string;
  readonly accountLabel: string | null;
  /** The workspace, team or organization the test read, when the provider names one. */
  readonly workspaceLabel?: string | null;
  readonly testedAt: string;
  readonly ms: number;
}

/** What the renderer sees for one integration. No secret, ever. */
export interface IntegrationStatus {
  readonly id: IntegrationId;
  readonly status: IntegrationStatusKind;
  readonly authType: IntegrationAuthType | null;
  readonly accountLabel: string | null;
  /** The account's workspace, team or organization, when the provider names one. */
  readonly workspaceLabel?: string | null;
  /** When these credentials were saved: a new key or sign-in is a new connection (and possibly another account). */
  readonly connectedAt: string | null;
  readonly secrets: readonly MaskedSecret[];
  /** Non-secret field values (host, account SID). */
  readonly settings: Readonly<Record<string, string>>;
  readonly lastTest: IntegrationTestResult | null;
  /** The key also exists in the process environment (e.g. .env), which wins over nothing: the vault value is used when set. */
  readonly envFallback: boolean;
}

export interface IntegrationsOverview {
  readonly integrations: readonly IntegrationStatus[];
  /** False when the OS keychain is unavailable: nothing can be saved, and the UI says so. */
  readonly keychainAvailable: boolean;
  /** Integrations whose sign-in (device flow / OAuth) is configured in this build. */
  readonly signInReady: Readonly<Partial<Record<IntegrationId, boolean>>>;
}

export type ConnectResult =
  | { readonly ok: true; readonly status: IntegrationStatus; readonly test: IntegrationTestResult | null }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>>; readonly message: string };

export interface DeviceFlowStart {
  readonly flowId: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: string;
  readonly intervalSec: number;
}

export type DeviceFlowEvent =
  | { readonly flowId: string; readonly state: 'pending' }
  | { readonly flowId: string; readonly state: 'connected'; readonly status: IntegrationStatus }
  | { readonly flowId: string; readonly state: 'failed'; readonly message: string };

// ── ISLX role models ──────────────────────────────────────────────────────
export const ZETA_ROLES = ['main', 'strategist', 'architect', 'builder', 'qa', 'designer', 'ops', 'growth', 'support'] as const;
export type ZetaRole = (typeof ZETA_ROLES)[number];

export const ZETA_ROLE_LABELS: Readonly<Record<ZetaRole, { label: string; blurb: string }>> = {
  main: { label: 'Lead (main agent)', blurb: 'Plans, routes work to the other roles, and talks to you.' },
  strategist: { label: 'Strategist', blurb: 'Business model, positioning, weekly review.' },
  architect: { label: 'Architect', blurb: 'Contracts, data model, system shape.' },
  builder: { label: 'Builder', blurb: 'Writes and edits the code.' },
  qa: { label: 'QA', blurb: 'Tests, regressions, verification.' },
  designer: { label: 'Designer', blurb: 'Look, layout and copy.' },
  ops: { label: 'Ops', blurb: 'Deploys, health checks, incidents.' },
  growth: { label: 'Growth', blurb: 'Launch, SEO and growth drafts.' },
  support: { label: 'Support', blurb: 'Answers tickets and feature requests.' },
};

export const DEFAULT_MAIN_MODEL = 'gpt-oss-120b';
/** Used when a cheap model's output fails validation. */
export const DEFAULT_ESCALATION_MODEL = 'z-ai/glm-5.3';
/** Optional fast fallback: used only when the lead's provider has no key and a Cerebras key exists. */
export const DEFAULT_FAST_FALLBACK_MODEL = 'gpt-oss-120b';

export interface ZetaRoleModel {
  /** Integration that serves the model; OpenRouter is the primary route. */
  readonly provider: IntegrationId;
  /** Model id on that provider (OpenRouter slugs like `z-ai/glm-5.3-flash`). */
  readonly model: string;
}

export interface ZetaModelSettings {
  readonly version: 1;
  /** Per-role override; a role without one inherits `main`. */
  readonly roles: Readonly<Partial<Record<ZetaRole, ZetaRoleModel>>> & { readonly main: ZetaRoleModel };
  readonly escalation: ZetaRoleModel | null;
  /**
   * Fast fallback for the agent harness (Cerebras qwen by default), never the default route:
   * used only while the lead's provider has no key and this one does. null = off.
   */
  readonly fastFallback: ZetaRoleModel | null;
}

export const DEFAULT_ZETA_MODELS: ZetaModelSettings = Object.freeze({
  version: 1 as const,
  roles: { main: { provider: 'cerebras' as const, model: DEFAULT_MAIN_MODEL } },
  escalation: null,
  fastFallback: null,
});

/** Suggestions for the model picker; any slug can be typed. */
export const MODEL_SUGGESTIONS: Readonly<Partial<Record<IntegrationId, readonly string[]>>> = {
  openrouter: [],
  openai: ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-4.1-nano'],
  anthropic: ['claude-haiku-4-5-20251001', 'claude-sonnet-4-5'],
  cerebras: ['gpt-oss-120b', 'qwen-3.8-27b'],
  together: ['zai-org/GLM-5.3-Flash', 'openai/gpt-oss-120B'],
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.5-flash'],
};

export function isZetaRole(v: unknown): v is ZetaRole {
  return typeof v === 'string' && (ZETA_ROLES as readonly string[]).includes(v);
}

const MODEL_SLUG = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
export function isModelSlug(v: unknown): v is string {
  return typeof v === 'string' && MODEL_SLUG.test(v);
}

export function resolveRoleModel(settings: ZetaModelSettings, role: ZetaRole): ZetaRoleModel & { inherited: boolean } {
  const own = settings.roles[role];
  return own ? { ...own, inherited: false } : { ...settings.roles.main, inherited: role !== 'main' };
}

/** Normalize anything read from disk or IPC; falls back to the defaults field by field. */
export function normalizeZetaModels(raw: unknown): ZetaModelSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rolesIn = r.roles && typeof r.roles === 'object' ? (r.roles as Record<string, unknown>) : {};
  const pick = (v: unknown): ZetaRoleModel | null => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (!isIntegrationId(o.provider) || !MODEL_PROVIDER_IDS.includes(o.provider) || !isModelSlug(o.model)) return null;
    return { provider: o.provider, model: o.model };
  };
  const roles: Partial<Record<ZetaRole, ZetaRoleModel>> = {};
  for (const role of ZETA_ROLES) {
    const m = pick(rolesIn[role]);
    if (m && !(m.provider === 'openrouter' && m.model === 'z-ai/glm-5.3-flash')) roles[role] = m;
  }
  const escalation = pick(r.escalation);
  const fallback = pick(r.fastFallback);
  const previousMain = pick(rolesIn.main);
  const migrating = previousMain?.provider === 'openrouter' && previousMain.model === 'z-ai/glm-5.3-flash';
  return {
    version: 1,
    roles: { ...roles, main: roles.main ?? DEFAULT_ZETA_MODELS.roles.main },
    escalation: escalation?.provider === 'openrouter' && escalation.model === 'z-ai/glm-5.3' ? null : escalation,
    fastFallback: migrating && fallback?.provider === 'cerebras' && fallback.model === 'qwen-3.8-27b' ? null : fallback,
  };
}

// ── IPC allow-list ────────────────────────────────────────────────────────
export const INTEGRATION_CHANNELS = Object.freeze({
  overview: 'ws-integrations:overview',
  connect: 'ws-integrations:connect',
  rotate: 'ws-integrations:rotate',
  disconnect: 'ws-integrations:disconnect',
  test: 'ws-integrations:test',
  startDeviceFlow: 'ws-integrations:device-flow-start',
  cancelDeviceFlow: 'ws-integrations:device-flow-cancel',
  deviceFlowEvent: 'ws-integrations:device-flow-event',
  startOAuth: 'ws-integrations:oauth-start',
  openExternal: 'ws-integrations:open-external',
  connectFromClipboard: 'ws-integrations:connect-from-clipboard',
  getModels: 'ws-integrations:models-get',
  setModels: 'ws-integrations:models-set',
  changed: 'ws-integrations:changed',
} as const);

/** Which registry link to open. `device` is the device-flow verification page; `connect` the deep link. */
export type ExternalLink = 'docs' | 'keys' | 'device' | 'connect';

/**
 * The field values a copied credential fills, or null. Only a service whose one required secret has
 * a pattern, and whose other fields all have defaults, can connect from the clipboard: the copied
 * text must match that pattern exactly, so an unrelated clipboard is never saved or sent anywhere.
 */
export function clipboardCredential(def: IntegrationDef, text: string): Record<string, string> | null {
  const field = clipboardField(def);
  const value = text.trim();
  if (!field || !value || value.length > 4096 || /\s/.test(value)) return null;
  if (!new RegExp(field.pattern!).test(value)) return null;
  return { [field.key]: value };
}

/** The one secret a copied credential can fill, when the service can connect from the clipboard. */
export function clipboardField(def: IntegrationDef): IntegrationField | null {
  const secrets = def.fields.filter((f) => f.secret && !f.optional);
  if (secrets.length !== 1 || !secrets[0]!.pattern) return null;
  if (def.fields.some((f) => !f.secret && !f.optional && f.defaultValue === undefined)) return null;
  return secrets[0]!;
}

/** `window.wholestackIntegrations`: the only way the renderer reaches integrations. */
export interface IntegrationsBridge {
  overview(): Promise<IntegrationsOverview>;
  /** New credentials may skip the test; replacements must pass verification before being saved. */
  connect(id: IntegrationId, values: Readonly<Record<string, string>>, options?: { test?: boolean }): Promise<ConnectResult>;
  /** Verify a replacement before saving it; keep the current access when the test fails. */
  rotate(id: IntegrationId, field: string, value: string): Promise<ConnectResult>;
  disconnect(id: IntegrationId): Promise<IntegrationStatus>;
  test(id: IntegrationId): Promise<IntegrationTestResult>;
  startDeviceFlow(id: IntegrationId): Promise<DeviceFlowStart>;
  cancelDeviceFlow(flowId: string): Promise<void>;
  onDeviceFlow(listener: (event: DeviceFlowEvent) => void): () => void;
  /** Opens the system browser for a loopback OAuth sign-in and resolves when it finishes. */
  startOAuth(id: IntegrationId): Promise<ConnectResult>;
  /** Opens a registry docs/key URL (only URLs present in the registry). */
  openExternal(id: IntegrationId, which: ExternalLink): Promise<void>;
  /**
   * Reads the clipboard in the main process and, when it holds a credential that matches this
   * service's key pattern, saves and tests it. Resolves null when nothing matching was copied.
   * The value never reaches the renderer.
   */
  connectFromClipboard(id: IntegrationId): Promise<ConnectResult | null>;
  getModels(): Promise<ZetaModelSettings>;
  setModels(settings: ZetaModelSettings): Promise<ZetaModelSettings>;
  onChanged(listener: (overview: IntegrationsOverview) => void): () => void;
}
