export type PageId = 'briefing' | 'questions' | 'inventory' | 'workspace' | 'missions' | 'sessions' | 'forge' | 'shadow' | 'agentShadow' | 'care' | 'cleanup' | 'vault' | 'plans';
export interface Draft { readonly ability: 'organize' | 'quarantine' | 'archive'; readonly source?: string }
export interface Nav { go(page: PageId, draft?: Draft): void }
