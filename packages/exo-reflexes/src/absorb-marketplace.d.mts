export type MarketplaceFrom = 'skill' | 'command' | 'agent' | 'hook' | 'mcp';
export type MarketplaceVariant = 'original' | 'islx';

export interface MarketplaceVerification {
  readonly original: string;
  readonly islx: string;
  readonly verdict: 'ties' | 'beats' | 'loses' | string;
  readonly model: string;
  readonly at: string;
}

export interface MarketplaceListing {
  /** marketplace/pluginId/from/name */
  readonly id: string;
  readonly marketplace: string;
  readonly pluginId: string;
  readonly name: string;
  readonly from: MarketplaceFrom | string;
  readonly summary: string;
  /** Path of the item's file, relative to the marketplace root. */
  readonly source: string;
  readonly author?: string;
  readonly licence?: string;
  readonly homepage?: string;
  /** What installing the original brings in. `network` is present only when detected (a remote MCP server). */
  readonly touches: { readonly scripts: boolean; readonly hooks: readonly string[]; readonly mcpServers: readonly string[]; readonly network?: boolean };
  readonly original: { readonly available: true };
  readonly islx: {
    readonly kind: 'exoskill' | 'reflex' | 'none';
    /** converted | kept | candidate | original-only, or not-converted before the model has classified a skill/command/agent. */
    readonly status: string;
    readonly steps: readonly { readonly stepId: string; readonly intent: string; readonly capabilityId?: string }[];
    readonly assurance: 'UNVERIFIED' | 'VERIFIED_EQUIVALENT';
    readonly verification?: MarketplaceVerification;
    readonly classCached: boolean;
    readonly docClass?: string;
    /** Votes per class from the majority-of-3 classification (stored with the decision). */
    readonly classVotes?: Readonly<Record<string, number>>;
    readonly reason?: string;
  };
}

export interface MarketplaceCatalog {
  readonly marketplaces: readonly { readonly name: string; readonly root: string; readonly plugins: number; readonly remotePluginsSkipped: number; readonly error?: string }[];
  readonly listings: readonly MarketplaceListing[];
  readonly scannedAt: string;
}

export interface DownloadedSkill {
  readonly id: string;
  readonly source: string;
  readonly name: string;
  readonly summary: string;
  readonly version: string;
  readonly steps: readonly string[];
}

export interface MarketplaceInstall {
  readonly source?: string;
  readonly id: string;
  readonly variant: MarketplaceVariant;
  readonly installedAt: string;
  readonly pluginDir?: string;
  readonly definition?: Record<string, unknown>;
}

export type MarketplaceResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: string };

export interface Marketplace {
  previewDownload(url: string): Promise<MarketplaceResult<{ skill: DownloadedSkill }>>;
  listCatalog(opts?: { rescan?: boolean }): Promise<MarketplaceCatalog>;
  convert(id: string): Promise<MarketplaceResult<{ listing: MarketplaceListing }>>;
  importVerification(results: unknown, opts?: { model?: string; marketplace?: string }): MarketplaceResult<{ imported: { id: string; case: string; verdict: string }[]; skipped: string[] }>;
  install(projectPath: string, id: string, variant: MarketplaceVariant): Promise<MarketplaceResult<{ installs: MarketplaceInstall[] }>>;
  uninstall(projectPath: string, id: string): MarketplaceResult<{ installs: MarketplaceInstall[] }>;
  listInstalled(projectPath: string): MarketplaceResult<{ installs: MarketplaceInstall[] }>;
}

export const DEFAULT_MARKETPLACES_DIR: string;
export function pluginDirOf(source: string): string;
export function listingId(marketplace: string, item: { pluginId: string; from: string; name: string }): string;
export function readInstalls(projectPath: string): MarketplaceInstall[];
export function pluginDirArgs(projectPath: string | null | undefined, marketplacesDir?: string): string[];
export function createMarketplace(opts: {
  stateDir: string;
  marketplacesDir?: string;
  model?: (req: { system: string; prompt: string; schema: unknown }) => Promise<unknown>;
  capabilityIds?: string[];
}): Marketplace;

export function namesItem(request: string, name: string): boolean;
export function routeInstalled(request: string, projectPath: string | null | undefined): { name: string; label: string; guidance: string } | null;
